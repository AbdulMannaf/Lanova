package com.lanova.host.files

import com.lanova.host.auth.Perm
import com.lanova.host.auth.User
import com.lanova.host.data.ActivityEntity
import com.lanova.host.data.HistoryDao
import com.lanova.host.server.scopePaths
import com.lanova.host.storage.Location
import com.lanova.host.storage.PathRules
import com.lanova.host.storage.Scopes
import com.lanova.host.storage.StorageSource
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

@Serializable data class UndoState(val available: Boolean, val reason: String? = null)

/**
 * Undo of the caller's own file actions, with the desktop host's rules (desktop/internal/api/undo.go):
 * rename/move back, copy/upload/new empty folder to the trash, trash restored. Everything is re-checked
 * at undo time; anything changed since is refused rather than guessed.
 */
class Undo(
    private val storage: StorageSource,
    private val files: FilesService,
    private val trash: TrashService,
    private val history: HistoryDao,
    private val log: ActivityLog,
) {
    private fun no(reason: String) = UndoState(false, reason)

    private fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.contentOrNull
    private fun loc(key: String?) = key?.takeIf { ':' in it }?.let { Location(it.substringBefore(':'), it.substringAfter(':')) }

    private fun exists(l: Location) = runCatching { storage.provider(l.volumeId)?.stat(l.rel) != null }.getOrDefault(false)
    private fun inScope(u: User, l: Location?) = l != null && !PathRules.isForbidden(l.rel) && Scopes.allows(u.allAccess, u.scopePaths, l)

    suspend fun check(u: User, e: ActivityEntity): UndoState {
        if (e.userId != u.id) return no("not_owner")
        val d = JsonObject(ActivityLog.details(e))
        if ((d["undone"] as? JsonPrimitive)?.booleanOrNull == true) return no("already_undone")
        if (d.containsKey("undoOf")) return no("irreversible")
        val path = ActivityLog.location(e) ?: return no("irreversible")
        when (e.type) {
            Act.RENAME, Act.MOVE -> {
                val from = loc(d.str("fromPath")) ?: return no("irreversible")
                val perm = if (e.type == Act.MOVE) Perm.MOVE else Perm.RENAME
                if (!u.can(perm) || !inScope(u, path) || !inScope(u, from)) return no("forbidden")
                if (!exists(path)) return no("missing")
                if (exists(from) || (from.parent != null && !exists(from.parent!!))) return no("changed")
                val r = runCatching { files.resolve(u, com.lanova.host.storage.ItemIds.encode(path)) }.getOrNull() ?: return no("missing")
                val dest = storage.provider(from.volumeId) ?: return no("missing")
                if (!files.canModify(u, r) || !files.canWriteInto(dest)) return no("forbidden")
                if (e.type == Act.MOVE && from.volumeId != path.volumeId && !u.can(Perm.COPY)) return no("forbidden")
                return UndoState(true)
            }
            Act.COPY, Act.UPLOAD, Act.CREATE -> {
                if (!u.can(Perm.TRASH) || !inScope(u, path)) return no("forbidden")
                if (!exists(path)) return no("missing")
                val r = runCatching { files.resolve(u, com.lanova.host.storage.ItemIds.encode(path)) }.getOrNull() ?: return no("missing")
                if (!files.canModify(u, r)) return no("forbidden")
                if (!trash.supported(path.volumeId)) return no("irreversible") // would need a permanent delete
                if (e.type == Act.CREATE && runCatching { r.provider.list(path.rel).isNotEmpty() }.getOrDefault(true)) return no("changed")
                return UndoState(true)
            }
            Act.TRASH -> {
                val tid = d.str("trashId") ?: return no("irreversible")
                if (!u.can(Perm.RESTORE) || !inScope(u, path)) return no("forbidden")
                if (runCatching { trash.get(tid, u.id) }.isFailure) return no("missing")
                return UndoState(true)
            }
        }
        return no("irreversible") // download, permanent delete, restore
    }

    /** Performs the undo; throws [FileOpException] 409 `undo_unavailable` / `undo_conflict`. */
    suspend fun undo(u: User, e: ActivityEntity, actor: Actor) {
        val st = check(u, e)
        if (!st.available) throw FileOpException(409, "undo_unavailable", "This action cannot be undone.", extra = mapOf("reason" to (st.reason ?: "irreversible")))
        val d = JsonObject(ActivityLog.details(e))
        val path = ActivityLog.location(e)!!
        val newPath: Location
        try {
            newPath = when (e.type) {
                Act.RENAME -> {
                    val from = loc(d.str("fromPath"))!!
                    if (from.parent != path.parent) throw FileOpException(409, "undo_conflict", "The item changed since this action.")
                    files.rename(u, com.lanova.host.storage.ItemIds.encode(path), from.name)
                    from
                }
                Act.MOVE -> {
                    val from = loc(d.str("fromPath"))!!
                    val sp = files.provider(path)
                    val dp = files.provider(from)
                    val native = sp === dp && FilesService.io { sp.moveWithin(path.rel, from.parent!!.rel, from.name) }
                    if (!native) {
                        files.copyTree(sp, path, dp, from.parent!!, from.name)
                        FilesService.io { sp.delete(path.rel) }
                    }
                    files.moveStars(path, from)
                    from
                }
                Act.COPY, Act.UPLOAD, Act.CREATE -> {
                    trash.moveToTrash(u.id, files.resolve(u, com.lanova.host.storage.ItemIds.encode(path)))
                    files.forgetStars(path)
                    path
                }
                Act.TRASH -> trash.restore(trash.get(d.str("trashId")!!, u.id), files)
                else -> throw FileOpException(409, "undo_unavailable", "This action cannot be undone.")
            }
        } catch (x: FileOpException) {
            if (x.status == 404 || x.code == "exists") throw FileOpException(409, "undo_conflict", "The item changed since this action.")
            throw x
        }
        history.setDetails(e.id, JsonObject(d + ("undone" to JsonPrimitive(true))).toString())
        val inverse = when (e.type) {
            Act.RENAME -> Act.RENAME
            Act.MOVE -> Act.MOVE
            Act.TRASH -> Act.RESTORE
            else -> Act.TRASH
        }
        log.record(inverse, actor, item = newPath, isDir = e.itemIsDir, details = mapOf("undoOf" to e.id))
    }
}
