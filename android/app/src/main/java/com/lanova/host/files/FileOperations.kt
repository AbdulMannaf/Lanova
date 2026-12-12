package com.lanova.host.files

import com.lanova.host.auth.User
import com.lanova.host.data.TrashEntity
import com.lanova.host.server.scopePaths
import com.lanova.host.storage.Location
import com.lanova.host.storage.PathRules
import com.lanova.host.storage.Scopes

/**
 * Delete, trash, empty-trash and move/copy with activity logging, shared by the synchronous routes
 * (`POST /files/delete`, `/files/move`, `/files/copy`, `DELETE /trash`) and the background tasks.
 * Everything that can be refused is checked by the `plan*` functions before anything changes.
 */
class FileOperations(private val files: FilesService, private val trash: TrashService, private val log: ActivityLog) {

    class DeletePlan(val trashed: List<TrashEntity>, val live: List<Resolved>, val permanent: Boolean) {
        val count get() = trashed.size + live.size
    }

    /** `/files/delete` semantics: trash ids are deleted from the trash; live items go to the trash or are deleted. */
    suspend fun planDelete(user: User, ids: List<String>, permanent: Boolean): DeletePlan {
        val owner = if (user.isRoot) null else user.id
        val trashed = ids.filter { it.startsWith("t") }.map { trash.get(it, owner) }
        val live = files.resolveForDelete(user, ids.filter { !it.startsWith("t") })
        if (!permanent) {
            live.firstOrNull { !it.provider.info.supportsTrash }?.let {
                throw FileOpException(400, "trash_unavailable", "This storage does not support the trash. Delete permanently instead.")
            }
        }
        return DeletePlan(trashed, live, permanent)
    }

    suspend fun runDelete(plan: DeletePlan, user: User, actor: Actor, ctl: OpControl = OpControl.NONE) {
        for (e in plan.trashed) {
            ctl.check()
            trash.deleteForever(e)
            log.record(Act.DELETE, actor, item = Location(e.volumeId, e.originalRel), isDir = e.isDir)
            ctl.item()
        }
        for (r in plan.live) {
            ctl.check()
            if (plan.permanent) {
                files.deletePermanently(r)
                log.record(Act.DELETE, actor, item = r.loc, isDir = r.entry.isDirectory)
            } else {
                val tid = trash.moveToTrash(user.id, r)
                files.forgetStars(r.loc)
                log.record(Act.TRASH, actor, item = r.loc, isDir = r.entry.isDirectory, details = mapOf("trashId" to tid))
            }
            ctl.item()
        }
    }

    /** The trash entries `DELETE /trash` removes for [user]: their own (root: all) whose original location is in scope. */
    suspend fun trashToEmpty(user: User): List<TrashEntity> =
        trash.list(if (user.isRoot) null else user.id).filter {
            val l = Location(it.volumeId, it.originalRel)
            !PathRules.isForbidden(l.rel) && Scopes.allows(user.allAccess, user.scopePaths, l)
        }

    suspend fun emptyTrash(entries: List<TrashEntity>, actor: Actor, ctl: OpControl = OpControl.NONE): Int {
        var n = 0
        for (e in entries) {
            ctl.check()
            trash.deleteForever(e)
            log.record(Act.DELETE, actor, item = Location(e.volumeId, e.originalRel), isDir = e.isDir)
            ctl.item()
            n++
        }
        return n
    }

    /**
     * A new item made by a task, recorded like the desktop host does: the extracted folder as a new folder
     * (`extractedFrom`), the archive as an upload (`compressed` = number of sources).
     */
    suspend fun logCreated(actor: Actor, loc: Location, isDir: Boolean, details: Map<String, Any?>) =
        log.record(if (isDir) Act.CREATE else Act.UPLOAD, actor, item = loc, isDir = isDir, details = details)

    /** Move or copy with the route's rules; replaced items go to the trash; every finished item is logged. */
    suspend fun transfer(
        user: User, actor: Actor, ids: List<String>, destId: String?, mode: String, resolution: String?, names: Map<String, String> = emptyMap(),
        ctl: OpControl = OpControl.NONE, choices: Map<String, ItemChoice> = emptyMap(),
    ): List<Transferred> {
        val destName = destId?.let { d ->
            runCatching { files.resolve(user, d).let { r -> r.entry.name.ifEmpty { r.provider.info.name } } }.getOrNull()
        } ?: ""
        return files.transfer(
            user, ids, destId, mode, resolution,
            onReplace = { ex ->
                trash.moveToTrash(user.id, ex)
                files.forgetStars(ex.loc)
            },
            ctl = ctl,
            names = names,
            choices = choices,
            onDone = { t ->
                log.record(
                    if (mode == "copy") Act.COPY else Act.MOVE, actor, item = t.to, isDir = t.item.type == "folder",
                    details = mapOf("to" to destName, "fromPath" to t.from.volumeId + ":" + t.from.rel),
                )
            },
        )
    }
}
