package com.lanova.host.server

import kotlinx.serialization.json.JsonObject
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Perm
import com.lanova.host.data.HistoryDao
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.files.Act
import com.lanova.host.files.ActivityLog
import com.lanova.host.files.Actor
import com.lanova.host.files.DuplicateScans
import com.lanova.host.files.FileItemJson
import com.lanova.host.files.FileKinds
import com.lanova.host.files.FileOpException
import com.lanova.host.files.FilesService
import com.lanova.host.files.TrashService
import com.lanova.host.files.Undo
import com.lanova.host.files.UndoState
import com.lanova.host.files.describeUA
import com.lanova.host.files.osFamily
import com.lanova.host.files.osLabel
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.storage.PathRules
import com.lanova.host.storage.Scopes
import com.lanova.host.storage.StorageSource
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import java.net.InetAddress

/** Everything the file/host routes share. Built once per process (LanovaApp) or per test. */
class HostServices(
    db: LanovaDatabase,
    val storage: StorageSource,
    clock: () -> Long = System::currentTimeMillis,
    /** Shared with the storage registry (storage events); one per process. */
    val events: EventHub = EventHub(),
    val duplicates: DuplicateScans = DuplicateScans(storage, clock),
    /** Keeps the CPU awake while a background task runs (Android: a partial wake lock). */
    taskWake: com.lanova.host.files.ScanWake? = null,
    /** Free bytes on a volume, for the archive space check (tests inject one). */
    freeSpace: (com.lanova.host.storage.StorageProvider) -> Long = { p -> storage.volumes().firstOrNull { it.id == p.info.id }?.freeBytes ?: p.info.freeBytes },
    /** Private folder for chunked-upload staging (Android: the app cache). */
    uploadStaging: java.io.File = java.nio.file.Files.createTempDirectory("lanova-uploads").toFile(),
    stagingFree: (() -> Long)? = null,
) {
    val history: HistoryDao = db.history()
    val watcher = com.lanova.host.files.FolderWatcher(storage, events, clock)
    val files = FilesService(storage, db.storage()).also { it.onListed = watcher::listed }
    val trash = TrashService(storage, history, clock)
    val log = ActivityLog(history, clock)
    val undo = Undo(storage, files, trash, history, log)
    val ops = com.lanova.host.files.FileOperations(files, trash, log)
    val tasks = com.lanova.host.files.Tasks(storage, files, ops, clock, taskWake, freeSpace)
    val uploads = com.lanova.host.files.Uploads(files, uploadStaging, clock, freeSpace, stagingFree ?: { uploadStaging.usableSpace })
}

fun CallContext.actor() = Actor(user.id, user.name, ip, describeUA(session.userAgent))

@Serializable
data class UserActivityJson(
    val id: String,
    val type: String,
    val itemName: String,
    val itemType: String,
    val location: String,
    val timestamp: String,
    val device: String,
    val details: Map<String, String>? = null,
    val undo: UndoState,
)

@Serializable
data class ActivityJson(
    val id: String, val type: String, val itemId: String, val itemName: String, val itemType: String,
    val device: String, val timestamp: String, val details: String? = null,
)

@Serializable
data class DeviceJson(
    val id: String, val name: String, val kind: String, val os: String, val osFamily: String, val ipv4: String,
    val macAddress: String, val browser: String, val status: String, val accessLevel: String, val connectedAt: String,
    val lastActiveAt: String, val isHost: Boolean, val isCurrent: Boolean, val transferredBytes: Long, val user: String,
)

private val myType = mapOf(
    Act.UPLOAD to "upload", Act.DOWNLOAD to "download", Act.RENAME to "rename", Act.MOVE to "move", Act.COPY to "copy",
    Act.CREATE to "create_folder", Act.TRASH to "trash", Act.DELETE to "delete_permanent", Act.RESTORE to "restore", Act.EDIT to "edit",
)
/** The overview's Activity type set has no trash/permanent distinction (desktop api/host.go). */
private val overviewType = myType + mapOf(Act.TRASH to "delete", Act.DELETE to "delete")

