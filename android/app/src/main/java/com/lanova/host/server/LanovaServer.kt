package com.lanova.host.server

import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import com.lanova.host.auth.AuthService
import io.ktor.http.HttpStatusCode
import io.ktor.http.defaultForFilePath
import io.ktor.http.withCharset
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.ApplicationCallPipeline
import io.ktor.server.application.call
import io.ktor.server.cio.CIO
import io.ktor.server.engine.EmbeddedServer
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.header
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.response.header
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondText
import io.ktor.server.response.respondTextWriter
import io.ktor.server.routing.get
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import com.lanova.host.config.WebThemes
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.util.concurrent.ConcurrentHashMap

/** What the HTTP layer needs from the platform; Android supplies it, unit tests fake it. */
interface HostEnvironment {
    val version: String
    val hostName: String
    val platformLabel: String
    fun startedAt(): String
    fun addresses(): List<ServerAddress>
    /** Reads a file of the bundled web UI (`assets/webui/<theme>/<path>`), or null when absent. */
    fun webAsset(path: String): ByteArray?
    /** Ids of the bundled web interface themes (folders under `assets/webui/` with an index.html). */
    fun webThemes(): List<String> = listOf(WebThemes.DEFAULT)
    /** The configured web interface theme; may name a theme that is not bundled (then the default is served). */
    fun webTheme(): String = WebThemes.DEFAULT
    /** False when the request arrived on an interface the host does not serve (interface binding setting). */
    fun allowsLocalAddress(ip: String): Boolean = true
    /** Upload size limit per file, or null for unlimited. */
    fun maxUploadBytes(): Long? = null
}

const val HEARTBEAT_MS = 15_000L
private val FILE_CONTENT = Regex("^/api/files/(download|[^/]+/(content|thumbnail))$")

internal val CSP = listOf(
    "default-src 'self'",
    // 'wasm-unsafe-eval' lets WebAssembly compile (the HEIC decoder); JavaScript eval stays blocked.
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    "connect-src 'self' ws: wss:",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
).joinToString("; ")

suspend fun ApplicationCall.respondJson(status: HttpStatusCode, body: String) {
    response.header(HttpHeaders.CacheControl, "no-store")
    respondText(body, ContentType.Application.Json.withCharset(Charsets.UTF_8), status)
}

suspend fun ApplicationCall.respondError(status: HttpStatusCode, message: String, code: String? = null) =
    respondJson(status, ApiJson.encodeToString(ApiError.serializer(), ApiError(message, code)))

/**
 * HTTP module: LAN-only guards, security headers, the `/api` routes implemented so far and the
 * bundled web UI. Kept free of Android types so it runs in JVM unit tests (testApplication).
 */
