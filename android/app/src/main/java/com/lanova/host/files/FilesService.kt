package com.lanova.host.files

import com.lanova.host.auth.Perm
import com.lanova.host.auth.User
import com.lanova.host.data.StarEntity
import com.lanova.host.data.StorageDao
import com.lanova.host.server.scopePaths
import com.lanova.host.storage.Entry
import com.lanova.host.storage.ExistsException
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.storage.OutsideVolumeException
import com.lanova.host.storage.PathRules
import com.lanova.host.storage.Scopes
import com.lanova.host.storage.StorageProvider
import com.lanova.host.storage.StorageSource
import com.lanova.host.storage.VolumeUnavailableException
import kotlinx.serialization.Serializable
import java.io.FileNotFoundException
import java.io.InputStream
import java.io.OutputStream
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** FileItem (web/indigo/src/types/index.ts), field-for-field with the desktop host's files.Item. */
@Serializable
data class FileItemJson(
    val id: String,
    val name: String,
    val type: String,
    val mimeType: String? = null,
    val extension: String? = null,
    val size: Long,
    val parentId: String,
    val modifiedAt: String,
    val createdAt: String,
    val isStarred: Boolean,
    val isShared: Boolean = false,
    val readOnly: Boolean? = null,
    val location: String? = null,
    val hidden: Boolean? = null,
    val protected: String? = null,
)

/** [self]: a copy into the item's own folder (sent only when true). */
@Serializable data class MoveConflict(val itemId: String, val name: String, val existingId: String, val self: Boolean? = null)

@Serializable
data class MoveValidation(val ok: Boolean, val errors: List<String>, val conflicts: List<MoveConflict>, val noop: Boolean)

/** An API error with the desktop host's codes (docs/API.md "Files and folders"). */
class FileOpException(
    val status: Int,
    val code: String,
    message: String,
    val conflicts: List<MoveConflict>? = null,
    /** Extra string fields for the error body (e.g. undo `reason`). */
    val extra: Map<String, String> = emptyMap(),
    /** Extra number fields for the error body (e.g. `requiredBytes`). */
    val numbers: Map<String, Long> = emptyMap(),
) : Exception(message)

private fun badRequest(code: String, msg: String) = FileOpException(400, code, msg)
private fun forbidden(code: String, msg: String) = FileOpException(403, code, msg)
private fun notFound(msg: String = "The item no longer exists.") = FileOpException(404, "not_found", msg)
private fun exists(name: String) = FileOpException(409, "exists", "\"$name\" already exists.")

/** One moved/copied item: where it came from and the new item. */
class Transferred(val from: Location, val to: Location, val item: FileItemJson)

/**
 * Progress and cancellation for long operations (background tasks). [check] throws [CancelledOpException]
 * once cancelled; it is called between items and between 1 MiB blocks. The synchronous routes use [NONE].
 */
interface OpControl {
    fun check() {}
    fun bytes(n: Long) {}
    fun item() {}

    companion object {
        val NONE = object : OpControl {}
    }
}

/** Thrown by [OpControl.check] when a task was cancelled. */
class CancelledOpException : RuntimeException("Cancelled.")

/** Copy block size; [OpControl.check] runs between blocks. */
const val COPY_BLOCK = 1024 * 1024

/** Copies [input] to [out] in 1 MiB blocks, reporting bytes and honouring cancellation. */
fun copyStream(input: InputStream, out: OutputStream, ctl: OpControl) {
    val buf = ByteArray(COPY_BLOCK)
    while (true) {
        ctl.check()
        val n = input.read(buf)
        if (n < 0) break
        out.write(buf, 0, n)
        ctl.bytes(n.toLong())
    }
}

/** GET /files/{id}/link-target: `target` for paths, `url` for http(s) links. */
@Serializable
data class LinkTargetJson(val kind: String, val target: FileItemJson?, val url: String?)

/** A resolved item: the provider that holds it, where it is, and what it is. */
class Resolved(val provider: StorageProvider, val loc: Location, val entry: Entry)

/** A per-item answer to a name clash (docs/API.md "Per-item choices"): replace, rename (to [name]) or merge. */
data class ItemChoice(val action: String, val name: String? = null, val files: Map<String, FileChoice> = emptyMap())

/** An answer for a clashing file inside a merged folder: replace, rename (to [name]) or skip. */
data class FileChoice(val action: String, val name: String? = null)

/**
 * File operations for the web UI, with the desktop host's semantics (desktop/internal/api/files.go,
 * files/ops.go). Every item id is decoded here, checked against the user's scopes and the forbidden
 * locations, and handed to the volume's [StorageProvider].
 */
class FilesService(private val storage: StorageSource, private val stars: StorageDao) {
    /** Called with every listed folder and its children (the folder watcher's scope and baseline). */
    @Volatile var onListed: ((Location, List<com.lanova.host.storage.Entry>) -> Unit)? = null

    // ── resolving ──

    fun decode(user: User, id: String): Location {
        val loc = ItemIds.decode(id) ?: throw badRequest("invalid_id", "Invalid item id.")
        if (PathRules.isForbidden(loc.rel)) throw forbidden("protected", "This location is not accessible.")
        if (!Scopes.allows(user.allAccess, user.scopePaths, loc)) throw forbidden("outside_scope", "This location is outside your accessible locations.")
        return loc
    }

    fun provider(loc: Location): StorageProvider = storage.provider(loc.volumeId) ?: throw notFound("This storage is not available.")

    fun resolve(user: User, id: String): Resolved {
        val loc = decode(user, id)
        val p = provider(loc)
        val e = io { p.stat(loc.rel) } ?: throw notFound()
        return Resolved(p, loc, e)
    }

    /** null = the virtual top level ("root"). */
    fun resolveFolder(user: User, id: String?): Resolved? {
        if (id.isNullOrEmpty() || id == ItemIds.ROOT || id == "null") return null
        val r = resolve(user, id)
        if (!r.entry.isDirectory) throw badRequest("invalid", "This item is not a folder.")
        return r
    }

    fun roots(user: User): List<Location> =
        storage.volumes().filter { it.available }.flatMap { Scopes.rootsOn(user.allAccess, user.scopePaths, it.id) }

