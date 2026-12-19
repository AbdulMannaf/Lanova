package com.lanova.host.server

import android.graphics.Bitmap
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Perm
import com.lanova.host.files.Act
import com.lanova.host.files.FileItemJson
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.files.FileKinds
import com.lanova.host.files.FileOpException
import com.lanova.host.files.FileSniffer
import com.lanova.host.files.TypeInfo
import com.lanova.host.files.FilesService
import com.lanova.host.files.MoveConflict
import com.lanova.host.files.MoveValidation
import com.lanova.host.files.Resolved
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.content.PartData
import io.ktor.http.content.forEachPart
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.header
import io.ktor.server.request.receiveChannel
import io.ktor.server.request.receiveMultipart
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.response.respondBytes
import io.ktor.server.routing.Route
import io.ktor.utils.io.ByteWriteChannel
import io.ktor.utils.io.jvm.javaio.toInputStream
import io.ktor.utils.io.jvm.javaio.toOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.net.URLEncoder

/** Streams a body of known (or unknown) length without buffering it in memory. */
private class StreamContent(
    override val contentType: ContentType,
    override val contentLength: Long?,
    override val status: HttpStatusCode,
    private val writer: (OutputStream) -> Unit,
) : OutgoingContent.WriteChannelContent() {
    override suspend fun writeTo(channel: ByteWriteChannel) {
        withContext(Dispatchers.IO) { channel.toOutputStream().use(writer) }
    }
}

/** RFC 6266 / 5987 Content-Disposition with an ASCII fallback and the exact UTF-8 name. */
internal fun contentDisposition(type: String, name: String): String {
    val ascii = name.map { if (it.code in 0x20..0x7e && it != '"' && it != '\\') it else '_' }.joinToString("")
    val encoded = URLEncoder.encode(name, "UTF-8").replace("+", "%20")
    return "$type; filename=\"$ascii\"; filename*=UTF-8''$encoded"
}

/** Parses a single `bytes=a-b` range; null = serve everything; (-1,-1) = unsatisfiable. */
internal fun parseRange(header: String?, size: Long): Pair<Long, Long>? {
    if (header == null || !header.startsWith("bytes=") || ',' in header) return null
    val spec = header.removePrefix("bytes=").trim()
    val start = spec.substringBefore('-').trim()
    val end = spec.substringAfter('-', "").trim()
    return try {
        when {
            start.isEmpty() && end.isNotEmpty() -> { // suffix: last N bytes
                val n = end.toLong()
                if (n <= 0 || size == 0L) -1L to -1L else (size - n).coerceAtLeast(0) to size - 1
            }
            start.isNotEmpty() -> {
                val s = start.toLong()
                val e = if (end.isEmpty()) size - 1 else minOf(end.toLong(), size - 1)
                if (s >= size || s > e) -1L to -1L else s to e
            }
            else -> null
        }
    } catch (_: NumberFormatException) {
        null
    }
}

/** Largest image sent as its own thumbnail when it cannot be decoded and scaled. */
private const val THUMB_FALLBACK_MAX = 256L * 1024

