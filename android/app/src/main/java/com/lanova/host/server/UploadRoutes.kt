package com.lanova.host.server

import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Perm
import com.lanova.host.files.Act
import com.lanova.host.files.UploadBatchJson
import com.lanova.host.files.UploadSessionJson
import com.lanova.host.storage.ItemIds
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.receiveChannel
import io.ktor.server.request.receiveText
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.delete
import io.ktor.utils.io.jvm.javaio.toInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull

/** Chunked uploads (docs/API.md "Chunked uploads"); every route needs `files.upload`. */
fun Route.uploadRoutes(auth: AuthService, h: HostServices, maxUploadBytes: () -> Long? = { null }) {
    val uploads = h.uploads
    suspend fun ApplicationCall.respondSession(s: UploadSessionJson) =
        respondJson(HttpStatusCode.OK, ApiJson.encodeToString(UploadSessionJson.serializer(), s))

    authed(auth, "/uploads", HttpMethod.Post) { c ->
        if (!need(c, Perm.UPLOAD)) return@authed
        val b = runCatching { ApiJson.parseToJsonElement(receiveText()).jsonObject }.getOrNull()
        val replace = mutableSetOf<Int>()
        val entries = (b?.get("files") as? JsonArray)?.mapIndexed { i, el ->
            val o = el as? JsonObject ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
            val name = (o["name"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val size = (o["size"] as? JsonPrimitive)?.longOrNull
            if (name == null || size == null) return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
            if ((o["replace"] as? JsonPrimitive)?.booleanOrNull == true) replace += i
            name to size
        } ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        val parentId = (b["parentId"] as? JsonPrimitive)?.contentOrNull
        // Replacing moves the existing file to Trash.
        if (replace.isNotEmpty() && !need(c, Perm.TRASH)) return@authed
        files {
            val batch = withContext(Dispatchers.IO) { uploads.create(c.user, parentId, entries, maxUploadBytes(), replace) }
            respondJson(HttpStatusCode.Created, ApiJson.encodeToString(UploadBatchJson.serializer(), batch))
        }
    }

    authed(auth, "/uploads/{id}", HttpMethod.Get) { c ->
        files { respondSession(uploads.get(c.user, parameters["id"].orEmpty())) }
    }

    // The raw body is streamed to the staging file; nothing is held in memory.
    authed(auth, "/uploads/{id}", HttpMethod.Put) { c ->
        // A rejected chunk is still read (and discarded), otherwise browsers can wait for the rest of
        // the request to be accepted and never see the error.
        val input = receiveChannel().toInputStream()
        suspend fun drain() = withContext(Dispatchers.IO) { runCatching { input.skip(Long.MAX_VALUE); while (input.read() >= 0) Unit } }
        if (!need(c, Perm.UPLOAD)) return@authed drain().let {}
        val offset = request.queryParameters["offset"]?.toLongOrNull()
            ?: return@authed drain().let { respondError(HttpStatusCode.BadRequest, "Missing offset.", "invalid") }
        files {
            val s = try {
                withContext(Dispatchers.IO) { uploads.write(c.user, parameters["id"].orEmpty(), offset, input) }
            } catch (e: com.lanova.host.files.FileOpException) {
                drain()
                throw e
            }
            respondSession(s)
        }
    }

    authed(auth, "/uploads/{id}/complete", HttpMethod.Post) { c ->
        if (!need(c, Perm.UPLOAD)) return@authed
        val actor = c.actor()
        files {
            val s = uploads.complete(c.user, parameters["id"].orEmpty(), maxUploadBytes(), onReplace = { ex ->
                h.trash.moveToTrash(c.user.id, ex)
                h.files.forgetStars(ex.loc)
            }) { item ->
                h.log.record(Act.UPLOAD, actor, item = ItemIds.decode(item.id))
            }
            respondSession(s)
        }
    }

    delete("/uploads/{id}") {
        val c = call.authenticate(auth) ?: return@delete
        call.files {
            uploads.cancel(c.user, call.parameters["id"].orEmpty())
            call.respond(HttpStatusCode.NoContent)
        }
    }
}