    fun isUserRoot(user: User, loc: Location) = loc in roots(user)

    /** Refuses changes to top-level locations and read-only volumes. */
    fun checkModify(user: User, r: Resolved) {
        if (isUserRoot(user, r.loc)) throw forbidden("read_only", "Top-level locations cannot be changed.")
        checkWriteInto(r.provider)
    }

    fun checkWriteInto(p: StorageProvider) {
        if (p.info.readOnly) throw forbidden("read_only", "This storage is read-only.")
    }

    // ── items ──

    suspend fun starSet(user: User): Set<String> = stars.stars(user.id).toSet()

    fun item(user: User, r: Resolved, starred: Set<String>): FileItemJson {
        val loc = r.loc
        val e = r.entry
        val userRoots = roots(user)
        val isRoot = loc in userRoots
        val name = if (isRoot) rootName(loc) else e.name
        val parent = when {
            isRoot -> ItemIds.ROOT
            else -> loc.parent?.let(ItemIds::encode) ?: ItemIds.ROOT
        }
        // Mount points (e.g. /storage/XXXX-XXXX) report no time; show their newest entry instead of 1970.
        val modified = if (e.modifiedAt > 0 || !isRoot) e.modifiedAt
        else runCatching { r.provider.list(loc.rel).maxOfOrNull { it.modifiedAt } }.getOrNull() ?: 0L
        val protection = when {
            r.provider.info.readOnly -> "tree"
            isRoot -> "item"
            else -> null
        }
        return FileItemJson(
            id = ItemIds.encode(loc),
            name = name,
            type = if (e.isDirectory) "folder" else "file",
            mimeType = if (e.isDirectory) null else FileKinds.mime(e.name, e.mimeType),
            extension = if (e.isDirectory) null else FileKinds.extension(e.name).ifEmpty { null },
            size = if (e.isDirectory) 0 else e.size,
            parentId = parent,
            modifiedAt = iso(modified),
            createdAt = iso(e.createdAt?.takeIf { it > 0 } ?: modified),
            isStarred = starKey(loc) in starred,
            readOnly = if (r.provider.info.readOnly && !e.isDirectory) true else null,
            location = displayLocation(loc, userRoots).ifEmpty { null },
            hidden = if (e.name.startsWith(".")) true else null,
            protected = protection,
        )
    }

    private fun rootName(loc: Location): String =
        if (loc.rel.isEmpty()) storage.volumes().firstOrNull { it.id == loc.volumeId }?.name ?: loc.volumeId else loc.name

    /** "Volume/Folder/Sub" relative to the user's closest top-level location; "" for top-level items. */
    private fun displayLocation(loc: Location, userRoots: List<Location>): String {
        val best = userRoots.filter { it.volumeId == loc.volumeId && (it.rel.isEmpty() || loc.rel == it.rel || loc.rel.startsWith(it.rel + "/")) }
            .maxByOrNull { it.rel.length } ?: return ""
        if (loc == best) return ""
        val parentRel = loc.rel.substringBeforeLast('/', "")
        val sub = if (best.rel.isEmpty()) parentRel else parentRel.removePrefix(best.rel).removePrefix("/")
        return if (sub.isEmpty()) rootName(best) else rootName(best) + "/" + sub
    }

    private fun starKey(l: Location) = "${l.volumeId}:${l.rel}"

    // ── listing ──

    suspend fun children(user: User, folderId: String?, showHidden: Boolean): List<FileItemJson> {
        val starred = starSet(user)
        val dir = resolveFolder(user, folderId) ?: return topLevel(user, starred)
        val kids = io { dir.provider.list(dir.loc.rel) }
        onListed?.invoke(dir.loc, kids)
        return kids.asSequence()
            .filter { !it.name.startsWith(".lanova-part-") }
            .map { Resolved(dir.provider, dir.loc.child(it.name), it) }
            .filter { !PathRules.isForbidden(it.loc.rel) }
            .map { item(user, it, starred) }
            .filter { showHidden || it.hidden != true }
            .sortedBy { it.name.lowercase() }
            .toList()
    }

    private fun topLevel(user: User, starred: Set<String>): List<FileItemJson> = roots(user).mapNotNull { loc ->
        val p = storage.provider(loc.volumeId) ?: return@mapNotNull null
        val e = runCatching { p.stat(loc.rel) }.getOrNull() ?: return@mapNotNull null
        item(user, Resolved(p, loc, e), starred)
    }

    suspend fun ancestors(user: User, folderId: String?): List<FileItemJson> {
        val dir = resolveFolder(user, folderId) ?: return emptyList()
        val starred = starSet(user)
        val userRoots = roots(user)
        val chain = ArrayDeque<Location>()
        var cur: Location? = dir.loc
        while (cur != null) {
            chain.addFirst(cur)
            if (cur in userRoots) break
            cur = cur.parent?.takeIf { Scopes.allows(user.allAccess, user.scopePaths, it) }
        }
        return chain.mapNotNull { l -> io { dir.provider.stat(l.rel) }?.let { item(user, Resolved(dir.provider, l, it), starred) } }
    }

    /** Top-level locations plus their direct sub-folders (clients load deeper levels lazily). */
    suspend fun tree(user: User): List<FileItemJson> {
        val starred = starSet(user)
        val out = topLevel(user, starred).toMutableList()
        for (root in roots(user)) {
            val p = storage.provider(root.volumeId) ?: continue
            val kids = runCatching { p.list(root.rel) }.getOrNull() ?: continue
            kids.filter { it.isDirectory && !it.name.startsWith(".") && !PathRules.isForbidden(root.child(it.name).rel) }
                .sortedBy { it.name.lowercase() }
                .forEach { out += item(user, Resolved(p, root.child(it.name), it), starred) }
        }
        return out
    }

    suspend fun get(user: User, id: String): FileItemJson = item(user, resolve(user, id), starSet(user))

    // ── host paths (docs/API.md "Host paths") ──

