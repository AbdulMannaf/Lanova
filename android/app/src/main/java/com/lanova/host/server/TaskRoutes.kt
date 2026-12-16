package com.lanova.host.server

import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Perm
import com.lanova.host.files.TaskJson
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject

/** `error`, `errorCode` and `finishedAt` are sent as `null` when absent. */
private val TaskJsonFormat = Json { encodeDefaults = true; explicitNulls = true }

private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
private fun JsonObject.ids(k: String): List<String>? =
    (this[k] as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null }

/** `names`: item id → new name (string values only); other values are ignored. */
internal fun JsonObject.names(): Map<String, String> =
    (this["names"] as? JsonObject)?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.let { k to it.content } }?.toMap().orEmpty()

/** `items`: item id → per-item choice (docs/API.md "Per-item choices"); malformed entries are left out. */
internal fun JsonObject.choices(): Map<String, com.lanova.host.files.ItemChoice> =
    (this["items"] as? JsonObject)?.mapNotNull { (id, v) ->
        val o = v as? JsonObject ?: return@mapNotNull null
        val action = o.str("action") ?: return@mapNotNull null
        val files = (o["files"] as? JsonObject)?.mapNotNull { (rel, f) ->
            val fo = f as? JsonObject ?: return@mapNotNull null
            rel to com.lanova.host.files.FileChoice(fo.str("action") ?: return@mapNotNull null, fo.str("name"))
        }?.toMap().orEmpty()
        id to com.lanova.host.files.ItemChoice(action, o.str("name"), files)
    }?.toMap().orEmpty()

/** Whether any per-item choice replaces something (moved to Trash, so it needs `files.trash`). */
internal fun Map<String, com.lanova.host.files.ItemChoice>.replaces() =
    values.any { c -> c.action == "replace" || c.files.values.any { it.action == "replace" } }

/** Background tasks (docs/API.md "Background tasks"). Permissions as for the matching synchronous routes. */
fun Route.taskRoutes(auth: AuthService, h: HostServices) {
    val tasks = h.tasks
    suspend fun io.ktor.server.application.ApplicationCall.respondTask(status: HttpStatusCode, t: TaskJson) =
        respondJson(status, TaskJsonFormat.encodeToString(TaskJson.serializer(), t))

    authed(auth, "/tasks", HttpMethod.Post) { c ->
        val b = runCatching { ApiJson.parseToJsonElement(receiveText()).jsonObject }.getOrNull()
        val type = b?.str("type")
        if (b == null || type !in com.lanova.host.files.Tasks.TYPES) return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        val perms = when (type) {
            "move", "copy" -> listOfNotNull(if (type == "copy") Perm.COPY else Perm.MOVE, Perm.TRASH.takeIf { b.str("resolution") == "replace" || b.choices().replaces() })
            "trash" -> listOf(Perm.TRASH)
            "delete", "emptyTrash" -> listOf(Perm.DELETE_PERMANENT)
            "extract" -> listOf(Perm.EXTRACT)
            else -> listOf(Perm.ARCHIVE)
        }
        for (p in perms) if (!need(c, p)) return@authed
        files {
            val actor = c.actor()
            val task = withContext(Dispatchers.IO) {
                when (type) {
                    "move", "copy" -> {
                        val ids = b.ids("itemIds")?.takeIf { it.isNotEmpty() } ?: return@withContext null
                        val res = b.str("resolution")?.takeIf { it.isNotEmpty() }
                        if (res != null && res != "replace" && res != "keepBoth" && res != "rename") return@withContext null
                        tasks.startTransfer(c.user, actor, type, ids, b.str("destinationFolderId"), res, b.names(), b.choices())
                    }
                    "trash", "delete" -> {
                        val ids = b.ids("ids")?.takeIf { it.isNotEmpty() } ?: return@withContext null
                        tasks.startDelete(c.user, actor, ids, permanent = type == "delete")
                    }
                    "emptyTrash" -> tasks.startEmptyTrash(c.user, actor)
                    "extract" -> {
                        val id = b.str("itemId")?.takeIf { it.isNotEmpty() } ?: return@withContext null
                        tasks.startExtract(c.user, actor, id, b.str("destinationFolderId"), b.str("name"))
                    }
                    else -> {
                        val ids = b.ids("itemIds")?.takeIf { it.isNotEmpty() } ?: return@withContext null
                        val name = b.str("name") ?: return@withContext null
                        val format = com.lanova.host.files.CompressFormat.of(b.str("format")) ?: return@withContext null
                        val level = com.lanova.host.files.CompressLevel.of(b.str("level")) ?: return@withContext null
                        tasks.startCompress(c.user, actor, ids, b.str("destinationFolderId"), name, format, level)
                    }
                }
            }
            if (task == null) respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid") else respondTask(HttpStatusCode.Accepted, task)
        }
    }

    authed(auth, "/tasks", HttpMethod.Get) { c ->
        respondJson(HttpStatusCode.OK, TaskJsonFormat.encodeToString(ListSerializer(TaskJson.serializer()), tasks.list(c.user.id)))
    }

    authed(auth, "/tasks/{id}", HttpMethod.Get) { c ->
        files { respondTask(HttpStatusCode.OK, tasks.get(c.user.id, parameters["id"].orEmpty())) }
    }

    authed(auth, "/tasks/{id}/cancel", HttpMethod.Post) { c ->
        files { respondTask(HttpStatusCode.OK, tasks.cancel(c.user.id, parameters["id"].orEmpty())) }
    }

    delete("/tasks/{id}") {
        val c = call.authenticate(auth) ?: return@delete
        call.files {
            tasks.delete(c.user.id, call.parameters["id"].orEmpty())
            call.respond(HttpStatusCode.NoContent)
        }
    }
}
