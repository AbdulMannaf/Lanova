package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Scope
import com.lanova.host.auth.UserInput
import com.lanova.host.data.LanovaDatabase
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
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.request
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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** Trash, activity, undo and devices against a real directory volume. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class HostApiTest {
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
        File(root, "Docs").mkdirs()
        File(root, "Docs/a.txt").writeText("A")
        File(root, "Other").mkdirs()
        val p = FileStorageProvider(VolumeInfo("internal", "Internal", VolumeKind.INTERNAL, AccessMethod.FILE, root.path, true, false, false, 100, 50, true, true), root)
        storage = object : StorageSource {
            override fun volumes() = listOf(p.info)
            override fun provider(volumeId: String): StorageProvider? = p.takeIf { volumeId == "internal" }
        }
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
        auth = AuthService(db)
        runBlocking {
            auth.seed()
            auth.saveUser(0, UserInput("bob", "Bob", "pw", true, false, listOf(db.auth().roleBySlug("editor")!!.id), listOf(Scope("all"))))
        }
    }

    @After fun tearDown() = db.close()

    private fun id(rel: String) = ItemIds.encode(Location("internal", rel))
    private fun json(s: String) = Json.parseToJsonElement(s)

    private class Session(val c: HttpClient, val csrf: String)

    private suspend fun ApplicationTestBuilder.login(user: String, pw: String, ua: String = "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0"): Session {
        val c = createClient {
            install(HttpCookies)
            install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468"); header(HttpHeaders.UserAgent, ua) }
        }
        val r = c.post("/api/auth/login") { contentType(ContentType.Application.Json); setBody("""{"username":"$user","password":"$pw"}""") }
        return Session(c, json(r.bodyAsText()).jsonObject["csrfToken"]?.jsonPrimitive?.content ?: "")
    }

    private suspend fun Session.send(path: String, body: String = "{}", patch: Boolean = false): HttpResponse {
        val b: io.ktor.client.request.HttpRequestBuilder.() -> Unit = { header(CSRF_HEADER, csrf); contentType(ContentType.Application.Json); setBody(body) }
        return if (patch) c.patch(path, b) else c.post(path, b)
    }

    private suspend fun Session.mine(): List<JsonObject> = json(c.get("/api/activity/mine").bodyAsText()).jsonArray.map { it.jsonObject }

    private fun run(block: suspend ApplicationTestBuilder.() -> Unit) = testApplication {
        application { lanovaModule(env, auth, HostServices(db, storage), MutableStateFlow(false)) }
        block()
    }

    @Test fun activityAndUndoChain() = run {
        val s = login("bob", "pw")
        // rename → undo renames back
        s.send("/api/files/${id("Docs/a.txt")}", """{"name":"b.txt"}""", patch = true)
        var top = s.mine().first()
        assertEquals("rename", top["type"]!!.jsonPrimitive.content)
        assertEquals("a.txt", top["details"]!!.jsonObject["from"]!!.jsonPrimitive.content)
        assertTrue(top["undo"]!!.jsonObject["available"]!!.jsonPrimitive.boolean)
        assertTrue(top["device"]!!.jsonPrimitive.content.contains("Chrome on Windows"))
        assertEquals(HttpStatusCode.NoContent, s.send("/api/activity/${top["id"]!!.jsonPrimitive.content}/undo").status)
        assertTrue(File(root, "Docs/a.txt").exists())
        val undone = s.mine().first { it["type"]!!.jsonPrimitive.content == "rename" && it["details"]?.jsonObject?.get("undone") != null }
        assertEquals("already_undone", undone["undo"]!!.jsonObject["reason"]!!.jsonPrimitive.content)
        val again = s.send("/api/activity/${undone["id"]!!.jsonPrimitive.content}/undo")
        assertEquals(HttpStatusCode.Conflict, again.status)
        assertTrue(again.bodyAsText().contains("\"reason\":\"already_undone\""))

        // move → undo moves back
        s.send("/api/files/move", """{"itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Other")}"}""")
        assertTrue(File(root, "Other/a.txt").exists())
        top = s.mine().first()
        assertEquals("move", top["type"]!!.jsonPrimitive.content)
        s.send("/api/activity/${top["id"]!!.jsonPrimitive.content}/undo")
        assertTrue(File(root, "Docs/a.txt").exists() && !File(root, "Other/a.txt").exists())

        // trash → undo restores
        s.send("/api/files/delete", """{"ids":["${id("Docs/a.txt")}"]}""")
        assertFalse(File(root, "Docs/a.txt").exists())
        top = s.mine().first()
        assertEquals("trash", top["type"]!!.jsonPrimitive.content)
        s.send("/api/activity/${top["id"]!!.jsonPrimitive.content}/undo")
        assertTrue(File(root, "Docs/a.txt").exists())

        // new folder → undo only while empty
        s.send("/api/folders", """{"name":"New","parentId":"${id("Docs")}"}""")
        File(root, "Docs/New/x.txt").writeText("x")
        top = s.mine().first()
        assertEquals("changed", top["undo"]!!.jsonObject["reason"]!!.jsonPrimitive.content)
        File(root, "Docs/New/x.txt").delete()
        s.send("/api/activity/${s.mine().first()["id"]!!.jsonPrimitive.content}/undo")
        assertFalse(File(root, "Docs/New").exists())

        // download and restore are irreversible; recent files come from the history
        s.c.get("/api/files/download?ids=${id("Docs/a.txt")}")
        assertEquals("irreversible", s.mine().first()["undo"]!!.jsonObject["reason"]!!.jsonPrimitive.content)
        val recent = json(s.c.get("/api/files/recent").bodyAsText()).jsonArray.map { it.jsonObject["name"]!!.jsonPrimitive.content }
        assertEquals(listOf("a.txt"), recent)
    }

    @Test fun replaceGoesToTrashAndOwnersAreSeparate() = run {
        File(root, "Other/a.txt").writeText("old")
        val bob = login("bob", "pw")
        assertEquals(HttpStatusCode.NoContent, bob.send("/api/files/move", """{"itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Other")}","resolution":"replace"}""").status)
        assertEquals("A", File(root, "Other/a.txt").readText())
        val bobTrash = json(bob.c.get("/api/trash").bodyAsText()).jsonArray
        assertEquals(1, bobTrash.size) // the replaced file is recoverable

        val root = login("root", "root")
        assertEquals(1, json(root.c.get("/api/trash").bodyAsText()).jsonArray.size) // root sees everyone's trash
        val emptied = root.c.request("/api/trash") { method = io.ktor.http.HttpMethod.Delete; header(CSRF_HEADER, root.csrf) }
        assertEquals("1", emptied.bodyAsText())
        assertEquals("[]", bob.c.get("/api/trash").bodyAsText())
        // Bob (editor) cannot empty the trash: no permanent-delete permission.
        val denied = bob.c.request("/api/trash") { method = io.ktor.http.HttpMethod.Delete; header(CSRF_HEADER, bob.csrf) }
        assertEquals(HttpStatusCode.Forbidden, denied.status)
    }

    @Test fun devicesDisconnectAndBlock() = run {
        val admin = login("root", "root")
        val phone = login("bob", "pw", ua = "Mozilla/5.0 (Linux; Android 14) Mobile Chrome/130.0")
        val list = json(admin.c.get("/api/devices").bodyAsText()).jsonArray.map { it.jsonObject }
        assertEquals(2, list.size)
        val bobDev = list.first { it["user"]!!.jsonPrimitive.content == "bob" }
        assertEquals("phone", bobDev["kind"]!!.jsonPrimitive.content)
        assertEquals("android", bobDev["osFamily"]!!.jsonPrimitive.content)
        assertTrue(list.first { it["user"]!!.jsonPrimitive.content == "root" }["isCurrent"]!!.jsonPrimitive.boolean)
        // Bob only sees his own devices.
        assertEquals(1, json(phone.c.get("/api/devices").bodyAsText()).jsonArray.size)

        assertEquals(HttpStatusCode.NoContent, admin.send("/api/devices/${bobDev["id"]!!.jsonPrimitive.content}/disconnect").status)
        assertEquals(HttpStatusCode.Unauthorized, phone.c.get("/api/auth/me").status)
        // Both test clients share one address, so blocking it is refused as a self-block.
        val again = login("bob", "pw")
        val bobDev2 = json(admin.c.get("/api/devices").bodyAsText()).jsonArray.map { it.jsonObject }.first { it["user"]!!.jsonPrimitive.content == "bob" }
        assertTrue(admin.send("/api/devices/${bobDev2["id"]!!.jsonPrimitive.content}/block").bodyAsText().contains("self_block"))
        assertEquals(HttpStatusCode.Forbidden, again.send("/api/devices/${bobDev2["id"]!!.jsonPrimitive.content}/block").status) // needs devices.manage
        runBlocking { db.history().block(com.lanova.host.data.BlockedIpEntity("192.0.2.1", 1)) }
        assertEquals(HttpStatusCode.OK, again.c.get("/api/auth/me").status) // other addresses are unaffected
        assertEquals(HttpStatusCode.NotImplemented, admin.send("/api/devices/${bobDev2["id"]!!.jsonPrimitive.content}", """{"accessLevel":"read-only"}""", patch = true).status)
        assertEquals("[]", admin.c.get("/api/shares").bodyAsText())
        assertEquals(HttpStatusCode.NotImplemented, admin.send("/api/shares", """{"itemId":"x"}""").status)
    }

    @Test fun signInsAreRecordedWithoutSecrets() = run {
        login("root", "nope")
        login("root", "root")
        val events = runBlocking { db.history().allEvents(10) }
        assertEquals(listOf("auth.login", "auth.failed"), events.map { it.type })
        assertFalse(events.any { "nope" in it.details || "root\"" in it.details && it.type == "auth.failed" && "password" in it.details })
        assertFalse(events.any { "csrf" in it.details.lowercase() || "token" in it.details.lowercase() })
    }
}
