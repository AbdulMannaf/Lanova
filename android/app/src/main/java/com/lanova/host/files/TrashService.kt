package com.lanova.host.files

import com.lanova.host.auth.User
import com.lanova.host.data.HistoryDao
import com.lanova.host.data.TrashEntity
import com.lanova.host.storage.Location
import com.lanova.host.storage.PathRules
import com.lanova.host.storage.Scopes
import com.lanova.host.server.scopePaths
import com.lanova.host.storage.StorageSource
import com.lanova.host.storage.Entry
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.SecureRandom
import java.util.Base64

/**
 * App-managed trash (ADR-16): an item moves into ".lanova-trash/<slot>" at the root of its own volume
 * (a native move, so it is instant and never copies), and its original location is kept in Room for
 * restore. Volumes that cannot move natively or are read-only report `trash_unavailable` instead of
 * pretending a permanent delete is reversible.
 */
class TrashService(private val storage: StorageSource, private val dao: HistoryDao, private val clock: () -> Long = System::currentTimeMillis) {
    private val rng = SecureRandom()

    companion object {
        fun id(row: Long) = "t$row"
        fun row(id: String): Long? = id.takeIf { it.startsWith("t") }?.substring(1)?.toLongOrNull()

        private val b64e = Base64.getUrlEncoder().withoutPadding()
        private val b64d = Base64.getUrlDecoder()

        /** Id of an item inside a trashed folder: `t<row>.<base64url(relative path)>` ([rel] "" = the trashed item itself). */
        fun nestedId(row: Long, rel: String): String = if (rel.isEmpty()) id(row) else "t$row." + b64e.encodeToString(rel.toByteArray(Charsets.UTF_8))

        /**
         * Splits a trash id into row + canonical relative path ("" for `t<row>`); null when [id] is not a trash id.
         * Empty, absolute, `..`, non-canonical or undecodable paths are 400 `invalid_id`.
         */
        fun parse(id: String): Pair<Long, String>? {
            if (!id.startsWith("t")) return null
            val invalid = FileOpException(400, "invalid_id", "Invalid item id.")
            val dot = id.indexOf('.')
            if (dot < 0) return (row(id) ?: throw invalid) to ""
            val row = id.substring(1, dot).toLongOrNull() ?: throw invalid
            val enc = id.substring(dot + 1)
            if (enc.isEmpty() || '=' in enc) throw invalid
            val bytes = runCatching { b64d.decode(enc) }.getOrNull() ?: throw invalid
            val rel = runCatching {
                Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes)).toString()
            }.getOrNull() ?: throw invalid
            if (rel.isEmpty() || rel.startsWith("/") || PathRules.normalize(rel) != rel || rel.split('/').any { it.isEmpty() }) throw invalid
            return row to rel
        }
    }

    fun supported(volumeId: String): Boolean = storage.provider(volumeId)?.info?.supportsTrash == true

    /** Moves [r] into its volume's trash; returns the trash id. */
    suspend fun moveToTrash(userId: Long?, r: Resolved): String {
        val p = r.provider
        if (!p.info.supportsTrash) {
            throw FileOpException(400, "trash_unavailable", "This storage does not support the trash. Delete permanently instead.")
        }
        FilesService.io {
            if (p.stat(PathRules.TRASH_DIR) == null) p.mkdir("", PathRules.TRASH_DIR)
        }
        val slot = ByteArray(8).also(rng::nextBytes).joinToString("") { "%02x".format(it) }
        val moved = FilesService.io { p.moveWithin(r.loc.rel, PathRules.TRASH_DIR, slot) }
        if (!moved) throw FileOpException(400, "trash_unavailable", "This storage does not support the trash. Delete permanently instead.")
        val row = try {
            dao.insertTrash(
                TrashEntity(
                    userId = userId, volumeId = r.loc.volumeId, originalRel = r.loc.rel, trashRel = "${PathRules.TRASH_DIR}/$slot",
                    name = r.entry.name, isDir = r.entry.isDirectory, size = if (r.entry.isDirectory) 0 else r.entry.size, deletedAt = clock(),
                ),
            )
        } catch (t: Throwable) {
            runCatching { p.moveWithin("${PathRules.TRASH_DIR}/$slot", r.loc.rel.substringBeforeLast('/', ""), r.entry.name) } // keep disk and index consistent
            throw t
        }
        return id(row)
    }

    /** Entries visible to [ownerId] (null = all users, for root). Entries removed outside Lanova are forgotten. */
    suspend fun list(ownerId: Long?): List<TrashEntity> = dao.trash(ownerId).filter { e ->
        val p = storage.provider(e.volumeId) ?: return@filter false // ejected volume: keep the entry, hide it
        val exists = runCatching { p.stat(e.trashRel) != null }.getOrDefault(true)
        if (!exists) dao.deleteTrash(e.id)
        exists
    }

    suspend fun get(id: String, ownerId: Long?): TrashEntity {
        val e = row(id)?.let { dao.trashEntry(it) }
        if (e == null || (ownerId != null && e.userId != ownerId)) throw FileOpException(404, "not_found", "The item is no longer in the trash.")
        return e
    }

    /**
     * A trashed file for preview (GET /files/{trashId}/content and /thumbnail): only its owner (root: any) and
     * only while the original location is inside the user's current locations. The entry keeps the original
     * name (and no provider MIME type), so the type comes from the original name; folders stay folders (400).
     */
    suspend fun resolveForRead(id: String, user: User): Resolved {
        if (parse(id)?.second?.isNotEmpty() == true) return resolveTrashed(id, user).resolved
        val e = get(id, if (user.isRoot) null else user.id)
        val gone = FileOpException(404, "not_found", "The item is no longer in the trash.")
        if (!Scopes.allows(user.allAccess, user.scopePaths, Location(e.volumeId, e.originalRel))) throw gone
        val p = storage.provider(e.volumeId)?.takeIf { it.info.available } ?: throw gone
        val entry = FilesService.io { p.stat(e.trashRel) } ?: throw gone
        return Resolved(p, Location(e.volumeId, e.trashRel), entry.copy(name = e.name, mimeType = null))
    }

    /** An item inside a trashed folder (or the trashed item itself when [rel] is ""). */
    class Trashed(val entry: TrashEntity, val rel: String, val resolved: Resolved) {
        /** Where the item was before it was trashed (for display and scope checks only). */
        val original: Location get() = Location(entry.volumeId, if (rel.isEmpty()) entry.originalRel else "${entry.originalRel}/$rel")
    }

    /**
     * Any trash id (`t<row>` or `t<row>.<path>`) for preview: owner only (root: any), original location inside the
     * user's current locations (else 404), links are never followed (an item reached through one is 404).
     */
    suspend fun resolveTrashed(itemId: String, user: User): Trashed {
        val (row, rel) = parse(itemId) ?: throw FileOpException(400, "invalid_id", "Invalid item id.")
        val e = get(TrashService.id(row), if (user.isRoot) null else user.id)
        val gone = FileOpException(404, "not_found", "The item is no longer in the trash.")
        if (!Scopes.allows(user.allAccess, user.scopePaths, Location(e.volumeId, e.originalRel))) throw gone
        val p = storage.provider(e.volumeId)?.takeIf { it.info.available } ?: throw gone
        val path = if (rel.isEmpty()) e.trashRel else "${e.trashRel}/$rel"
        val entry = FilesService.io { runCatching { p.scanStat(path) }.getOrNull() } ?: throw gone
        val named = if (rel.isEmpty()) entry.copy(name = e.name, mimeType = null) else entry.copy(mimeType = null)
        return Trashed(e, rel, Resolved(p, Location(e.volumeId, path), named))
    }

    /** Contents of a trashed folder (or a folder inside one), hidden entries included, links skipped. */
    suspend fun children(t: Trashed): List<Pair<String, Entry>> {
        if (!t.resolved.entry.isDirectory) throw FileOpException(400, "invalid", "This item is not a folder.")
        val list = FilesService.io { t.resolved.provider.scanList(t.resolved.loc.rel, null) }
        return list.filter { it.name.isNotEmpty() && '/' !in it.name && it.name != "." && it.name != ".." }
            .sortedWith(compareBy<Entry>({ !it.isDirectory }, { it.name.lowercase() }))
            .map { (if (t.rel.isEmpty()) it.name else "${t.rel}/${it.name}") to it.copy(mimeType = null) }
    }

    /** Moves an entry back to its original folder (recreating missing folders); a clash gets a unique name. */
    suspend fun restore(e: TrashEntity, files: FilesService): Location {
        val p = storage.provider(e.volumeId) ?: throw FileOpException(404, "not_found", "This storage is not available.")
        if (p.info.readOnly) throw FileOpException(403, "read_only", "This storage is read-only.")
        val original = Location(e.volumeId, e.originalRel)
        val parent = original.parent ?: Location(e.volumeId, "")
        var dir = Location(e.volumeId, "")
        for (seg in parent.rel.split('/').filter { it.isNotEmpty() }) {
            val next = dir.child(seg)
            if (FilesService.io { p.stat(next.rel) } == null) FilesService.io { p.mkdir(dir.rel, seg) }
            dir = next
        }
        var name = e.name
        if (FilesService.io { p.stat(parent.child(name).rel) } != null) name = files.uniqueName(p, parent, name, e.isDir)
        if (!FilesService.io { p.moveWithin(e.trashRel, parent.rel, name) }) {
            throw FileOpException(400, "trash_unavailable", "This storage cannot restore the item.")
        }
        dao.deleteTrash(e.id)
        return parent.child(name)
    }

    suspend fun deleteForever(e: TrashEntity) {
        storage.provider(e.volumeId)?.let { p -> FilesService.io { runCatching { p.delete(e.trashRel) } } }
        dao.deleteTrash(e.id)
    }
}