    /** Absolute path on the device: the volume's mount path (filesystem or external-storage tree) + rel. */
    fun hostPath(loc: Location): String {
        val base = storage.volumes().firstOrNull { it.id == loc.volumeId }?.mountPath?.trimEnd('/') ?: throw notFound("This storage is not available.")
        return if (loc.rel.isEmpty()) base.ifEmpty { "/" } else "$base/${loc.rel}"
    }

    fun hostPaths(user: User, ids: List<String>): List<String> = ids.map { hostPath(resolve(user, it).loc) }

    /**
     * The item at a typed device path: the volume with the longest matching mount path, then the rest
     * as a relative path. 404 when nothing exists there or it is outside the user's locations.
     */
    suspend fun resolveHostPath(user: User, raw: String): FileItemJson {
        val text = raw.trim().trim('"', '\'').replace('\\', '/').trimEnd('/').ifEmpty { if (raw.trim().startsWith("/")) "/" else "" }
        if (text.isEmpty()) throw badRequest("invalid_path", "Enter a full path on the device.")
        val vol = storage.volumes().filter { it.available }
            .map { it to it.mountPath.replace('\\', '/').trimEnd('/') }
            .filter { (_, m) -> m.isNotEmpty() && (text == m || text.startsWith("$m/")) }
            .maxByOrNull { it.second.length } ?: throw notFound("Nothing exists at this path.")
        val rel = PathRules.normalize(text.removePrefix(vol.second).trimStart('/')) ?: throw notFound("Nothing exists at this path.")
        val loc = Location(vol.first.id, rel)
        if (PathRules.isForbidden(loc.rel) || !Scopes.allows(user.allAccess, user.scopePaths, loc)) throw notFound("Nothing exists at this path.")
        val p = provider(loc)
        val e = io { p.stat(loc.rel) } ?: throw notFound("Nothing exists at this path.")
        return item(user, Resolved(p, loc, e), starSet(user))
    }

    // ── changes ──

    suspend fun createFolder(user: User, parentId: String?, name: String): FileItemJson {
        val parent = resolveFolder(user, parentId) ?: throw forbidden("read_only", "Folders cannot be created at the top level. Open a volume or folder first.")
        if (!PathRules.isValidName(name)) throw badRequest("invalid_name", "\"$name\" is not a valid name.")
        checkWriteInto(parent.provider)
        val loc = parent.loc.child(name)
        if (PathRules.isForbidden(loc.rel)) throw forbidden("protected", "This location is not accessible.")
        io { parent.provider.mkdir(parent.loc.rel, name) }
        return item(user, Resolved(parent.provider, loc, io { parent.provider.stat(loc.rel) } ?: throw notFound()), emptySet())
    }

    suspend fun rename(user: User, id: String, newName: String): FileItemJson {
        val r = resolve(user, id)
        checkModify(user, r)
        if (!PathRules.isValidName(newName)) throw badRequest("invalid_name", "\"$newName\" is not a valid name.")
        if (newName == r.entry.name) return item(user, r, starSet(user))
        val target = r.loc.parent!!.child(newName)
        io { r.provider.rename(r.loc.rel, newName) }
        stars.moveStars(starKey(r.loc), starKey(target))
        return item(user, Resolved(r.provider, target, io { r.provider.stat(target.rel) } ?: throw notFound()), starSet(user))
    }

    /** Resolves a whole selection for deletion first, so nothing changes when any item is refused. */
    fun resolveForDelete(user: User, ids: List<String>): List<Resolved> = ids.map { resolve(user, it).also { r -> checkModify(user, r) } }

    suspend fun deletePermanently(r: Resolved) {
        io { r.provider.delete(r.loc.rel) }
        stars.deleteStarsUnder(starKey(r.loc))
    }

    /** `GET /files/:id/type`: detection from the first bytes; editable = text, small, and writable by [user]. */
    /**
     * GET /files/{id}/link-target (docs/API.md "Shortcuts and links"): what a symbolic link or shortcut file
     * points to. The target passes the same scope and protection checks as any other path of a request.
     */
    /** SHA-256 (hex) and size of a file (docs/API.md "File hash"); [cancelled] stops the read. */
    fun fileHash(user: User, id: String, cancelled: () -> Boolean = { false }): Pair<String, Long> {
        val r = resolve(user, id)
        if (r.entry.isDirectory) throw badRequest("not_file", "Only files have a hash.")
        val md = java.security.MessageDigest.getInstance("SHA-256")
        var n = 0L
        io { r.provider.openRead(r.loc.rel) }.use { input ->
            val buf = ByteArray(1024 * 1024)
            while (true) {
                if (cancelled()) throw java.io.IOException("cancelled")
                val m = input.read(buf)
                if (m < 0) break
                md.update(buf, 0, m)
                n += m
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) } to n
    }

    suspend fun linkTarget(user: User, id: String): LinkTargetJson {
        val loc = decode(user, id)
        val p = provider(loc)
        val notLink = FileOpException(404, "not_link", "This item is not a shortcut.")
        val outside = FileOpException(403, "outside", "The target is outside your accessible locations.")
        // A symbolic link (only providers that expose links report one).
        val linked = try {
            p.linkTarget(loc.rel)
        } catch (_: OutsideVolumeException) {
            throw outside
        } catch (_: java.io.IOException) {
            null
        } catch (_: SecurityException) {
            null
        }
        if (linked != null) return LinkTargetJson("symlink", target(user, Location(loc.volumeId, linked), outside), null)

        val entry = io { p.stat(loc.rel) } ?: throw notFound()
        val kind = Shortcuts.kindOf(entry.name)
        if (entry.isDirectory || kind == null || entry.size > Shortcuts.MAX_BYTES) throw notLink
        val bytes = io { p.openRead(loc.rel).use(Shortcuts::readLimited) } ?: throw notLink
        return when (val parsed = Shortcuts.parse(kind, bytes)) {
            Shortcuts.Parsed.NotLink -> throw notLink
            is Shortcuts.Parsed.Unsupported -> throw badRequest("unsupported", "This kind of link cannot be opened.")
            is Shortcuts.Parsed.Url -> LinkTargetJson(parsed.kind, null, parsed.url)
            is Shortcuts.Parsed.Path -> {
                suspend fun resolveLinkPath(path: String) = LinkTargetJson(parsed.kind, target(user, locateLinkPath(loc, path) ?: throw outside, outside), null)
                try {
                    resolveLinkPath(parsed.path)
                } catch (e: FileOpException) {
                    // A .lnk whose LinkInfo path is unusable here: try its RELATIVE_PATH; if that fails too, the first outcome stands.
                    val fb = parsed.fallback
                    if (e !== outside || fb == null) throw e
                    try { resolveLinkPath(fb) } catch (_: FileOpException) { throw e }
                }
            }
        }
    }