private fun trashItem(e: com.lanova.host.data.TrashEntity, files: FilesService, user: com.lanova.host.auth.User): TrashItemJson {
    val at = FilesService.iso(e.deletedAt)
    val original = Location(e.volumeId, e.originalRel)
    return FileItemJson(
        id = TrashService.id(e.id), name = e.name, type = if (e.isDir) "folder" else "file",
        mimeType = if (e.isDir) null else FileKinds.mime(e.name, null), extension = if (e.isDir) null else FileKinds.extension(e.name).ifEmpty { null },
        size = e.size, parentId = ItemIds.ROOT, modifiedAt = at, createdAt = at, isStarred = false,
        location = files.displayLocationFor(user, original).ifEmpty { null },
    ).withTrash(at)
}

/** FileItem has `isTrashed`/`trashedAt`; kept out of FileItemJson so live items never send them. */
@Serializable
internal data class TrashItemJson(
    val id: String, val name: String, val type: String, val mimeType: String? = null, val extension: String? = null,
    val size: Long, val parentId: String, val modifiedAt: String, val createdAt: String, val isStarred: Boolean,
    val isShared: Boolean, val isTrashed: Boolean, val trashedAt: String, val location: String? = null,
)

private fun FileItemJson.withTrash(at: String) = TrashItemJson(id, name, type, mimeType, extension, size, parentId, modifiedAt, createdAt, isStarred, isShared, true, at, location)

/**
 * An item inside a trashed folder (docs/API.md "Trash"): `parentId` = the folder it is in (the trashed item's
 * own id for its direct children), `location` = the original location of that folder.
 */
internal fun nestedTrashItem(e: com.lanova.host.data.TrashEntity, rel: String, entry: com.lanova.host.storage.Entry, files: FilesService, user: com.lanova.host.auth.User): TrashItemJson {
    val modified = FilesService.iso(entry.modifiedAt)
    val dir = entry.isDirectory
    return FileItemJson(
        id = TrashService.nestedId(e.id, rel), name = rel.substringAfterLast('/'), type = if (dir) "folder" else "file",
        mimeType = if (dir) null else FileKinds.mime(entry.name, null), extension = if (dir) null else FileKinds.extension(entry.name).ifEmpty { null },
        size = if (dir) 0 else entry.size, parentId = TrashService.nestedId(e.id, rel.substringBeforeLast('/', "")),
        modifiedAt = modified, createdAt = FilesService.iso(entry.createdAt?.takeIf { it > 0 } ?: entry.modifiedAt), isStarred = false,
        location = files.displayLocationFor(user, Location(e.volumeId, "${e.originalRel}/$rel")).ifEmpty { null },
    ).withTrash(FilesService.iso(e.deletedAt))
}

