package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.storage.AccessMethod
import com.lanova.host.storage.StorageProvider
import com.lanova.host.storage.StorageSource
import com.lanova.host.storage.VolumeInfo
import com.lanova.host.storage.VolumeKind
import io.ktor.client.HttpClient
import io.ktor.client.plugins.DefaultRequest
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.ApplicationTestBuilder
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class NetworkRulesTest {
    @Test fun sources() {
        listOf("127.0.0.1", "::1", "10.1.2.3", "172.16.0.9", "192.168.43.1", "169.254.1.1", "fe80::1", "fd00::5", "::ffff:192.168.1.2", "localhost")
            .forEach { assertTrue(it, NetworkRules.isAllowedSource(it)) }
        listOf("8.8.8.8", "100.64.0.1", "2001:4860::8888", "172.32.0.1", "example.com", "")
            .forEach { assertFalse(it, NetworkRules.isAllowedSource(it)) }
    }

    @Test fun clientIsHost() {
        assertEquals("192.168.1.2", NetworkRules.normalizeIp("::ffff:192.168.1.2"))
        assertEquals("10.0.0.7", NetworkRules.normalizeIp("10.0.0.7"))
        val own = { listOf(java.net.InetAddress.getByName("192.168.43.1"), java.net.InetAddress.getByName("fe80::abcd")) }
        listOf("127.0.0.1", "::1", "localhost", "192.168.43.1", "::ffff:192.168.43.1", "fe80::abcd", "[fe80::abcd]")
            .forEach { assertTrue(it, NetworkRules.isHostAddress(it, own)) }
        listOf("192.168.43.20", "10.0.0.1", "fe80::1", "", "example.com")
            .forEach { assertFalse(it, NetworkRules.isHostAddress(it, own)) }
    }

    @Test fun hosts() {
        listOf("192.168.1.20:7468", "localhost", "LOCALHOST:7468", "app.localhost", "[::1]:7468", "10.0.0.2", "127.0.0.1.")
            .forEach { assertTrue(it, NetworkRules.isAllowedHost(it)) }
        listOf(null, "", "evil.example.com", "evil.example.com:7468", "999.1.1.1", "localhost.evil.com")
            .forEach { assertFalse("$it", NetworkRules.isAllowedHost(it)) }
    }

    @Test fun ifaceKinds() {
        assertEquals(NetworkRules.IfaceKind.WIFI, NetworkRules.ifaceKind("wlan0"))
        assertEquals(NetworkRules.IfaceKind.HOTSPOT, NetworkRules.ifaceKind("ap0"))
        assertEquals(NetworkRules.IfaceKind.USB, NetworkRules.ifaceKind("rndis0"))
    }
}