fun Application.lanovaModule(env: HostEnvironment, auth: AuthService, host: HostServices, shuttingDown: MutableStateFlow<Boolean>) {
    val storage = host.storage
    intercept(ApplicationCallPipeline.Plugins) {
        if (!NetworkRules.isAllowedSource(call.request.local.remoteAddress)) {
            call.respondError(HttpStatusCode.Forbidden, "Lanova only accepts connections from this device and the local network.")
            return@intercept finish()
        }
        if (!env.allowsLocalAddress(call.request.local.localAddress)) {
            call.respondError(HttpStatusCode.Forbidden, "Lanova is not serving this network interface.", "interface")
            return@intercept finish()
        }
        if (!NetworkRules.isAllowedHost(call.request.header(HttpHeaders.Host))) {
            call.respondError(HttpStatusCode(421, "Misdirected Request"), "Unknown host name. Open Lanova using its IP address or localhost.")
            return@intercept finish()
        }
        try {
            call.response.header("X-Content-Type-Options", "nosniff")
        call.response.header("X-Frame-Options", "SAMEORIGIN")
        call.response.header("Referrer-Policy", "no-referrer")
        // File content sets its own single policy (sandboxed for HTML/SVG/XML), see FilesRoutes.serveFile.
        if (!FILE_CONTENT.matches(call.request.path())) call.response.header("Content-Security-Policy", CSP)
            proceed()
        } catch (t: Throwable) {
            if (t is kotlinx.coroutines.CancellationException || t is java.io.IOException && t.message?.contains("Broken pipe") == true) throw t
            com.lanova.host.log.AppLog.e("Request failed: ${call.request.httpMethod.value} ${call.request.path()}", t)
            runCatching { call.respondError(HttpStatusCode.InternalServerError, "Internal server error.", "internal") }
            finish()
        }
    }

    val assetCache = ConcurrentHashMap<String, ByteArray>()
    fun asset(path: String): ByteArray? = assetCache[path] ?: env.webAsset(path)?.also { assetCache[path] = it }

    routing {
        route("/api") {
            get("/health") {
                call.respondJson(HttpStatusCode.OK, ApiJson.encodeToString(Health.serializer(), Health("ok", env.version)))
            }
            authRoutes(auth, host.log)
            storageRoutes(auth, storage)
            filesRoutes(auth, host) { env.maxUploadBytes() }
            duplicateRoutes(auth, host)
            taskRoutes(auth, host)
            uploadRoutes(auth, host) { env.maxUploadBytes() }
            hostRoutes(auth, host)
            authed(auth, "/server", HttpMethod.Get) { c ->
                val info = ServerInfo(
                    hostName = env.hostName, platform = "android", platformLabel = env.platformLabel,
                    status = if (shuttingDown.value) "offline" else "online",
                    port = request.local.localPort, addresses = env.addresses(),
                    version = env.version, startedAt = env.startedAt(), currentUser = c.user.toCurrentUser(),
                    // TCP peer only (request.local), never X-Forwarded-For or similar headers.
                    client = request.local.remoteAddress.let { ClientInfo(NetworkRules.normalizeIp(it), NetworkRules.isHostAddress(it)) },
                    // Host default only; the per-browser cookie override is the browser's own business.
                    webThemes = env.webThemes().let { b ->
                        val d = WebThemes.resolve(env.webTheme(), b)
                        WebThemesInfo(WebThemes.available(d, b), d)
                    },
                )
                respondJson(HttpStatusCode.OK, ApiJson.encodeToString(ServerInfo.serializer(), info))
            }
            authed(auth, "/events", HttpMethod.Get) { c ->
                response.header(HttpHeaders.CacheControl, "no-store")
                response.header("X-Accel-Buffering", "no")
                val user = c.user
                respondTextWriter(ContentType.Text.EventStream) {
                    suspend fun send(event: String, data: String) {
                        write("event: $event\ndata: $data\n\n")
                        flush()
                    }
                    coroutineScope {
                        // storage/files events for this user, and the shutdown signal, in one queue.
                        val queue = Channel<Pair<String, String>>(Channel.BUFFERED)
                        val listen = launch(start = CoroutineStart.UNDISPATCHED) {
                            host.events.events.collect { e -> e.encodeFor(user)?.let { queue.trySend(it) } }
                        }
                        val stopper = launch { shuttingDown.first { it }; queue.send("shutdown" to """{"status":"offline"}""") }
                        try {
                            send("hello", """{"status":"online"}""")
                            while (true) {
                                val next = withTimeoutOrNull(HEARTBEAT_MS) { queue.receive() }
                                if (next == null) { send("heartbeat", """{"status":"online"}"""); continue }
                                send(next.first, next.second)
                                if (next.first == "shutdown") break
                            }
                        } finally {
                            listen.cancel(); stopper.cancel()
                        }
                    }
                }
            }
            // Every other /api route requires a session first (401), then does not exist (404).
            route("{...}") {
                handle { if (call.authenticate(auth) != null) call.respondError(HttpStatusCode.NotFound, "Not found.", "not_found") }
            }
        }

        // Web UI: hash routing, so every non-file path gets index.html (ADR-4).
        get("{path...}") {
            val segments = call.parameters.getAll("path").orEmpty().filter { it.isNotEmpty() }
            if (segments.any { it == ".." || it == "." || '\\' in it || '\u0000' in it }) {
                return@get call.respondError(HttpStatusCode.NotFound, "Not found.", "not_found")
            }
            var rel = segments.joinToString("/").ifEmpty { "index.html" }
            // Resolved per request: a theme change applies on the next page load without a restart.
            val themes = env.webThemes()
            // Per-browser override (cookie) when valid and bundled, else the host default.
            val theme = WebThemes.active(
                call.request.cookies[WebThemes.COOKIE], WebThemes.resolve(env.webTheme(), themes), themes,
            )
            // index.html always comes from the selected theme; other files fall back to the other bundled
            // themes so a page still open on the previous theme keeps loading its lazy chunks.
            var bytes = if (rel == "index.html") asset("$theme/$rel")
                else WebThemes.searchOrder(theme, themes).firstNotNullOfOrNull { asset("$it/$rel") }
            if (bytes == null) {
                val looksLikeFile = rel.startsWith("assets/") || '.' in rel.substringAfterLast('/')
                if (looksLikeFile) return@get call.respondError(HttpStatusCode.NotFound, "Not found.", "not_found")
                rel = "index.html"
                bytes = asset("$theme/$rel") ?: return@get call.respondError(HttpStatusCode.NotFound, "Web interface missing.", "not_found")
            }
            call.response.header(
                HttpHeaders.CacheControl,
                if (rel.startsWith("assets/")) "public, max-age=31536000, immutable" else "no-cache",
            )
            // index.html depends on the theme cookie.
            if (rel == "index.html") call.response.header(HttpHeaders.Vary, "Cookie")
            call.respondBytes(bytes, contentTypeFor(rel))
        }
    }
}