private fun JsonObject.ids(key: String): List<String> = (this[key] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()
private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull
private fun JsonObject.bool(key: String): Boolean = (this[key] as? JsonPrimitive)?.booleanOrNull ?: false

private suspend fun ApplicationCall.body(): JsonObject? = runCatching { ApiJson.parseToJsonElement(receiveText()).jsonObject }.getOrNull()

private suspend fun ApplicationCall.respondItems(items: List<FileItemJson>, status: HttpStatusCode = HttpStatusCode.OK) =
    respondJson(status, ApiJson.encodeToString(ListSerializer(FileItemJson.serializer()), items))

private suspend fun ApplicationCall.respondItem(item: FileItemJson, status: HttpStatusCode = HttpStatusCode.OK) =
    respondJson(status, ApiJson.encodeToString(FileItemJson.serializer(), item))

/** Runs [block], turning [FileOpException] into the desktop host's error bodies. */
internal suspend fun ApplicationCall.files(block: suspend () -> Unit) {
    try {
        block()
    } catch (e: FileOpException) {
        if (e.conflicts != null) {
            val body = JsonObject(
                mapOf(
                    "message" to JsonPrimitive(e.message), "code" to JsonPrimitive(e.code),
                    "conflicts" to ApiJson.encodeToJsonElement(ListSerializer(MoveConflict.serializer()), e.conflicts),
                ),
            )
            respondJson(HttpStatusCode.Conflict, body.toString())
        } else if (e.extra.isNotEmpty() || e.numbers.isNotEmpty()) {
            val body = JsonObject(
                mapOf("message" to JsonPrimitive(e.message), "code" to JsonPrimitive(e.code)) +
                    e.extra.mapValues { JsonPrimitive(it.value) } + e.numbers.mapValues { JsonPrimitive(it.value) },
            )
            respondJson(HttpStatusCode.fromValue(e.status), body.toString())
        } else {
            respondError(HttpStatusCode.fromValue(e.status), e.message ?: "Error", e.code)
        }
    }
}

/** Serves a file with MIME type, Range (206/416) and safe headers; never loads it into memory. */
private suspend fun ApplicationCall.serveFile(r: Resolved, attachment: Boolean) {
    if (r.entry.isDirectory) return respondError(HttpStatusCode.BadRequest, "This item is a folder.", "invalid")
    val size = r.entry.size
    val mime = FileKinds.mime(r.entry.name, r.entry.mimeType)
    response.header(HttpHeaders.AcceptRanges, "bytes")
    response.header(HttpHeaders.CacheControl, "private, no-cache")
    response.header(HttpHeaders.ContentDisposition, contentDisposition(if (attachment) "attachment" else "inline", r.entry.name))
    // Never let a file from disk run script in Lanova's origin.
    response.header(
        "Content-Security-Policy",
        if (FileKinds.isActiveContent(mime)) "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'" else CSP,
    )
    val range = parseRange(request.header(HttpHeaders.Range), size)
    if (range != null && range.first < 0) {
        response.header(HttpHeaders.ContentRange, "bytes */$size")
        return respond(HttpStatusCode.RequestedRangeNotSatisfiable)
    }
    val (start, end) = range ?: (0L to size - 1)
    val length = if (size == 0L) 0 else end - start + 1
    if (range != null) response.header(HttpHeaders.ContentRange, "bytes $start-$end/$size")
    val type = runCatching { ContentType.parse(mime) }.getOrDefault(ContentType.Application.OctetStream)
    respond(
        StreamContent(type, length, if (range != null) HttpStatusCode.PartialContent else HttpStatusCode.OK) { out ->
            r.provider.openRead(r.loc.rel).use { input ->
                var skip = start
                while (skip > 0) {
                    val n = input.skip(skip)
                    if (n <= 0) { if (input.read() < 0) return@use; skip-- } else skip -= n
                }
                val buf = ByteArray(256 * 1024)
                var left = length
                while (left > 0) {
                    val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                    if (n < 0) break
                    out.write(buf, 0, n)
                    left -= n
                }
            }
        },
    )
}

/** Largest body of the legacy multipart upload; larger files go through chunked uploads. */
const val MULTIPART_LIMIT = 64L * 1024 * 1024

/** Most entries one archive listing returns. */
const val ARCHIVE_LIST_LIMIT = 5000

/** `/api/folders/…` and `/api/files/…` (docs/API.md "Files and folders"). */
fun Route.filesRoutes(auth: AuthService, h: HostServices, maxUploadBytes: () -> Long? = { null }) {
    val svc = h.files
    /** A live item, or a trashed file (trash ids: "t<row>") for preview. */
    suspend fun readable(user: com.lanova.host.auth.User, id: String): Resolved =
        if (id.startsWith("t")) h.trash.resolveForRead(id, user) else svc.resolve(user, id)
    authed(auth, "/folders/{id}/children", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files { respondItems(svc.children(c.user, parameters["id"], request.queryParameters["hidden"] == "true")) }
    }
    authed(auth, "/folders/{id}/path", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files { respondItems(svc.ancestors(c.user, parameters["id"])) }
    }
    authed(auth, "/folders/{id}/summary", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files {
            val r = svc.resolveFolder(c.user, parameters["id"])
                ?: throw FileOpException(400, "invalid", "Open a volume or folder first.")
            val summary = withContext(Dispatchers.IO) { com.lanova.host.files.FolderSummary.walk(r.provider, r.loc.rel, r.entry.ref) }
            respondModel(HttpStatusCode.OK, com.lanova.host.files.FolderSummaryJson.serializer(), summary)
        }
    }
    authed(auth, "/folders/{id}/sizes", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files {
            val r = svc.resolveFolder(c.user, parameters["id"])
                ?: throw FileOpException(400, "invalid", "Open a volume or folder first.")
            val key = parameters["id"].orEmpty()
            val iso = { ms: Long -> java.time.Instant.ofEpochMilli(ms).toString() }
            // ?cached=true: a saved measurement (cached: true, measuredAt) when there is one.
            if (request.queryParameters["cached"] == "true") {
                com.lanova.host.files.FolderSizeCache.get(key)?.let { (saved, at) ->
                    return@files respondModel(HttpStatusCode.OK, com.lanova.host.files.FolderSizesJson.serializer(), saved.copy(measuredAt = iso(at), cached = true))
                }
            }
            val at = System.currentTimeMillis()
            val sizes = withContext(Dispatchers.IO) { com.lanova.host.files.FolderSizes.walk(r.provider, r.loc, r.entry.ref) }.copy(measuredAt = iso(at))
            if (!sizes.partial) com.lanova.host.files.FolderSizeCache.put(key, sizes, at)
            respondModel(HttpStatusCode.OK, com.lanova.host.files.FolderSizesJson.serializer(), sizes)
        }
    }
    authed(auth, "/folders/tree", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files { respondItems(svc.tree(c.user)) }
    }
    authed(auth, "/folders", HttpMethod.Post) { c ->
        if (!need(c, Perm.CREATE)) return@authed
        val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        files {
            val item = svc.createFolder(c.user, b.str("parentId"), b.str("name") ?: "")
            h.log.record(Act.CREATE, c.actor(), item = ItemIds.decode(item.id), isDir = true)
            respondItem(item, HttpStatusCode.Created)
        }
    }

    authed(auth, "/files/starred", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files { respondItems(svc.starred(c.user)) }
    }
    authed(auth, "/files/shared", HttpMethod.Get) { _ -> respondItems(emptyList()) }

    authed(auth, "/files/download", HttpMethod.Get) { c ->
        if (!need(c, Perm.DOWNLOAD)) return@authed
        files {
            val items = request.queryParameters["ids"].orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }.map { svc.resolve(c.user, it) }
            if (items.isEmpty()) return@files respondError(HttpStatusCode.BadRequest, "Nothing to download.", "invalid")
            for (r in items) h.log.record(Act.DOWNLOAD, c.actor(), item = r.loc, isDir = r.entry.isDirectory)
            if (items.size == 1 && !items[0].entry.isDirectory) return@files serveFile(items[0], attachment = true)
            val name = if (items.size == 1) items[0].entry.name.ifEmpty { items[0].provider.info.name } + ".zip" else "lanova-${items.size}-items.zip"
            response.header(HttpHeaders.ContentDisposition, contentDisposition("attachment", name))
            response.header(HttpHeaders.CacheControl, "no-store")
            response.header("Content-Security-Policy", CSP)
            respond(StreamContent(ContentType.Application.Zip, null, HttpStatusCode.OK) { out -> svc.writeZip(items, out) })
        }
    }

    authed(auth, "/files/delete", HttpMethod.Post) { c ->
        val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        val ids = b.ids("ids")
        if (ids.isEmpty()) return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        val permanent = b.bool("permanent")
        if (!need(c, if (permanent) Perm.DELETE_PERMANENT else Perm.TRASH)) return@authed
        files {
            // Everything is validated before anything changes.
            val plan = h.ops.planDelete(c.user, ids, permanent)
            h.ops.runDelete(plan, c.user, c.actor())
            respond(HttpStatusCode.NoContent)
        }
    }

    authed(auth, "/files/validate-move", HttpMethod.Post) { c ->
        val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        files {
            val mode = if (b.str("mode") == "copy") "copy" else "move"
            val v = svc.validate(c.user, b.ids("itemIds"), b.str("destinationFolderId"), mode)
            respondModel(HttpStatusCode.OK, MoveValidation.serializer(), v)
        }
    }

    for (mode in listOf("move", "copy")) {
        authed(auth, "/files/$mode", HttpMethod.Post) { c ->
            if (!need(c, if (mode == "copy") Perm.COPY else Perm.MOVE)) return@authed
            val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
            val ids = b.ids("itemIds")
            if (ids.isEmpty()) return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
            val resolution = b.str("resolution")
            // Replaced items go to the trash, so a replace stays recoverable (desktop host behaviour).
            val choices = b.choices()
            if ((resolution == "replace" || choices.replaces()) && !need(c, Perm.TRASH)) return@authed
            files {
                val done = h.ops.transfer(c.user, c.actor(), ids, b.str("destinationFolderId"), mode, resolution, b.names(), choices = choices)
                if (mode == "copy") respondItems(done.map { it.item }) else respond(HttpStatusCode.NoContent)
            }
        }
    }

    authed(auth, "/files/star", HttpMethod.Post) { c ->
        if (!need(c, Perm.STAR)) return@authed
        val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        files {
            svc.setStarred(c.user, b.ids("ids"), b.bool("starred"))
            respond(HttpStatusCode.NoContent)
        }
    }

    // Streams multipart parts straight to storage. "parentId" must precede the files (FormData order).
    authed(auth, "/files/upload", HttpMethod.Post) { c ->
        if (!need(c, Perm.UPLOAD)) return@authed
        files {
            // Large multipart bodies exhausted the app's memory (Ktor buffers parts); big files use /uploads.
            val length = request.header(HttpHeaders.ContentLength)?.toLongOrNull()
            if (length != null && length > MULTIPART_LIMIT) throw FileOpException(413, "too_large", "This upload is too large for a single request. Reload the page to use chunked uploads.")
            val multipart = runCatching { receiveMultipart(formFieldLimit = MULTIPART_LIMIT) }.getOrNull()
                ?: return@files respondError(HttpStatusCode.BadRequest, "Expected a multipart upload.", "invalid")
            var parent: Resolved? = null
            var parentSeen = false
            val saved = mutableListOf<FileItemJson>()
            var failure: FileOpException? = null
            multipart.forEachPart { part ->
                try {
                    if (failure != null) return@forEachPart
                    when {
                        part is PartData.FormItem && part.name == "parentId" -> {
                            parentSeen = true
                            parent = svc.resolveFolder(c.user, part.value)
                                ?: throw FileOpException(403, "read_only", "Files cannot be uploaded to the top level. Open a volume or folder first.")
                        }
                        part is PartData.FileItem && part.name == "files" -> {
                            val dir = parent ?: throw FileOpException(400, "invalid", if (parentSeen) "Invalid folder." else "parentId must be sent before the files.")
                            val name = part.originalFileName ?: throw FileOpException(400, "invalid_name", "Missing file name.")
                            val item = withContext(Dispatchers.IO) {
                                part.provider().toInputStream().use { svc.saveUpload(c.user, dir, name, it, maxUploadBytes()) }
                            }
                            saved += item
                            h.log.record(Act.UPLOAD, c.actor(), item = ItemIds.decode(item.id))
                        }
                    }
                } catch (e: FileOpException) {
                    failure = e
                } finally {
                    part.dispose()
                }
            }
            failure?.let { throw it }
            respondItems(saved, HttpStatusCode.Created)
        }
    }

    // Opening the device's file manager needs a foreground activity start, which Android blocks here.
    authed(auth, "/files/{id}/reveal", HttpMethod.Post) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files {
            svc.resolve(c.user, parameters["id"].orEmpty())
            throw FileOpException(400, "unsupported", "Opening the file manager is not available on this host.")
        }
    }
    authed(auth, "/files/paths", HttpMethod.Post) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        val ids = b.ids("ids")
        if (ids.isEmpty() || ids.size > 1000) return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        files {
            val paths = svc.hostPaths(c.user, ids)
            respondJson(HttpStatusCode.OK, JsonObject(mapOf("paths" to JsonArray(paths.map { JsonPrimitive(it) }))).toString())
        }
    }
    authed(auth, "/files/resolve-path", HttpMethod.Post) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        files { respondItem(svc.resolveHostPath(c.user, b.str("path") ?: "")) }
    }
    authed(auth, "/files/{id}", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files {
            val id = parameters["id"]!!
            if (id.startsWith("t") && '.' in id) {
                val t = h.trash.resolveTrashed(id, c.user)
                return@files respondJson(HttpStatusCode.OK, ApiJson.encodeToString(TrashItemJson.serializer(), nestedTrashItem(t.entry, t.rel, t.resolved.entry, svc, c.user)))
            }
            if (id.startsWith("t")) {
                val e = h.trash.get(id, if (c.user.isRoot) null else c.user.id)
                return@files respondJson(HttpStatusCode.OK, ApiJson.encodeToString(FileItemJson.serializer(), FileItemJson(
                    id = id, name = e.name, type = if (e.isDir) "folder" else "file", size = e.size, parentId = ItemIds.ROOT,
                    modifiedAt = FilesService.iso(e.deletedAt), createdAt = FilesService.iso(e.deletedAt), isStarred = false,
                )))
            }
            respondItem(svc.get(c.user, id))
        }
    }
    authed(auth, "/files/{id}", HttpMethod.Patch) { c ->
        if (!need(c, Perm.RENAME)) return@authed
        val b = body() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        files {
            val before = svc.resolve(c.user, parameters["id"]!!)
            val item = svc.rename(c.user, parameters["id"]!!, b.str("name") ?: "")
            if (item.id != parameters["id"]) {
                h.log.record(
                    Act.RENAME, c.actor(), item = ItemIds.decode(item.id), isDir = before.entry.isDirectory,
                    details = mapOf("from" to before.entry.name, "fromPath" to before.loc.volumeId + ":" + before.loc.rel),
                )
            }
            respondItem(item)
        }
    }
    authed(auth, "/files/{id}/content", HttpMethod.Get) { c ->
        if (!need(c, Perm.READ)) return@authed
        files { serveFile(readable(c.user, parameters["id"]!!), attachment = false) }
    }
    // Archive contents without extracting (docs/API.md "Archive contents").
    authed(auth, "/files/{id}/archive", HttpMethod.Get) { c ->
        if (!need(c, Perm.READ)) return@authed
        files {
            val r = svc.resolve(c.user, parameters["id"]!!)
            if (r.entry.isDirectory) throw FileOpException(400, "invalid", "This item is a folder.")
            val format = com.lanova.host.files.ArchiveFormat.of(r.entry.name)
                ?: throw FileOpException(400, "unsupported_archive", "This type of archive cannot be opened.")
            val limit = request.queryParameters["limit"]?.toIntOrNull()?.takeIf { it in 1 until ARCHIVE_LIST_LIMIT } ?: ARCHIVE_LIST_LIMIT
            val listing = withContext(Dispatchers.IO) {
                try {
                    com.lanova.host.files.ArchiveListing.list(format, r.entry.name, r.entry.size, limit) { r.provider.openRead(r.loc.rel) }
                } catch (e: java.io.IOException) {
                    throw com.lanova.host.files.badArchive()
                }
            }
            respondModel(HttpStatusCode.OK, com.lanova.host.files.ArchiveListingJson.serializer(), listing)
        }
    }
    authed(auth, "/files/{id}/type", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files {
            val t = withContext(Dispatchers.IO) { svc.typeOf(c.user, parameters["id"]!!) }
            respondModel(HttpStatusCode.OK, TypeInfo.serializer(), t)
        }
    }
    // SHA-256 of a file (docs/API.md "File hash"): the web UI compares it before uploading a same-named file.
    authed(auth, "/files/{id}/hash", HttpMethod.Get) { c ->
        if (!need(c, Perm.READ)) return@authed
        files {
            val job = kotlinx.coroutines.currentCoroutineContext()[kotlinx.coroutines.Job]
            val (sum, size) = withContext(Dispatchers.IO) { svc.fileHash(c.user, parameters["id"]!!) { job?.isActive == false } }
            respondJson(HttpStatusCode.OK, JsonObject(mapOf("sha256" to JsonPrimitive(sum), "size" to JsonPrimitive(size))).toString())
        }
    }
    // Shortcuts and symbolic links (docs/API.md "Shortcuts and links"); nothing is opened on the host.
    authed(auth, "/files/{id}/link-target", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        files {
            val t = withContext(Dispatchers.IO) { svc.linkTarget(c.user, parameters["id"]!!) }
            // `target` and `url` are always sent, null included; the FileItem keeps the usual omitted fields.
            val body = JsonObject(mapOf(
                "kind" to JsonPrimitive(t.kind),
                "target" to (t.target?.let { ApiJson.encodeToJsonElement(FileItemJson.serializer(), it) } ?: kotlinx.serialization.json.JsonNull),
                "url" to (t.url?.let(::JsonPrimitive) ?: kotlinx.serialization.json.JsonNull),
            ))
            respondJson(HttpStatusCode.OK, body.toString())
        }
    }
    // Text editor save: the raw body replaces the file (max 5 MiB); optional optimistic check on modifiedAt.
    authed(auth, "/files/{id}/content", HttpMethod.Put) { c ->
        if (!need(c, Perm.UPLOAD)) return@authed
        files {
            val max = FileSniffer.MAX_EDIT_BYTES
            val tooLarge = FileOpException(413, "too_large", "The file is too large to save here.")
            if ((request.header(HttpHeaders.ContentLength)?.toLongOrNull() ?: 0) > max) throw tooLarge
            val bytes = withContext(Dispatchers.IO) {
                receiveChannel().toInputStream().use { input ->
                    val out = ByteArrayOutputStream()
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        if (out.size() > max) throw tooLarge
                    }
                    out.toByteArray()
                }
            }
            val (item, r) = withContext(Dispatchers.IO) {
                svc.writeContent(c.user, parameters["id"]!!, bytes, request.header("X-Lanova-Base-Modified"))
            }
            h.log.record(Act.EDIT, c.actor(), item = r.loc, details = mapOf("size" to bytes.size.toLong()))
            respondItem(item)
        }
    }
    // Video streaming (docs/API.md): this host has no video converter, so the player keeps the
    // original file and tells the user the format cannot be played in this browser.
    for (path in listOf("/files/{id}/stream", "/files/{id}/stream/info")) {
        authed(auth, path, HttpMethod.Get) { c ->
            if (!need(c, Perm.READ)) return@authed
            respondError(HttpStatusCode.NotImplemented, "This host cannot convert videos.", "not_supported")
        }
    }
    authed(auth, "/files/{id}/thumbnail", HttpMethod.Get) { c ->
        if (!need(c, Perm.READ)) return@authed
        files {
            val r = readable(c.user, parameters["id"]!!)
            if (r.entry.isDirectory) return@files respondError(HttpStatusCode.BadRequest, "This item is a folder.", "invalid")
            val size = request.queryParameters["size"]?.toIntOrNull()?.coerceIn(64, 1024) ?: 320
            val bmp = withContext(Dispatchers.IO) { r.provider.thumbnail(r.loc.rel, size) }
            if (bmp == null) {
                // Small images the decoder could not read fall back to the original file; large ones never do,
                // so a folder of photos never sends full-size images to the browser.
                if (r.entry.size <= THUMB_FALLBACK_MAX && FileKinds.mime(r.entry.name, r.entry.mimeType).startsWith("image/")) {
                    return@files serveFile(r, attachment = false)
                }
                return@files respondError(HttpStatusCode.NotFound, "No preview for this item.", "not_found")
            }
            val bytes = ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, 80, it) }.toByteArray()
            bmp.recycle()
            response.header(HttpHeaders.CacheControl, "private, max-age=300")
            response.header("Content-Security-Policy", CSP)
            respondBytes(bytes, ContentType.Image.JPEG)
        }
    }
    authed(auth, "/files/{id}/duplicate", HttpMethod.Post) { c ->
        if (!need(c, Perm.COPY)) return@authed
        files {
            val item = svc.duplicate(c.user, parameters["id"]!!)
            h.log.record(Act.COPY, c.actor(), item = ItemIds.decode(item.id), isDir = item.type == "folder")
            respondItem(item, HttpStatusCode.Created)
        }
    }

    authed(auth, "/search", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        val q = request.queryParameters
        files {
            val o = FilesService.SearchOptions(
                query = q["q"].orEmpty(),
                kinds = q["kinds"]?.split(',')?.filter { it.isNotBlank() }?.toSet() ?: emptySet(),
                date = q["date"],
                limit = q["limit"]?.toIntOrNull() ?: 0,
            )
            val items = withContext(Dispatchers.IO) { svc.search(c.user, q["folderId"], q["global"] == "true", o, System.currentTimeMillis() + 8_000) }
            respondItems(items)
        }
    }
}

