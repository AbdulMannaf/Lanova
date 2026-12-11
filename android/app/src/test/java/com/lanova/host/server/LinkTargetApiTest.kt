package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Scope
import com.lanova.host.auth.UserInput
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.files.Shortcuts
import com.lanova.host.storage.AccessMethod
import com.lanova.host.storage.FileStorageProvider
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.storage.StorageProvider
import com.lanova.host.storage.StorageSource
import com.lanova.host.storage.VolumeInfo
import com.lanova.host.storage.VolumeKind
import io.ktor.client.HttpClient
import io.ktor.client.plugins.DefaultRequest
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File

/** GET /files/{id}/link-target and the host shutdown routes (unavailable on Android). */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class LinkTargetApiTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var db: LanovaDatabase
    private lateinit var auth: AuthService
    private lateinit var root: File
    private lateinit var storage: StorageSource

    private val env = object : HostEnvironment {
        override val version = "1.0.0"
        override val hostName = "Phone"
        override val platformLabel = "Android 15"
        override fun startedAt() = "2026-11-29T10:00:00Z"
        override fun addresses() = emptyList<ServerAddress>()
        override fun webAsset(path: String): ByteArray? = null
    }

    @Before fun setUp() {
        root = tmp.newFolder("internal")
        File(root, "Docs/sub").mkdirs()
        File(root, "Docs/sub/b.txt").writeText("B")
        File(root, "Docs/notes.txt").writeText("plain")
        File(root, "Other").mkdirs()
        File(root, "Other/secret.txt").writeText("S")
        File(root, "Docs/rel.lnk").writeBytes(lnkRelative("sub\\b.txt"))
        File(root, "Docs/up.lnk").writeBytes(lnkRelative("..\\..\\..\\etc\\passwd"))
        File(root, "Docs/abs.lnk").writeBytes(lnkLocal("C:\\Users\\me\\", "file.txt"))
        File(root, "Docs/both.lnk").writeBytes(lnkLocal("C:\\Users\\x\\Docs", "", relative = "..\\Docs"))
        File(root, "Docs/garbage.lnk").writeBytes(ByteArray(300) { (it * 37 + 11).toByte() })
        File(root, "Docs/short.lnk").writeBytes(lnkRelative("sub\\b.txt").copyOf(0x50))
        File(root, "Docs/site.url").writeText("[InternetShortcut]\r\nURL=https://example.com/a?b=1\r\n")
        File(root, "Docs/ftp.url").writeText("[InternetShortcut]\nURL=ftp://example.com/\n")
        File(root, "Docs/file.url").writeText("[Other]\nURL=nothing\n[InternetShortcut]\nURL=file:sub/b%2Etxt\n")
        File(root, "Docs/missing.desktop").writeText("[Desktop Entry]\nName=Gone\nType=Link\nURL=sub/gone.txt\n")
        File(root, "Docs/app.desktop").writeText("[Desktop Entry]\nType=Application\nExec=true\nURL=sub/b.txt\n")
        File(root, "Docs/out.url").writeText("[InternetShortcut]\nURL=../Other/secret.txt\n")
        File(root, "Docs/outmissing.url").writeText("[InternetShortcut]\nURL=../Other/nothing.txt\n")
        File(root, "Docs/big.url").writeBytes(ByteArray((Shortcuts.MAX_BYTES + 1).toInt()))
        val p = FileStorageProvider(VolumeInfo("internal", "Internal", VolumeKind.INTERNAL, AccessMethod.FILE, root.path, true, false, false, 100, 50, true, true), root)
        storage = object : StorageSource {
            override fun volumes() = listOf(p.info)
            override fun provider(volumeId: String): StorageProvider? = p.takeIf { volumeId == "internal" }
        }
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
        auth = AuthService(db)
        runBlocking {
            auth.seed()
            auth.saveUser(0, UserInput("ann", "", "pw", true, false, listOf(db.auth().roleBySlug("editor")!!.id), listOf(Scope("path", "internal:Docs"))))
        }
    }

    @After fun tearDown() = db.close()

    private fun id(rel: String) = ItemIds.encode(Location("internal", rel))
    private fun json(s: String) = Json.parseToJsonElement(s)

    private fun run(user: String = "root", pw: String = "root", block: suspend (HttpClient, String) -> Unit) = testApplication {
        application { lanovaModule(env, auth, HostServices(db, storage), MutableStateFlow(false)) }
        val c = createClient {
            install(HttpCookies)
            install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") }
        }
        val login = c.post("/api/auth/login") { contentType(ContentType.Application.Json); setBody("""{"username":"$user","password":"$pw"}""") }
        block(c, json(login.bodyAsText()).jsonObject["csrfToken"]!!.jsonPrimitive.content)
    }

    private suspend fun HttpClient.target(rel: String): Pair<HttpStatusCode, JsonObject> {
        val r = get("/api/files/${id(rel)}/link-target")
        return r.status to json(r.bodyAsText()).jsonObject
    }

    private fun code(o: JsonObject) = o["code"]?.jsonPrimitive?.content

    @Test fun shortcutsResolveInsideTheUsersLocations() = run { c, _ ->
        val (s1, rel) = c.target("Docs/rel.lnk")
        assertEquals(HttpStatusCode.OK, s1)
        assertEquals("lnk", rel["kind"]!!.jsonPrimitive.content)
        assertEquals(id("Docs/sub/b.txt"), rel["target"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, rel["url"])

        val (s2, web) = c.target("Docs/site.url")
        assertEquals(HttpStatusCode.OK, s2)
        assertEquals("url", web["kind"]!!.jsonPrimitive.content)
        assertEquals("https://example.com/a?b=1", web["url"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, web["target"])

        val (s3, file) = c.target("Docs/file.url") // file: URL, percent-decoded, relative to the shortcut
        assertEquals(HttpStatusCode.OK, s3)
        assertEquals("b.txt", file["target"]!!.jsonObject["name"]!!.jsonPrimitive.content)

        assertEquals(HttpStatusCode.BadRequest to "unsupported", c.target("Docs/ftp.url").let { it.first to code(it.second) })
        assertEquals(HttpStatusCode.NotFound to "target_missing", c.target("Docs/missing.desktop").let { it.first to code(it.second) })
        // root may see Other/: the same shortcut resolves for it.
        assertEquals(HttpStatusCode.OK, c.target("Docs/out.url").first)
    }

    @Test fun notShortcutsAreNotLinks() = run { c, _ ->
        for (rel in listOf("Docs/notes.txt", "Docs/garbage.lnk", "Docs/short.lnk", "Docs/app.desktop", "Docs/big.url", "Docs/sub")) {
            val (s, o) = c.target(rel)
            assertEquals(rel, HttpStatusCode.NotFound, s)
            assertEquals(rel, "not_link", code(o))
        }
    }

    @Test fun targetsOutsideAreRefusedWithoutRevealingThem() = run("ann", "pw") { c, _ ->
        // Windows drive paths cannot be on this device; `..` past the volume root leaves it.
        for (rel in listOf("Docs/abs.lnk", "Docs/up.lnk", "Docs/out.url", "Docs/outmissing.url")) {
            val (s, o) = c.target(rel)
            assertEquals(rel, HttpStatusCode.Forbidden, s)
            assertEquals(rel, "outside", code(o))
        }
        assertEquals(HttpStatusCode.OK, c.target("Docs/rel.lnk").first)
        // The LinkInfo drive path cannot be used here; RELATIVE_PATH reaches the folder, and no absolute path is sent.
        val (s, both) = c.target("Docs/both.lnk")
        assertEquals(HttpStatusCode.OK, s)
        assertEquals(id("Docs"), both["target"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals(false, "Users" in both.toString())
    }

    @Test fun parserReadsLinkInfoAndRelativePaths() {
        assertEquals("C:/Users/me/file.txt", Shortcuts.parseLnk(lnkLocal("C:\\Users\\me\\", "file.txt")))
        assertEquals("../x/y.txt", Shortcuts.parseLnk(lnkRelative("..\\x\\y.txt")))
        assertNull(Shortcuts.parseLnk(ByteArray(0)))
        assertNull(Shortcuts.parseLnk(lnkRelative("a").copyOf(0x4D)))
        // A LinkInfo size pointing past the end of the file.
        val bad = lnkLocal("C:\\", "a").also { it[0x4C] = 0x7F; it[0x4D] = 0x7F }
        assertNull(Shortcuts.parseLnk(bad))
    }

    @Test fun shutdownIsUnavailable() = run { c, csrf ->
        val sd = json(c.get("/api/server").bodyAsText()).jsonObject["shutdown"]!!.jsonObject
        assertEquals(false, sd["available"]!!.jsonPrimitive.boolean)
        assertEquals(JsonNull, sd["pending"])
        assertEquals("null", c.get("/api/host/shutdown").bodyAsText())
        val post = c.post("/api/host/shutdown") { header(CSRF_HEADER, csrf); contentType(ContentType.Application.Json); setBody("""{"afterTasks":true}""") }
        assertEquals(HttpStatusCode.Forbidden, post.status)
        assertEquals("forbidden", code(json(post.bodyAsText()).jsonObject))
        assertEquals(HttpStatusCode.NotFound, c.delete("/api/host/shutdown") { header(CSRF_HEADER, csrf) }.status)
    }

    // ── crafted MS-SHLLINK files ──

    private fun header(flags: Int) = ByteArrayOutputStream().apply {
        u32(0x4C)
        write(byteArrayOf(0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xC0.toByte(), 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46))
        u32(flags)
        write(ByteArray(0x4C - 0x18))
    }

    /** HasRelativePath | IsUnicode, with a NAME string first. */
    private fun lnkRelative(path: String): ByteArray = header(0x4 or 0x8 or 0x80).apply {
        counted("Name"); counted(path)
    }.toByteArray()

    /** HasLinkInfo with VolumeIDAndLocalBasePath (ANSI, header size 0x1C). */
    private fun lnkLocal(base: String, suffix: String, relative: String? = null): ByteArray = header(if (relative == null) 0x2 else 0x2 or 0x8 or 0x80).apply {
        val baseBytes = base.toByteArray(Charsets.ISO_8859_1) + 0.toByte()
        val suffixBytes = suffix.toByteArray(Charsets.ISO_8859_1) + 0.toByte()
        val volume = byteArrayOf(0x10, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0x10, 0, 0, 0) // VolumeID, empty label
        val baseOff = 0x1C + volume.size
        val suffixOff = baseOff + baseBytes.size
        u32(suffixOff + suffixBytes.size)
        u32(0x1C); u32(1); u32(0x1C); u32(baseOff); u32(0); u32(suffixOff)
        write(volume); write(baseBytes); write(suffixBytes)
        relative?.let { counted(it) }
    }.toByteArray()

    private fun ByteArrayOutputStream.u32(v: Int) { for (i in 0 until 4) write((v ushr (8 * i)) and 0xFF) }
    private fun ByteArrayOutputStream.counted(s: String) {
        write(s.length and 0xFF); write(s.length ushr 8); write(s.toByteArray(Charsets.UTF_16LE))
    }
}