internal fun contentTypeFor(path: String): ContentType {
    val ext = path.substringAfterLast('.', "").lowercase()
    val type = when (ext) {
        "mjs", "js" -> ContentType.Application.JavaScript
        "webmanifest" -> ContentType("application", "manifest+json")
        "woff2" -> ContentType("font", "woff2")
        "woff" -> ContentType("font", "woff")
        "wasm" -> ContentType("application", "wasm")
        else -> ContentType.defaultForFilePath(path)
    }
    val textual = type.contentType == "text" || ext in setOf("js", "mjs", "json", "webmanifest", "svg")
    return if (textual) type.withCharset(Charsets.UTF_8) else type
}

/** One running Ktor CIO instance bound to all interfaces. */
class LanovaServer(
    private val env: HostEnvironment,
    private val auth: AuthService,
    private val host: HostServices,
    private val port: Int,
) {
    private val shuttingDown = MutableStateFlow(false)
    private var engine: EmbeddedServer<*, *>? = null
    private var watchScope: CoroutineScope? = null

    /** Starts listening; throws (e.g. java.net.BindException) when the port cannot be bound. */
    fun start() {
        // CIO reports bind failures asynchronously on a worker thread (uncaught → app crash),
        // so verify the port first; resolvedConnectors() then waits until the socket is listening.
        ServerSocket().use { it.reuseAddress = true; it.bind(InetSocketAddress(port)) }
        val e = embeddedServer(CIO, port = port, host = "0.0.0.0") { lanovaModule(env, auth, host, shuttingDown) }
        e.start(wait = false)
        engine = e
        runBlocking { withTimeout(10_000) { e.engine.resolvedConnectors() } }
        // Change detection for `files` events runs only while the server runs.
        watchScope = CoroutineScope(SupervisorJob() + Dispatchers.IO).also { host.watcher.start(it) }
    }

    /** Tells event streams to say `shutdown`, then stops the engine. */
    fun stop() {
        host.duplicates.stop()
        host.tasks.stop()
        host.uploads.stop()
        host.watcher.stop()
        watchScope?.cancel()
        watchScope = null
        shuttingDown.value = true
        Thread.sleep(300)
        engine?.stop(gracePeriodMillis = 500, timeoutMillis = 2_000)
        host.duplicates.stop() // scans requested while the server was stopping
        host.tasks.stop()
        engine = null
    }
}