    /**
     * A shortcut's path as a location: relative paths against the shortcut's folder, absolute ones through
     * the volumes' mount paths. null when it cannot be on this device (a Windows drive or network path,
     * `..` past the volume root, no volume at that path).
     */
    private fun locateLinkPath(shortcut: Location, raw: String): Location? {
        val path = raw.replace('\\', '/')
        if (Regex("^[A-Za-z]:").containsMatchIn(path) || path.startsWith("//")) return null
        val (volumeId, base, rest) = if (path.startsWith("/")) {
            val text = path.trimEnd('/').ifEmpty { "/" }
            val vol = storage.volumes().filter { it.available }
                .map { it to it.mountPath.replace('\\', '/').trimEnd('/') }
                .filter { (_, m) -> m.isNotEmpty() && (text == m || text.startsWith("$m/")) }
                .maxByOrNull { it.second.length } ?: return null
            Triple(vol.first.id, emptyList(), text.removePrefix(vol.second))
        } else {
            Triple(shortcut.volumeId, shortcut.parent?.rel.orEmpty().split('/').filter { it.isNotEmpty() }, path)
        }
        val parts = base.toMutableList()
        for (s in rest.split('/')) {
            when (s) {
                "", "." -> {}
                ".." -> if (parts.isEmpty()) return null else parts.removeAt(parts.size - 1)
                else -> parts += s
            }
        }
        val rel = PathRules.normalize(parts.joinToString("/")) ?: return null
        return Location(volumeId, rel)
    }

    /** The target as a FileItem after the request's checks: 403 [outside] when not allowed, 404 `target_missing`. */
    private suspend fun target(user: User, lexical: Location, outside: FileOpException): FileItemJson {
        fun allowed(l: Location) = !PathRules.isForbidden(l.rel) && Scopes.allows(user.allAccess, user.scopePaths, l)
        if (!allowed(lexical)) throw outside
        val p = storage.provider(lexical.volumeId)?.takeIf { it.info.available } ?: throw outside
        val (loc, entry) = try {
            val real = Location(lexical.volumeId, p.canonicalRel(lexical.rel))
            if (!allowed(real)) throw outside
            val e = p.stat(real.rel)
            if (e != null && !e.isDirectory) p.openRead(real.rel).close() // readable
            real to e
        } catch (e: FileOpException) {
            throw e
        } catch (_: Exception) {
            throw outside // leaves the volume, unreadable or refused by Android: never say whether it exists
        }
        if (entry == null) throw FileOpException(404, "target_missing", "The shortcut's target no longer exists.")
        return item(user, Resolved(p, loc, entry), starSet(user))
    }

    fun typeOf(user: User, id: String): TypeInfo {
        val r = resolve(user, id)
        if (r.entry.isDirectory) throw badRequest("invalid", "This item is a folder.")
        val head = io {
            r.provider.openRead(r.loc.rel).use { input ->
                val buf = ByteArray(FileSniffer.SNIFF_BYTES)
                var n = 0
                while (n < buf.size) {
                    val k = input.read(buf, n, buf.size - n)
                    if (k < 0) break
                    n += k
                }
                buf.copyOf(n)
            }
        }
        val t = FileSniffer.detect(head, FileSniffer.extensionOf(r.entry.name))
        val editable = t.text && r.entry.size <= FileSniffer.MAX_EDIT_BYTES && user.can(Perm.UPLOAD) && canModify(user, r)
        return t.copy(editable = editable)
    }

    /**
     * `PUT /files/:id/content`: replaces a file's content. [baseModified] (ISO-8601) is the modifiedAt the
     * client loaded; a different current value (second precision) is a 409 "modified" and nothing is written.
     */
    suspend fun writeContent(user: User, id: String, content: ByteArray, baseModified: String?): Pair<FileItemJson, Resolved> {
        val r = resolve(user, id)
        if (r.entry.isDirectory) throw badRequest("invalid", "This item is a folder.")
        checkModify(user, r)
        if (content.size > FileSniffer.MAX_EDIT_BYTES) throw FileOpException(413, "too_large", "The file is too large to save here.")
        if (baseModified != null) {
            val base = runCatching { Instant.parse(baseModified.trim()).truncatedTo(ChronoUnit.SECONDS) }.getOrNull()
                ?: throw badRequest("invalid", "Invalid X-Lanova-Base-Modified header.")
            if (base != Instant.ofEpochMilli(r.entry.modifiedAt).truncatedTo(ChronoUnit.SECONDS)) {
                throw FileOpException(409, "modified", "The file was changed since it was opened.")
            }
        }
        io { r.provider.replaceContent(r.loc.rel) { it.write(content) } }
        val now = Resolved(r.provider, r.loc, io { r.provider.stat(r.loc.rel) } ?: throw notFound())
        return item(user, now, starSet(user)) to now
    }

    suspend fun forgetStars(l: Location) = stars.deleteStarsUnder(starKey(l))

    fun canModify(user: User, r: Resolved): Boolean = runCatching { checkModify(user, r) }.isSuccess
    fun canWriteInto(p: StorageProvider): Boolean = !p.info.readOnly
    suspend fun moveStars(from: Location, to: Location) = stars.moveStars(starKey(from), starKey(to))
    fun displayLocationFor(user: User, l: Location): String = displayLocation(l, roots(user))

    suspend fun setStarred(user: User, ids: List<String>, starred: Boolean) {
        val locs = ids.map { resolve(user, it).loc }
        if (starred) stars.insertStars(locs.map { StarEntity(user.id, starKey(it)) })
        else locs.forEach { stars.deleteStar(user.id, starKey(it)) }
    }