/** HTTP routes against a real in-memory Room database (Robolectric). */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class ServerModuleTest {
    private lateinit var db: LanovaDatabase
    private lateinit var auth: AuthService

    private var configuredTheme = "aurora"
    private val env = object : HostEnvironment {
        override val version = "1.0.0"
        override val hostName = "Test phone"
        override val platformLabel = "Android 15"
        override fun startedAt() = "2026-11-29T10:00:00Z"
        override fun addresses() = serverAddresses(7468, listOf(NetworkRules.LanAddress("wlan0", "192.168.1.20")))
        override fun webAsset(path: String): ByteArray? = when (path) {
            "indigo/index.html" -> "<!doctype html><title>Lanova</title>".toByteArray()
            "indigo/assets/app.js" -> "console.log(1)".toByteArray()
            "aurora/index.html" -> "<!doctype html><title>Aurora</title>".toByteArray()
            "aurora/assets/glass.js" -> "console.log(2)".toByteArray()
            else -> null
        }
        override fun webThemes() = listOf("aurora", "indigo")
        override fun webTheme() = configuredTheme
    }

    private val vols = listOf(
        VolumeInfo("internal", "Internal shared storage", VolumeKind.INTERNAL, AccessMethod.FILE, "/storage/emulated/0", true, false, false, 100, 40, true, true, "primary"),
        VolumeInfo("saf-abc", "Camera", VolumeKind.PICKED, AccessMethod.SAF, "/storage/emulated/0/DCIM", true, true, false, 100, 40, true, false, "primary"),
        // Granted over SAF but not connected: hidden until it is mounted again.
        VolumeInfo("sd-1234ABCD", "SD card", VolumeKind.SDCARD, AccessMethod.SAF, "/storage/1234-ABCD", false, false, true, 0, 0, false, true, "1234-ABCD"),
        VolumeInfo("saf-oncard", "Card photos", VolumeKind.PICKED, AccessMethod.SAF, "/storage/1234-ABCD/DCIM", false, false, true, 0, 0, true, true, "1234-ABCD"),
        // Ejected drive opened with All files access (full flavor): listed, not openable.
        VolumeInfo("sd-5678", "USB drive", VolumeKind.USB, AccessMethod.FILE, "/storage/5678", false, false, true, 0, 0, true, true, "5678"),
    )
    private val storage = object : StorageSource {
        override fun volumes() = vols
        override fun provider(volumeId: String): StorageProvider? = null
    }

    @Before fun setUp() {
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java)
            .allowMainThreadQueries().build()
        auth = AuthService(db)
        runBlocking { auth.seed() }
    }

    @After fun tearDown() = db.close()

    /** A browser on the LAN: sends Host and keeps cookies. */
    private fun ApplicationTestBuilder.browser() = createClient {
        install(HttpCookies)
        install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") }
    }

    private fun run(block: suspend ApplicationTestBuilder.(HttpClient) -> Unit) = testApplication {
        application { lanovaModule(env, auth, HostServices(db, storage), MutableStateFlow(false)) }
        block(browser())
    }

    private suspend fun HttpClient.login(user: String = "root", pw: String = "root"): HttpResponse = post("/api/auth/login") {
        contentType(ContentType.Application.Json)
        setBody("""{"username":"$user","password":"$pw"}""")
    }

    private suspend fun HttpClient.sendJson(method: String, path: String, csrf: String, body: String): HttpResponse {
        val build: io.ktor.client.request.HttpRequestBuilder.() -> Unit = {
            header(CSRF_HEADER, csrf)
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        return if (method == "PATCH") patch(path, build) else post(path, build)
    }

    private fun json(s: String) = Json.parseToJsonElement(s).jsonObject

    @Test fun publicRoutes() = run { c ->
        val r = c.get("/api/health")
        assertEquals("""{"status":"ok","version":"1.0.0"}""", r.bodyAsText())
        assertEquals("no-store", r.headers[HttpHeaders.CacheControl])
        assertTrue(r.headers["Content-Security-Policy"]!!.contains("default-src 'self'"))
        assertEquals(HttpStatusCode.OK, c.get("/").status)
        assertEquals(HttpStatusCode.OK, c.get("/some/route").status) // falls back to index.html
        assertEquals(HttpStatusCode.NotFound, c.get("/assets/missing.js").status)
    }

    @Test fun webThemeSelectionAndFallback() = run { c ->
        // Host default (aurora).
        val first = c.get("/")
        assertTrue(first.bodyAsText().contains("<title>Aurora</title>"))
        assertEquals("Cookie", first.headers[HttpHeaders.Vary])
        assertEquals("no-cache", first.headers[HttpHeaders.CacheControl])
        // Switching applies on the next request, without restarting anything.
        configuredTheme = "indigo"
        assertTrue(c.get("/").bodyAsText().contains("<title>Lanova</title>"))
        val spa = c.get("/some/route") // SPA fallback uses the selected theme
        assertTrue(spa.bodyAsText().contains("Lanova"))
        assertEquals("Cookie", spa.headers[HttpHeaders.Vary])
        // A page still open on aurora keeps loading its chunks after the switch.
        val old = c.get("/assets/glass.js")
        assertEquals("console.log(2)", old.bodyAsText())
        assertEquals("public, max-age=31536000, immutable", old.headers[HttpHeaders.CacheControl])
        assertEquals("console.log(1)", c.get("/assets/app.js").bodyAsText())
        assertEquals(HttpStatusCode.NotFound, c.get("/assets/missing.js").status)
        // An unknown (not bundled) configured theme falls back to aurora.
        configuredTheme = "nope"
        assertTrue(c.get("/").bodyAsText().contains("<title>Aurora</title>"))
    }

    @Test fun webThemeCookieOverride() = testApplication {
        application { lanovaModule(env, auth, HostServices(db, storage), MutableStateFlow(false)) }
        val c = createClient { install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") } }
        suspend fun index(cookie: String) = c.get("/") { header(HttpHeaders.Cookie, "${com.lanova.host.config.WebThemes.COOKIE}=$cookie") }
        val valid = index("indigo")
        assertTrue(valid.bodyAsText().contains("<title>Lanova</title>"))
        assertEquals("Cookie", valid.headers[HttpHeaders.Vary])
        assertTrue(c.get("/x/y") { header(HttpHeaders.Cookie, "lanova_theme=indigo") }.bodyAsText().contains("Lanova"))
        assertTrue(index("..%2Findigo").bodyAsText().contains("<title>Aurora</title>")) // invalid id
        assertTrue(index("meridian").bodyAsText().contains("<title>Aurora</title>")) // valid id, not bundled
    }

    @Test fun missingHostRejected() = testApplication {
        application { lanovaModule(env, auth, HostServices(db, storage), MutableStateFlow(false)) }
        assertEquals(421, client.get("/api/health").status.value)
    }

    @Test fun everyApiRouteNeedsSession() = run { c ->
        for (p in listOf("/api/server", "/api/events", "/api/auth/me", "/api/storage", "/api/nope")) {
            val r = c.get(p)
            assertEquals(p, HttpStatusCode.Unauthorized, r.status)
            assertTrue(p, r.bodyAsText().contains("\"code\":\"unauthenticated\""))
        }
    }

    @Test fun loginSessionCookieAndServerInfo() = run { c ->
        val r = c.login()
        assertEquals(HttpStatusCode.OK, r.status)
        val cookie = r.headers.getAll(HttpHeaders.SetCookie)!!.first { it.startsWith("$SESSION_COOKIE=") }
        assertTrue(cookie, cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict") && cookie.contains("Path=/"))
        val body = json(r.bodyAsText())
        assertEquals("", body["token"]!!.jsonPrimitive.content) // browsers never get the raw token
        assertTrue(body["csrfToken"]!!.jsonPrimitive.content.length > 20)
        val user = body["user"]!!.jsonObject
        assertTrue(user["isRoot"]!!.jsonPrimitive.boolean)
        assertEquals("read-write", user["accessLevel"]!!.jsonPrimitive.content)
        assertEquals(16, user["permissions"]!!.jsonArray.size)
        assertEquals("[\"*\"]", user["scopes"].toString())

        val info = json(c.get("/api/server").bodyAsText())
        assertEquals("android", info["platform"]!!.jsonPrimitive.content)
        assertEquals("Administrator", info["currentUser"]!!.jsonObject["name"]!!.jsonPrimitive.content)
        val client = info["client"]!!.jsonObject // testApplication peer is the local test engine
        assertTrue(client["ip"]!!.jsonPrimitive.content.isNotEmpty())
        assertTrue(client["isHost"]!!.jsonPrimitive.boolean)
        val themes = info["webThemes"]!!.jsonObject
        assertEquals("[\"aurora\",\"indigo\"]", themes["available"].toString())
        assertEquals("aurora", themes["default"]!!.jsonPrimitive.content)
        configuredTheme = "indigo"
        val themes2 = json(c.get("/api/server").bodyAsText())["webThemes"]!!.jsonObject
        assertEquals("[\"indigo\",\"aurora\"]", themes2["available"].toString())
        assertEquals("indigo", themes2["default"]!!.jsonPrimitive.content)
        assertEquals(HttpStatusCode.NotFound, c.get("/api/nope").status) // signed in: unknown route is 404
    }

    @Test fun wrongPasswordAndLockout() = run { c ->
        val bad = c.login(pw = "nope")
        assertEquals(HttpStatusCode.Unauthorized, bad.status)
        assertTrue(bad.bodyAsText().contains("invalid_credentials"))
        repeat(4) { c.login(pw = "nope") }
        val locked = c.login() // even the right password is refused while locked
        assertEquals(HttpStatusCode.TooManyRequests, locked.status)
        assertTrue(locked.headers[HttpHeaders.RetryAfter]!!.toInt() > 0)
        assertTrue(locked.bodyAsText().contains("\"retryAfterSeconds\""))
        assertEquals(HttpStatusCode.Unauthorized, c.login(user = "ghost", pw = "x").status) // other key, not locked
    }

    @Test fun csrfLogoutAndRevocation() = run { c ->
        val csrf = json(c.login().bodyAsText())["csrfToken"]!!.jsonPrimitive.content
        val noCsrf = c.post("/api/auth/logout")
        assertEquals(HttpStatusCode.Forbidden, noCsrf.status)
        assertTrue(noCsrf.bodyAsText().contains("\"code\":\"csrf\""))
        assertEquals(HttpStatusCode.NoContent, c.post("/api/auth/logout") { header(CSRF_HEADER, csrf) }.status)
        assertEquals(HttpStatusCode.Unauthorized, c.get("/api/auth/me").status)
    }

    @Test fun bearerClients() = run { c ->
        val r = c.post("/api/auth/login") {
            header("X-Lanova-Client", "cli")
            contentType(ContentType.Application.Json)
            setBody("""{"username":"root","password":"root"}""")
        }
        val token = json(r.bodyAsText())["token"]!!.jsonPrimitive.content
        assertTrue(token.length > 30)
        val plain = createClient { install(DefaultRequest) { header(HttpHeaders.Host, "localhost") } }
        assertEquals(HttpStatusCode.OK, plain.get("/api/auth/me") { header(HttpHeaders.Authorization, "Bearer $token") }.status)
        // Bearer requests are not subject to CSRF.
        assertEquals(HttpStatusCode.NoContent, plain.post("/api/auth/logout") { header(HttpHeaders.Authorization, "Bearer $token") }.status)
        assertEquals(HttpStatusCode.Unauthorized, plain.get("/api/auth/me") { header(HttpHeaders.Authorization, "Bearer $token") }.status)
    }

    @Test fun profileAndPassword() = run { c ->
        val csrf = json(c.login().bodyAsText())["csrfToken"]!!.jsonPrimitive.content
        val other = browser().also { it.login() } // a second device

        assertTrue(c.sendJson("PATCH", "/api/auth/me", csrf, """{"displayName":"${"x".repeat(81)}"}""").bodyAsText().contains("invalid_displayName"))
        val ok = c.sendJson("PATCH", "/api/auth/me", csrf, """{"displayName":"Ada Lovelace"}""")
        assertEquals("AL", json(ok.bodyAsText())["user"]!!.jsonObject["initials"]!!.jsonPrimitive.content)

        assertTrue(c.sendJson("POST", "/api/auth/password", csrf, """{"currentPassword":"x","newPassword":"y"}""").bodyAsText().contains("wrong_password"))
        assertTrue(c.sendJson("POST", "/api/auth/password", csrf, """{"currentPassword":"root","newPassword":""}""").bodyAsText().contains("weak_password"))
        assertEquals(HttpStatusCode.NoContent, c.sendJson("POST", "/api/auth/password", csrf, """{"currentPassword":"root","newPassword":"s3cret"}""").status)
        assertEquals(HttpStatusCode.OK, c.get("/api/auth/me").status) // this session stays
        assertEquals(HttpStatusCode.Unauthorized, other.get("/api/auth/me").status) // others are signed out
        assertFalse(auth.usesDefaultPassword())
    }

    @Test fun storageForRoot() = run { c ->
        c.login()
        val s = json(c.get("/api/storage").bodyAsText())
        val v = s["volumes"]!!.jsonArray.map { it.jsonObject }
        // Unmounted SAF volumes and folders are not listed (docs/API.md); the ejected File volume is.
        assertEquals(listOf("vinternal", "vsaf-abc", "vsd-5678"), v.map { it["id"]!!.jsonPrimitive.content })
        assertEquals("read-only", v[1]["access"]!!.jsonPrimitive.content) // read-only SAF grant
        assertEquals("Selected folder", v[1]["note"]!!.jsonPrimitive.content)
        assertTrue(v[2].containsKey("rootFolderId")) // ejected card: listed, not openable, explicit null
        assertEquals(kotlinx.serialization.json.JsonNull, v[2]["rootFolderId"])
        assertFalse(v[0].containsKey("note"))
        assertEquals("removable", v[2]["kind"]!!.jsonPrimitive.content)
        assertEquals(100L, s["totalBytes"]!!.jsonPrimitive.content.toLong()) // the picked folder shares the primary device
        assertEquals(60L, s["usedBytes"]!!.jsonPrimitive.content.toLong())
    }

    @Test fun storageRespectsScopes() = run { c ->
        runBlocking {
            auth.saveUser(0, com.lanova.host.auth.UserInput("ann", "", "pw", true, false,
                listOf(db.auth().roleBySlug("viewer")!!.id), listOf(com.lanova.host.auth.Scope("path", "internal:Documents/Work"))))
        }
        c.login("ann", "pw")
        val v = json(c.get("/api/storage").bodyAsText())["volumes"]!!.jsonArray.map { it.jsonObject }
        assertEquals(listOf("vinternal"), v.map { it["id"]!!.jsonPrimitive.content })
        val root = com.lanova.host.storage.ItemIds.decode(v[0]["rootFolderId"]!!.jsonPrimitive.content)!!
        assertEquals("Documents/Work", root.rel) // opens at the scope folder, not the volume root
        assertEquals("read-only", v[0]["access"]!!.jsonPrimitive.content)
    }

    @Test fun interfaceBindingRefusesOtherInterfaces() = testApplication {
        val only = object : HostEnvironment by env {
            override fun allowsLocalAddress(ip: String) = false
        }
        application { lanovaModule(only, auth, HostServices(db, storage), MutableStateFlow(false)) }
        val c = createClient { install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") } }
        val r = c.get("/api/health")
        assertEquals(HttpStatusCode.Forbidden, r.status)
        assertTrue(r.bodyAsText().contains("\"code\":\"interface\""))
    }
}