fun Route.hostRoutes(auth: AuthService, h: HostServices) {
    val files = h.files
    fun owner(c: CallContext): Long? = if (c.user.isRoot) null else c.user.id // root sees every user's trash
    fun inScope(c: CallContext, l: Location) = !PathRules.isForbidden(l.rel) && Scopes.allows(c.user.allAccess, c.user.scopePaths, l)

    // ── trash ──
    authed(auth, "/trash", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        val items = h.trash.list(owner(c)).filter { inScope(c, Location(it.volumeId, it.originalRel)) }.map { trashItem(it, files, c.user) }
        respondJson(HttpStatusCode.OK, ApiJson.encodeToString(ListSerializer(TrashItemJson.serializer()), items))
    }
    // Host-format paths of the folders holding this user's trashed items (one ".lanova-trash" per volume).
    authed(auth, "/trash/locations", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        val paths = h.trash.list(owner(c)).filter { inScope(c, Location(it.volumeId, it.originalRel)) }
            .map { it.volumeId }.distinct()
            .mapNotNull { v -> runCatching { files.hostPath(Location(v, PathRules.TRASH_DIR)) }.getOrNull() }
            .distinct()
        respondJson(HttpStatusCode.OK, JsonObject(mapOf("paths" to JsonArray(paths.map { JsonPrimitive(it) }))).toString())
    }
    authed(auth, "/trash/{id}/children", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files {
            val t = h.trash.resolveTrashed(parameters["id"]!!, c.user)
            val items = h.trash.children(t).map { (rel, entry) -> nestedTrashItem(t.entry, rel, entry, files, c.user) }
            respondJson(HttpStatusCode.OK, ApiJson.encodeToString(ListSerializer(TrashItemJson.serializer()), items))
        }
    }
    delete("/trash") {
        com.lanova.host.files.FolderSizeCache.clear()
        val c = call.authenticate(auth) ?: return@delete
        if (!call.need(c, Perm.DELETE_PERMANENT)) return@delete
        val n = h.ops.emptyTrash(h.ops.trashToEmpty(c.user), c.actor())
        call.respondJson(HttpStatusCode.OK, n.toString())
    }
    suspend fun restore(c: CallContext, ids: List<String>) {
        for (id in ids) {
            val e = h.trash.get(id, owner(c))
            val l = Location(e.volumeId, e.originalRel)
            if (!inScope(c, l)) throw FileOpException(403, "outside_scope", "This location is outside your accessible locations.")
            val restored = h.trash.restore(e, files)
            h.log.record(Act.RESTORE, c.actor(), item = restored, isDir = e.isDir)
        }
    }
    authed(auth, "/trash/restore", HttpMethod.Post) { c ->
        if (!need(c, Perm.RESTORE)) return@authed
        val ids = runCatching { (ApiJson.parseToJsonElement(receiveText()).jsonObject["ids"] as JsonArray).mapNotNull { (it as? JsonPrimitive)?.contentOrNull } }.getOrNull()
            ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        files { restore(c, ids); respondJson(HttpStatusCode.OK, """{"restoredToRoot":0}""") }
    }
    authed(auth, "/trash/{id}/restore", HttpMethod.Post) { c ->
        if (!need(c, Perm.RESTORE)) return@authed
        files { restore(c, listOf(parameters["id"]!!)); respondJson(HttpStatusCode.OK, """{"restoredToRoot":false}""") }
    }

    // ── recent files (from the caller's activity) ──
    authed(auth, "/files/recent", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        val limit = request.queryParameters["limit"]?.toIntOrNull()?.takeIf { it in 1..200 } ?: 60
        val seen = HashSet<String>()
        val out = mutableListOf<FileItemJson>()
        for (e in h.history.fileEvents(c.user.id, 500)) {
            if (out.size >= limit) break
            if (e.itemIsDir || e.itemPath.isEmpty() || !seen.add(e.itemPath)) continue
            val l = ActivityLog.location(e) ?: continue
            if (!inScope(c, l)) continue
            val r = runCatching { files.resolve(c.user, ItemIds.encode(l)) }.getOrNull() ?: continue
            if (!r.entry.isDirectory) out += files.item(c.user, r, files.starSet(c.user))
        }
        respondJson(HttpStatusCode.OK, ApiJson.encodeToString(ListSerializer(FileItemJson.serializer()), out))
    }

    // ── activity ──
    authed(auth, "/activity/mine", HttpMethod.Get) { c ->
        val limit = request.queryParameters["limit"]?.toIntOrNull()?.takeIf { it in 1..500 } ?: 100
        val out = mutableListOf<UserActivityJson>()
        for (e in h.history.fileEvents(c.user.id, limit)) {
            val t = myType[e.type] ?: continue
            val l = ActivityLog.location(e) ?: continue
            val d = ActivityLog.details(e)
            val shown = listOf("from", "to", "undone").mapNotNull { k -> d[k]?.let { k to ((it as? JsonPrimitive)?.contentOrNull ?: it.toString()) } }.toMap()
            out += UserActivityJson(
                id = e.id.toString(), type = t, itemName = l.name.ifEmpty { l.volumeId }, itemType = if (e.itemIsDir) "folder" else "file",
                location = files.displayLocationFor(c.user, l), timestamp = FilesService.iso(e.at),
                device = (d["device"] as? JsonPrimitive)?.contentOrNull ?: "", details = shown.ifEmpty { null }, undo = h.undo.check(c.user, e),
            )
        }
        respondJson(HttpStatusCode.OK, ApiJson.encodeToString(ListSerializer(UserActivityJson.serializer()), out))
    }
    authed(auth, "/activity/{id}/undo", HttpMethod.Post) { c ->
        val id = parameters["id"]?.toLongOrNull() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid activity id.", "invalid_id")
        val e = h.history.event(id)?.takeIf { it.userId == c.user.id && it.type.startsWith("file.") }
            ?: return@authed respondError(HttpStatusCode.NotFound, "Activity not found.", "not_found")
        files { h.undo.undo(c.user, e, c.actor()); respond(HttpStatusCode.NoContent) }
    }
    authed(auth, "/activity", HttpMethod.Get) { c ->
        val limit = request.queryParameters["limit"]?.toIntOrNull()?.takeIf { it in 1..1000 } ?: 100
        val ownerId = if (c.user.can(Perm.ACTIVITY_VIEW_ALL)) null else c.user.id
        val out = h.history.fileEvents(ownerId, limit).mapNotNull { e ->
            val t = overviewType[e.type] ?: return@mapNotNull null
            val l = ActivityLog.location(e)
            if (l != null && !inScope(c, l)) return@mapNotNull null
            val dev = (ActivityLog.details(e)["device"] as? JsonPrimitive)?.contentOrNull.orEmpty()
            ActivityJson(
                id = e.id.toString(), type = t, itemId = l?.let(ItemIds::encode) ?: "", itemName = l?.name?.ifEmpty { l.volumeId } ?: "",
                itemType = if (e.itemIsDir) "folder" else "file", device = "${e.actor} · $dev".trim(' ', '·'), timestamp = FilesService.iso(e.at),
            )
        }
        respondJson(HttpStatusCode.OK, ApiJson.encodeToString(ListSerializer(ActivityJson.serializer()), out))
    }

    // ── devices = browser sessions (ADR-13) ──
    suspend fun devices(c: CallContext): List<DeviceJson> {
        val now = System.currentTimeMillis()
        val blocked = h.history.blocked().toSet()
        val levels = HashMap<Long, String>()
        return h.history.recentSessions(now - 30L * 24 * 60 * 60 * 1000).mapNotNull { s ->
            if (!c.user.can(Perm.DEVICES_MANAGE) && s.userId != c.user.id) return@mapNotNull null
            if (s.revokedAt != null && s.ip !in blocked) return@mapNotNull null
            val level = levels.getOrPut(s.userId) { auth.user(s.userId)?.accessLevel ?: "none" }
            val ua = s.userAgent
            val fam = osFamily(ua)
            val kind = when {
                "Mobile" in ua || "iPhone" in ua -> "phone"
                "iPad" in ua || "Tablet" in ua -> "tablet"
                else -> "desktop"
            }
            val age = now - s.lastSeenAt
            DeviceJson(
                id = "s${s.id}", name = "${s.displayName.ifBlank { s.username }} · ${describeUA(ua)}", kind = kind, os = osLabel(fam), osFamily = fam,
                ipv4 = s.ip, macAddress = "", browser = describeUA(ua),
                status = when {
                    s.ip in blocked -> "blocked"
                    age < 6 * 60 * 1000 -> "online"
                    age < 60 * 60 * 1000 -> "idle"
                    else -> "offline"
                },
                accessLevel = level, connectedAt = FilesService.iso(s.createdAt), lastActiveAt = FilesService.iso(s.lastSeenAt),
                isHost = runCatching { InetAddress.getByName(s.ip).isLoopbackAddress }.getOrDefault(false) && NetworkRules.parseLiteral(s.ip) != null,
                isCurrent = s.id == c.session.id, transferredBytes = 0, user = s.username,
            )
        }
    }
    authed(auth, "/devices", HttpMethod.Get) { c ->
        respondJson(HttpStatusCode.OK, ApiJson.encodeToString(ListSerializer(DeviceJson.serializer()), devices(c)))
    }
    authed(auth, "/devices/{id}", HttpMethod.Get) { c ->
        val d = devices(c).firstOrNull { it.id == parameters["id"] } ?: return@authed respondError(HttpStatusCode.NotFound, "Device not found.", "not_found")
        respondModel(HttpStatusCode.OK, DeviceJson.serializer(), d)
    }
    authed(auth, "/devices/{id}", HttpMethod.Patch) { _ ->
        respondError(HttpStatusCode.NotImplemented, "Access levels are set per user in the Lanova app.", "not_implemented")
    }
    authed(auth, "/devices/{id}/{action}", HttpMethod.Post) { c ->
        val sid = parameters["id"]?.removePrefix("s")?.toLongOrNull() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid device id.", "invalid_id")
        val s = h.history.recentSessions(0).firstOrNull { it.id == sid } ?: return@authed respondError(HttpStatusCode.NotFound, "Device not found.", "not_found")
        val action = parameters["action"]
        val own = s.userId == c.user.id
        if (!(action == "disconnect" && own) && !need(c, Perm.DEVICES_MANAGE)) return@authed
        if (action != "disconnect" && s.ip == c.ip) return@authed respondError(HttpStatusCode.BadRequest, "You cannot block the device you are using.", "self_block")
        val now = System.currentTimeMillis()
        when (action) {
            "disconnect" -> h.history.revokeSession(sid, now)
            "block" -> { h.history.block(com.lanova.host.data.BlockedIpEntity(s.ip, now)); h.history.revokeIp(s.ip, now) }
            "unblock" -> h.history.unblock(s.ip)
            else -> return@authed respondError(HttpStatusCode.NotFound, "Unknown action.", "not_found")
        }
        h.log.record(Act.DEVICE, c.actor(), "Device $action", details = mapOf("action" to action, "ip" to s.ip))
        respond(HttpStatusCode.NoContent)
    }

    // ── shares: LAN share links are not available yet (same as the desktop host) ──
    authed(auth, "/shares", HttpMethod.Get) { _ -> respondJson(HttpStatusCode.OK, "[]") }
    authed(auth, "/shares", HttpMethod.Post) { _ -> respondError(HttpStatusCode.NotImplemented, "Sharing links are not available yet.", "not_implemented") }
    authed(auth, "/shares/{id}", HttpMethod.Patch) { _ -> respondError(HttpStatusCode.NotImplemented, "Sharing links are not available yet.", "not_implemented") }
    delete("/shares/{id}") {
        call.authenticate(auth) ?: return@delete
        call.respondError(HttpStatusCode.NotImplemented, "Sharing links are not available yet.", "not_implemented")
    }


    // ── host shutdown: Android cannot power off without root (docs/API.md "Shutting down the host") ──
    authed(auth, "/host/shutdown", HttpMethod.Get) { _ -> respondJson(HttpStatusCode.OK, "null") }
    authed(auth, "/host/shutdown", HttpMethod.Post) { _ ->
        respondError(HttpStatusCode.Forbidden, "This device cannot be shut down from the browser.", "forbidden")
    }
    delete("/host/shutdown") {
        call.authenticate(auth) ?: return@delete
        call.respondError(HttpStatusCode.NotFound, "No shutdown is pending.", "not_found")
    }

}