    suspend fun starred(user: User): List<FileItemJson> {
        val set = starSet(user)
        return set.mapNotNull { key ->
            val loc = Location(key.substringBefore(':'), key.substringAfter(':'))
            if (!Scopes.allows(user.allAccess, user.scopePaths, loc) || PathRules.isForbidden(loc.rel)) return@mapNotNull null
            val p = storage.provider(loc.volumeId) ?: return@mapNotNull null
            val e = runCatching { p.stat(loc.rel) }.getOrNull() ?: return@mapNotNull null
            item(user, Resolved(p, loc, e), set)
        }.sortedBy { it.name.lowercase() }
    }

    // ── move / copy ──

    private fun withinOrSame(src: Location, dest: Location) =
        src.volumeId == dest.volumeId && (dest.rel == src.rel || dest.rel.startsWith(src.rel + "/") || src.rel.isEmpty())

    fun validate(user: User, ids: List<String>, destId: String?, mode: String): MoveValidation {
        val errors = mutableListOf<String>()
        val conflicts = mutableListOf<MoveConflict>()
        val dest = resolveFolder(user, destId) ?: return MoveValidation(false, listOf("Choose a volume or folder as the destination."), emptyList(), false)
        var noop = true
        for (id in ids) {
            val src = resolve(user, id)
            val name = src.entry.name
            if (mode == "move" && isUserRoot(user, src.loc)) {
                errors += "$name is a top-level location and cannot be moved."
                continue
            }
            if (mode == "move" && src.loc.parent == dest.loc) continue
            noop = false
            if (src.entry.isDirectory && withinOrSame(src.loc, dest.loc)) {
                errors += "$name cannot be placed inside itself."
                continue
            }
            val target = dest.loc.child(name)
            if (mode == "copy" && target == src.loc) {
                conflicts += MoveConflict(ItemIds.encode(src.loc), name, ItemIds.encode(src.loc), self = true)
            } else if (target != src.loc && io { dest.provider.stat(target.rel) } != null) {
                conflicts += MoveConflict(ItemIds.encode(src.loc), name, ItemIds.encode(target))
            }
        }
        val isNoop = noop && errors.isEmpty()
        return MoveValidation(errors.isEmpty() && conflicts.isEmpty() && !isNoop, errors, conflicts, isNoop)
    }

    /**
     * Moves or copies items into a folder with the desktop host's rules: validated first (409 with
     * conflicts unless a resolution is given), "keepBoth" picks "name (2)", "replace" removes the
     * existing item first via [onReplace]. Copies write through temporary files.
     */
    suspend fun transfer(
        user: User, ids: List<String>, destId: String?, mode: String, resolution: String?, onReplace: suspend (Resolved) -> Unit,
        ctl: OpControl = OpControl.NONE, onDone: suspend (Transferred) -> Unit = {}, names: Map<String, String> = emptyMap(),
        choices: Map<String, ItemChoice> = emptyMap(),
    ): List<Transferred> {
        val (dest, sources) = checkTransfer(user, ids, destId, mode, resolution, names, choices)
        val chosen = chosenNames(ids, sources, resolution, names, choices)
        val out = mutableListOf<Transferred>()
        for ((i, src) in sources.withIndex()) {
            ctl.check()
            val choice = choices[ids[i]] ?: choices[ItemIds.encode(src.loc)]
            if (choice?.action == "merge") {
                mergeInto(user, src.provider, src.loc, dest.provider, dest.loc.child(src.entry.name), "", mode, choice.files, onReplace, ctl, out, onDone)
                ctl.item()
                continue
            }
            val how = if (choice?.action == "replace") "replace" else resolution
            val newName = chosen[i]
            if (mode == "move" && src.loc.parent == dest.loc && (newName == null || newName == src.entry.name)) continue
            var name = newName ?: src.entry.name
            val existing = io { dest.provider.stat(dest.loc.child(name).rel) }
            if (newName != null) {
                // Validated free by checkTransfer.
            } else if (mode == "copy" && dest.loc.child(name) == src.loc) {
                name = uniqueName(dest.provider, dest.loc, name, src.entry.isDirectory) // a copy into its own folder
            } else if (existing != null && dest.loc.child(name) != src.loc) {
                if (how == "replace") {
                    val ex = Resolved(dest.provider, dest.loc.child(name), existing)
                    checkModify(user, ex)
                    onReplace(ex)
                } else {
                    name = uniqueName(dest.provider, dest.loc, name, existing.isDirectory)
                }
            }
            val target = dest.loc.child(name)
            if (mode == "move" && newName != null && src.loc.parent == dest.loc) {
                io { src.provider.rename(src.loc.rel, name) } // a move into its own folder with a new name
                stars.moveStars(starKey(src.loc), starKey(target))
            } else if (mode == "move") {
                val native = src.provider === dest.provider && io { src.provider.moveWithin(src.loc.rel, dest.loc.rel, name) }
                if (native) {
                    ctl.bytes(treeBytes(src.provider, src.loc, src.entry))
                } else {
                    copyTree(src.provider, src.loc, dest.provider, dest.loc, name, ctl)
                    io { src.provider.delete(src.loc.rel) }
                }
                stars.moveStars(starKey(src.loc), starKey(target))
            } else {
                copyTree(src.provider, src.loc, dest.provider, dest.loc, name, ctl)
            }
            ctl.item()
            io { dest.provider.stat(target.rel) }?.let {
                val t = Transferred(src.loc, target, item(user, Resolved(dest.provider, target, it), starSet(user)))
                out += t
                onDone(t)
            }
        }
        return out
    }

