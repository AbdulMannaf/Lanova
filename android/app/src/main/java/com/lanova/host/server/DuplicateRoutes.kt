package com.lanova.host.server

import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Perm
import com.lanova.host.files.DuplicateScanJson
import com.lanova.host.files.DuplicateScans
import com.lanova.host.files.FileItemJson
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject

/** The contract sends `null` for absent scan fields, unlike FileItem's optional ones. */
private val ScanJson = Json { encodeDefaults = true; explicitNulls = true }

private suspend fun ApplicationCall.respondScan(status: HttpStatusCode, s: DuplicateScanJson) =
    respondJson(status, ScanJson.encodeToString(DuplicateScanJson.serializer(), s))

/** Duplicate scans (docs/API.md). They only read; reviewed files are deleted through POST /files/delete. */
fun Route.duplicateRoutes(auth: AuthService, h: HostServices) {
    val dups = h.duplicates
    val svc = h.files

    authed(auth, "/duplicates/scans", HttpMethod.Post) { c ->
        if (!need(c, Perm.READ)) return@authed
        val b = runCatching { ApiJson.parseToJsonElement(receiveText()).jsonObject }.getOrNull()
        val mode = (b?.get("mode") as? JsonPrimitive)?.contentOrNull
        if (mode != DuplicateScans.EXACT && mode != DuplicateScans.VISUAL && mode != DuplicateScans.EMPTY && mode != DuplicateScans.LARGE) {
            return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        }
        // { empty: ["files" | "folders"] }, only for mode "empty" (default both).
        val empty: List<String>? = when (val e = b["empty"]) {
            null, JsonNull -> null
            is JsonArray -> e.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: "" }
            else -> listOf("")
        }
        if (empty != null && (empty.isEmpty() ||
                empty.any { it != DuplicateScans.EMPTY_FILES && it != DuplicateScans.EMPTY_FOLDERS })
        ) {
            return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        }
        // { minSize: bytes }, required for mode "large" (an integer from 1 MiB to 1 TiB), ignored for other modes.
        val minSize: Long? = if (mode != DuplicateScans.LARGE) null else
            (b["minSize"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toLongOrNull()
                ?.takeIf { it in DuplicateScans.MIN_LARGE..DuplicateScans.MAX_LARGE }
                ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        // { folderIds: [...] } (1-20), or the older { folderId }.
        val ids: List<String> = when (val many = b["folderIds"]) {
            null, JsonNull -> listOf((b["folderId"] as? JsonPrimitive)?.contentOrNull ?: ItemIds.ROOT)
            is JsonArray -> many.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: "" }
            else -> emptyList()
        }
        if (ids.isEmpty() || ids.size > DuplicateScans.MAX_FOLDERS || ids.any { it.isEmpty() }) {
            return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        }
        files {
            val scan = withContext(Dispatchers.IO) {
                val names = ArrayList<String>()
                val roots = ArrayList<Location>()
                for (id in ids) {
                    val dir = svc.resolveFolder(c.user, id)
                    if (dir == null) {
                        names += ""
                        roots += svc.roots(c.user)
                    } else {
                        names += svc.item(c.user, dir, emptySet()).name
                        roots += dir.loc
                    }
                }
                dups.start(c.user.id, ids, names, mode, roots, empty, minSize)
            }
            respondScan(HttpStatusCode.Accepted, scan)
        }
    }

    authed(auth, "/duplicates/scans", HttpMethod.Get) { c ->
        if (!need(c, Perm.READ)) return@authed
        respondJson(HttpStatusCode.OK, ScanJson.encodeToString(ListSerializer(DuplicateScanJson.serializer()), dups.list(c.user.id)))
    }

    authed(auth, "/duplicates/scans/{id}", HttpMethod.Get) { c ->
        if (!need(c, Perm.READ)) return@authed
        files {
            val starred = svc.starSet(c.user)
            val body = withContext(Dispatchers.IO) {
                val (scan, groups) = dups.get(c.user, parameters["id"].orEmpty())
                val out = groups.map { g ->
                    val items = g.items.map { d ->
                        val item = ApiJson.encodeToJsonElement(FileItemJson.serializer(), svc.item(c.user, d.resolved, starred)).jsonObject
                        val extra = mapOf(
                            "similarity" to JsonPrimitive(d.similarity), "width" to JsonPrimitive(d.width),
                            "height" to JsonPrimitive(d.height), "exactSet" to JsonPrimitive(d.exactSet),
                        )
                        JsonObject(item + extra)
                    }
                    JsonObject(mapOf("id" to JsonPrimitive(g.id), "kind" to JsonPrimitive(g.kind), "items" to JsonArray(items)))
                }
                JsonObject(mapOf("scan" to ScanJson.encodeToJsonElement(DuplicateScanJson.serializer(), scan), "groups" to JsonArray(out))).toString()
            }
            respondJson(HttpStatusCode.OK, body)
        }
    }

    authed(auth, "/duplicates/scans/{id}/{action}", HttpMethod.Post) { c ->
        if (!need(c, Perm.READ)) return@authed
        files { respondScan(HttpStatusCode.OK, dups.control(c.user.id, parameters["id"].orEmpty(), parameters["action"].orEmpty())) }
    }

    delete("/duplicates/scans/{id}") {
        val c = call.authenticate(auth) ?: return@delete
        if (!call.need(c, Perm.READ)) return@delete
        call.files {
            dups.delete(c.user.id, call.parameters["id"].orEmpty())
            call.respond(HttpStatusCode.NoContent)
        }
    }
}