    /**
     * Everything [transfer] refuses before changing anything (403/404/400 `invalid_move`/409 `conflict`);
     * returns the destination and the sources.
     */
    fun checkTransfer(
        user: User, ids: List<String>, destId: String?, mode: String, resolution: String?, names: Map<String, String> = emptyMap(),
        choices: Map<String, ItemChoice> = emptyMap(),
    ): Pair<Resolved, List<Resolved>> {
        val dest = resolveFolder(user, destId) ?: throw forbidden("read_only", "Items cannot be placed at the top level. Choose a volume or folder.")
        checkWriteInto(dest.provider)
        val sources = ids.map { resolve(user, it) }
        if (mode == "move") sources.forEach { checkModify(user, it) }
        val v = validate(user, ids, destId, mode)
        if (v.errors.isNotEmpty()) throw badRequest("invalid_move", v.errors.joinToString(" "))
        if (choices.isNotEmpty()) {
            checkChoices(dest, mode, ids, sources, v.conflicts, resolution, chosenNames(ids, sources, resolution, names, choices), choices)
            return dest to sources
        }
        when {
            resolution == "rename" -> checkRenames(dest, mode, ids, sources, v.conflicts, chosenNames(ids, sources, resolution, names))
            v.conflicts.isNotEmpty() && resolution.isNullOrEmpty() ->
                throw FileOpException(409, "conflict", "Items with the same name already exist.", v.conflicts)
            resolution == "replace" && v.conflicts.any { it.self == true } -> throw badRequest("invalid_move", "An item cannot replace itself.")
        }
        return dest to sources
    }

    /** The name chosen for each source (by index) when [resolution] is "rename"; keys are item ids. */
    private fun chosenNames(
        ids: List<String>, sources: List<Resolved>, resolution: String?, names: Map<String, String>, choices: Map<String, ItemChoice> = emptyMap(),
    ): List<String?> = sources.mapIndexed { i, s ->
        val c = choices[ids[i]] ?: choices[ItemIds.encode(s.loc)]
        when {
            c?.action == "rename" -> c.name
            resolution == "rename" -> names[ids[i]] ?: names[ItemIds.encode(s.loc)]
            else -> null
        }
    }

    /**
     * Per-item choices (docs/API.md "Per-item choices"): renamed items are checked like `rename`; `replace` and
     * `merge` answer their clash (never a clash with itself; merge only a folder into a folder); clashes left
     * unanswered are a 409 unless [resolution] is `replace` or `keepBoth`.
     */
    private fun checkChoices(
        dest: Resolved, mode: String, ids: List<String>, sources: List<Resolved>, conflicts: List<MoveConflict>, resolution: String?,
        chosen: List<String?>, choices: Map<String, ItemChoice>,
    ) {
        for (c in choices.values) {
            if (c.action !in setOf("replace", "rename", "merge")) throw badRequest("invalid", "Unknown choice \"${c.action}\".")
            c.files.values.forEach { f -> if (f.action == "rename" && !PathRules.isValidName(f.name.orEmpty())) throw badRequest("invalid_name", "\"${f.name}\" is not a valid name.") }
        }
        val left = renameConflicts(dest, mode, ids, sources, conflicts, chosen).filter { cf ->
            val i = sources.indices.firstOrNull { ids[it] == cf.itemId || ItemIds.encode(sources[it].loc) == cf.itemId } ?: -1
            val c = if (i < 0) null else choices[ids[i]] ?: choices[ItemIds.encode(sources[i].loc)]
            if (c == null || chosen[i] != null || (c.action != "replace" && c.action != "merge")) return@filter true
            if (cf.self == true) throw badRequest("invalid_move", "An item cannot replace or merge into itself.")
            if (c.action == "merge") {
                val there = io { dest.provider.stat(dest.loc.child(sources[i].entry.name).rel) }
                if (!sources[i].entry.isDirectory || there?.isDirectory != true) throw badRequest("invalid_move", "Only a folder can be merged into a folder of the same name.")
            }
            false
        }
        if (left.isNotEmpty() && (resolution.isNullOrEmpty() || resolution == "rename")) throw FileOpException(409, "conflict", "Items with the same name already exist.", left)
    }

    /**
     * Moves or copies the contents of a folder into the existing folder [target]. Free names go straight in,
     * folders on both sides are merged, clashing files follow [files] (path relative to the merged folder):
     * replace (old one via [onReplace]), rename, skip, or keep both when unanswered. After a move the emptied
     * source folders are removed (skipped items stay).
     */
    private suspend fun mergeInto(
        user: User, sp: StorageProvider, src: Location, dp: StorageProvider, target: Location, rel: String, mode: String,
        files: Map<String, FileChoice>, onReplace: suspend (Resolved) -> Unit, ctl: OpControl, out: MutableList<Transferred>,
        onDone: suspend (Transferred) -> Unit,
    ) {
        for (e in io { sp.list(src.rel) }) {
            ctl.check()
            val from = src.child(e.name)
            if (e.name.startsWith(".lanova-part-") || PathRules.isForbidden(from.rel)) continue
            val r = if (rel.isEmpty()) e.name else "$rel/${e.name}"
            var name = e.name
            val there = io { dp.stat(target.child(name).rel) }
            if (there != null) {
                if (e.isDirectory && there.isDirectory) {
                    mergeInto(user, sp, from, dp, target.child(name), r, mode, files, onReplace, ctl, out, onDone)
                    continue
                }
                val f = files[r]
                when (f?.action) {
                    "skip" -> { ctl.bytes(treeBytes(sp, from, e)); continue }
                    "replace" -> {
                        val ex = Resolved(dp, target.child(name), there)
                        checkModify(user, ex)
                        onReplace(ex)
                    }
                    "rename" -> name = uniqueIfTaken(dp, target, f.name!!, e.isDirectory)
                    else -> name = uniqueName(dp, target, name, there.isDirectory)
                }
            }
            val to = target.child(name)
            if (mode == "move") {
                val native = sp === dp && io { sp.moveWithin(from.rel, target.rel, name) }
                if (native) ctl.bytes(treeBytes(sp, from, e))
                else {
                    copyTree(sp, from, dp, target, name, ctl)
                    io { sp.delete(from.rel) }
                }
                stars.moveStars(starKey(from), starKey(to))
            } else copyTree(sp, from, dp, target, name, ctl)
            io { dp.stat(to.rel) }?.let {
                val t = Transferred(from, to, item(user, Resolved(dp, to, it), starSet(user)))
                out += t
                onDone(t)
            }
        }
        if (mode == "move" && io { sp.list(src.rel) }.isEmpty()) runCatching { io { sp.delete(src.rel) } }
    }

    /**
     * `resolution: "rename"`: every chosen name must be valid (400 `invalid_name`) and free in [dest]; items
     * without a chosen name must not conflict. Everything is checked before anything changes (409 lists all).
     */
    private fun checkRenames(dest: Resolved, mode: String, ids: List<String>, sources: List<Resolved>, conflicts: List<MoveConflict>, chosen: List<String?>) {
        val out = renameConflicts(dest, mode, ids, sources, conflicts, chosen)
        if (out.isNotEmpty()) throw FileOpException(409, "conflict", "Items with the same name already exist.", out)
    }

    /** [checkRenames] without throwing: the clashes left (invalid names still throw). */
    private fun renameConflicts(dest: Resolved, mode: String, ids: List<String>, sources: List<Resolved>, conflicts: List<MoveConflict>, chosen: List<String?>): List<MoveConflict> {
        chosen.forEach { n -> if (n != null && !PathRules.isValidName(n)) throw badRequest("invalid_name", "\"$n\" is not a valid name.") }
        chosen.forEach { n -> if (n != null && PathRules.isForbidden(dest.loc.child(n).rel)) throw forbidden("protected", "This location is not accessible.") }
        val out = mutableListOf<MoveConflict>()
        val taken = HashSet<String>()
        for ((i, src) in sources.withIndex()) {
            val id = ItemIds.encode(src.loc)
            val n = chosen[i]
            if (n == null) {
                out += conflicts.filter { it.itemId == id || it.itemId == ids[i] }
                continue
            }
            val target = dest.loc.child(n)
            val sameItem = mode == "move" && src.loc.parent == dest.loc && n.equals(src.entry.name, ignoreCase = true)
            val existing = if (sameItem) null else io { dest.provider.stat(target.rel) }
            // Names are compared case-insensitively among the chosen ones, so two items never claim one name.
            if (existing != null || !taken.add(n.lowercase())) out += MoveConflict(id, n, ItemIds.encode(target))
        }
        return out
    }

    /** Total size of the files in a file or folder (links and special files are not counted). */
    fun treeBytes(p: StorageProvider, loc: Location, e: Entry, ctl: OpControl = OpControl.NONE): Long {
        if (!e.isDirectory) return e.size
        var sum = 0L
        val stack = ArrayDeque(listOf(loc))
        while (stack.isNotEmpty()) {
            ctl.check()
            val dir = stack.removeLast()
            for (c in runCatching { p.list(dir.rel) }.getOrDefault(emptyList())) {
                if (c.name.startsWith(".lanova-part-") || PathRules.isForbidden(dir.child(c.name).rel)) continue
                if (c.isDirectory) stack.addLast(dir.child(c.name)) else sum += c.size
            }
        }
        return sum
    }

    suspend fun duplicate(user: User, id: String): FileItemJson {
        val src = resolve(user, id)
        if (isUserRoot(user, src.loc)) throw forbidden("read_only", "Top-level locations cannot be duplicated.")
        checkWriteInto(src.provider)
        val parent = src.loc.parent!!
        val name = uniqueName(src.provider, parent, src.entry.name, src.entry.isDirectory)
        copyTree(src.provider, src.loc, src.provider, parent, name)
        val loc = parent.child(name)
        return item(user, Resolved(src.provider, loc, io { src.provider.stat(loc.rel) } ?: throw notFound()), emptySet())
    }

    /** [name] when it is free in [dir], else [uniqueName]. */
    fun uniqueIfTaken(p: StorageProvider, dir: Location, name: String, isDir: Boolean): String =
        if (io { p.stat(dir.child(name).rel) } == null) name else uniqueName(p, dir, name, isDir)

    /** "name (2).ext", "name (3).ext", … (folders keep dots in their name). */
    fun uniqueName(p: StorageProvider, dir: Location, name: String, isDir: Boolean): String {
        val ext = if (isDir) "" else FileKinds.extension(name).let { if (it.isEmpty()) "" else name.substring(name.length - it.length - 1) }
        val stem = name.removeSuffix(ext)
        var n = 2
        while (true) {
            val c = "$stem ($n)$ext"
            if (io { p.stat(dir.child(c).rel) } == null) return c
            n++
        }
    }

    /** Copies a file or folder (recursively) into [destDir] as [name]; removes the partial copy on failure. */
    fun copyTree(sp: StorageProvider, src: Location, dp: StorageProvider, destDir: Location, name: String, ctl: OpControl = OpControl.NONE) {
        val e = io { sp.stat(src.rel) } ?: throw notFound()
        // Never let the clean-up below remove an item that was there before.
        if (io { dp.stat(destDir.child(name).rel) } != null) throw exists(name)
        try {
            copyRec(sp, src, e, dp, destDir, name, ctl)
        } catch (t: Throwable) {
            runCatching { dp.delete(destDir.child(name).rel) }
            throw t
        }
    }

    private fun copyRec(sp: StorageProvider, src: Location, e: Entry, dp: StorageProvider, destDir: Location, name: String, ctl: OpControl) {
        ctl.check()
        if (e.isDirectory) {
            io { dp.mkdir(destDir.rel, name) }
            val target = destDir.child(name)
            for (child in io { sp.list(src.rel) }) {
                if (child.name.startsWith(".lanova-part-") || PathRules.isForbidden(src.child(child.name).rel)) continue
                copyRec(sp, src.child(child.name), child, dp, target, child.name, ctl)
            }
        } else {
            io { dp.writeNew(destDir.rel, name, e.modifiedAt.takeIf { it > 0 }) { out -> sp.openRead(src.rel).use { copyStream(it, out, ctl) } } }
        }
    }

    // ── upload ──

    /**
     * Saves one uploaded file (its name may be a relative path for folder uploads). Intermediate folders
     * are created; an existing file is kept and the upload gets a unique name, like the desktop host.
     */
    /** Validates an upload's relative path below [parent] without creating anything; returns its segments. */
    fun checkUploadName(parent: Resolved, relName: String): List<String> {
        val segs = relName.replace('\\', '/').split('/').filter { it.isNotEmpty() && it != "." }
        if (segs.isEmpty()) throw badRequest("invalid_name", "Missing file name.")
        segs.firstOrNull { !PathRules.isValidName(it) }?.let { throw badRequest("invalid_name", "\"$it\" is not a valid name.") }
        if (PathRules.isForbidden(segs.fold(parent.loc) { l, s -> l.child(s) }.rel)) throw forbidden("protected", "This location is not accessible.")
        return segs
    }

    fun saveUpload(user: User, parent: Resolved, relName: String, body: InputStream, maxBytes: Long?): FileItemJson {
        checkWriteInto(parent.provider)
        val segs = checkUploadName(parent, relName)
        var dir = parent.loc
        for (s in segs.dropLast(1)) {
            val next = dir.child(s)
            val st = io { parent.provider.stat(next.rel) }
            if (st == null) io { runCatching { parent.provider.mkdir(dir.rel, s) }.onFailure { if (it !is ExistsException) throw it } }
            else if (!st.isDirectory) throw exists(s)
            dir = next
        }
        if (PathRules.isForbidden(dir.child(segs.last()).rel)) throw forbidden("protected", "This location is not accessible.")
        var name = segs.last()
        io { parent.provider.stat(dir.child(name).rel) }?.let { name = uniqueName(parent.provider, dir, name, false) }
        io {
            parent.provider.writeNew(dir.rel, name) { out ->
                val buf = ByteArray(256 * 1024)
                var total = 0L
                while (true) {
                    val n = body.read(buf)
                    if (n < 0) break
                    total += n
                    if (maxBytes != null && total > maxBytes) throw FileOpException(413, "too_large", "The file is larger than the allowed upload size.")
                    out.write(buf, 0, n)
                }
            }
        }
        val loc = dir.child(name)
        return item(user, Resolved(parent.provider, loc, io { parent.provider.stat(loc.rel) } ?: throw notFound()), emptySet())
    }

    // ── download ──

    /** Streams [items] (files and folders) as a zip; UTF-8 names, no partial-file or forbidden entries. */
    fun writeZip(items: List<Resolved>, out: OutputStream) {
        ZipOutputStream(out).use { zip ->
            val used = mutableSetOf<String>()
            for (r in items) {
                var base = r.entry.name.ifEmpty { r.provider.info.name }
                var n = 2
                while (base in used) base = "${r.entry.name} (${n++})"
                used += base
                zipRec(zip, r.provider, r.loc, r.entry, base)
            }
        }
    }

    private fun zipRec(zip: ZipOutputStream, p: StorageProvider, loc: Location, e: Entry, path: String) {
        if (e.isDirectory) {
            zip.putNextEntry(ZipEntry("$path/").apply { time = e.modifiedAt })
            zip.closeEntry()
            for (c in runCatching { p.list(loc.rel) }.getOrDefault(emptyList())) {
                if (c.name.startsWith(".lanova-part-") || PathRules.isForbidden(loc.child(c.name).rel)) continue
                zipRec(zip, p, loc.child(c.name), c, "$path/${c.name}")
            }
        } else {
            zip.putNextEntry(ZipEntry(path).apply { time = e.modifiedAt })
            runCatching { p.openRead(loc.rel).use { it.copyTo(zip, 256 * 1024) } }
            zip.closeEntry()
        }
    }

    // ── search ──

    data class SearchOptions(val query: String, val kinds: Set<String>, val date: String?, val limit: Int)

    /** Walks the user's locations (or one folder) by name; stops at [deadlineMs] or the limit. */
    suspend fun search(user: User, folderId: String?, global: Boolean, o: SearchOptions, deadlineMs: Long): List<FileItemJson> {
        val starred = starSet(user)
        val q = o.query.trim().lowercase()
        val limit = if (o.limit <= 0 || o.limit > 1000) 500 else o.limit
        val starts: List<Pair<StorageProvider, Location>> = if (!global) {
            resolveFolder(user, folderId)?.let { listOf(it.provider to it.loc) }
        } else {
            null
        } ?: roots(user).mapNotNull { l -> storage.provider(l.volumeId)?.let { it to l } }
        val out = mutableListOf<FileItemJson>()
        val stack = ArrayDeque(starts)
        while (stack.isNotEmpty() && out.size < limit && System.currentTimeMillis() < deadlineMs) {
            val (p, dir) = stack.removeLast()
            val kids = runCatching { p.list(dir.rel) }.getOrNull() ?: continue
            for (k in kids) {
                val loc = dir.child(k.name)
                if (k.name.startsWith(".") || PathRules.isForbidden(loc.rel)) continue
                if (k.isDirectory) stack.addLast(p to loc)
                if (q.isNotEmpty() && q !in k.name.lowercase()) continue
                if (o.kinds.isNotEmpty() && FileKinds.kind(k.name, k.isDirectory) !in o.kinds) continue
                if (!matchDate(k.modifiedAt, o.date)) continue
                out += item(user, Resolved(p, loc, k), starred)
                if (out.size >= limit) break
            }
        }
        return out
    }

    private fun matchDate(t: Long, f: String?): Boolean {
        val age = System.currentTimeMillis() - t
        val day = 24L * 60 * 60 * 1000
        return when (f) {
            "today" -> !Instant.ofEpochMilli(t).isBefore(Instant.now().atZone(ZoneId.systemDefault()).truncatedTo(ChronoUnit.DAYS).toInstant())
            "week" -> age <= 7 * day
            "month" -> age <= 31 * day
            "year" -> age <= 365 * day
            "older" -> age > 365 * day
            else -> true
        }
    }

    companion object {
        fun iso(ms: Long): String = Instant.ofEpochMilli(ms).truncatedTo(ChronoUnit.SECONDS).toString()

        /** Maps storage exceptions onto API errors. */
        fun <T> io(block: () -> T): T = try {
            block()
        } catch (e: FileOpException) {
            throw e
        } catch (e: ExistsException) {
            throw exists(e.name)
        } catch (_: OutsideVolumeException) {
            throw forbidden("outside_scope", "This location is outside the volume.")
        } catch (_: VolumeUnavailableException) {
            throw notFound("This storage is not available.")
        } catch (_: FileNotFoundException) {
            throw notFound()
        } catch (e: SecurityException) {
            throw forbidden("os_denied", "Android refused access: ${e.message ?: "permission denied"}")
        }
    }
}
