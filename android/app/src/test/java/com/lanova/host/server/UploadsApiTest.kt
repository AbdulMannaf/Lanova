package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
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
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.server.testing.ApplicationTestBuilder
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** Chunked uploads end to end (docs/API.md "Chunked uploads"). */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class UploadsApiTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var db: LanovaDatabase
    private lateinit var auth: AuthService
    private lateinit var root: File
    private lateinit var staging: File
    private lateinit var storage: StorageSource
    private var free = 1L shl 40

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
        staging = tmp.newFolder("staging")
        File(root, "big.bin").writeText("existing")
        val info = VolumeInfo("internal", "Internal shared storage", VolumeKind.INTERNAL, AccessMethod.FILE, root.path, true, false, false, 1000, 500, true, true)
        val p = FileStorageProvider(info, root)
        storage = object : StorageSource {
            override fun volumes() = listOf(p.info)
            override fun provider(volumeId: String): StorageProvider? = p.takeIf { volumeId == "internal" }
        }
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
        auth = AuthService(db)
        runBlocking { auth.seed() }
    }

    @After fun tearDown() = db.close()

    private fun json(s: String) = Json.parseToJsonElement(s).jsonObject
    private val dir get() = ItemIds.encode(Location("internal", ""))

    private fun run(block: suspend ApplicationTestBuilder.(HttpClient, String) -> Unit) = testApplication {
        val host = HostServices(db, storage, freeSpace = { free }, uploadStaging = staging, stagingFree = { 1L shl 40 })
        application { lanovaModule(env, auth, host, MutableStateFlow(false)) }
        val c = createClient {
            install(HttpCookies)
            install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") }
        }
        val login = c.post("/api/auth/login") { contentType(ContentType.Application.Json); setBody("""{"username":"root","password":"root"}""") }
        block(c, json(login.bodyAsText())["csrfToken"]!!.jsonPrimitive.content)
    }

    private suspend fun HttpClient.create(csrf: String, files: String) = post("/api/uploads") {
        header(CSRF_HEADER, csrf); contentType(ContentType.Application.Json); setBody("""{"parentId":"$dir","files":$files}""")
    }

    private suspend fun HttpClient.chunk(csrf: String, id: String, offset: Long, bytes: ByteArray) = put("/api/uploads/$id?offset=$offset") {
        header(CSRF_HEADER, csrf); contentType(ContentType.Application.OctetStream); setBody(bytes)
    }

    private suspend fun HttpClient.waitDone(id: String): JsonObject {
        repeat(200) {
            val s = json(get("/api/uploads/$id").bodyAsText())
            if (s["state"]!!.jsonPrimitive.content != "finalizing") return s
            delay(25)
        }
        error("finalization did not finish")
    }

    @Test fun chunkedUploadFinalizesIntoPlace() = run { c, csrf ->
        val data = ByteArray(9 * 1024 * 1024) { (it % 251).toByte() }
        val res = c.create(csrf, """[{"name":"big.bin","size":${data.size}},{"name":"sub/empty.txt","size":0}]""")
        assertEquals(HttpStatusCode.Created, res.status)
        val body = json(res.bodyAsText())
        assertEquals(8 * 1024 * 1024L, body["chunkSize"]!!.jsonPrimitive.long)
        val (big, empty) = body["uploads"]!!.jsonArray.map { it.jsonObject["id"]!!.jsonPrimitive.content }

        assertEquals(HttpStatusCode.OK, c.chunk(csrf, big, 0, data.copyOfRange(0, 8 * 1024 * 1024)).status)
        // Nothing is visible in the folder while staging, and an incomplete upload cannot finish.
        assertEquals(listOf("big.bin"), root.list()!!.toList())
        assertEquals(HttpStatusCode.Conflict, c.post("/api/uploads/$big/complete") { header(CSRF_HEADER, csrf) }.status)
        val wrong = c.chunk(csrf, big, 0, ByteArray(10))
        assertEquals(HttpStatusCode.Conflict, wrong.status)
        assertEquals(8 * 1024 * 1024L, json(wrong.bodyAsText())["received"]!!.jsonPrimitive.long)
        assertEquals(HttpStatusCode.OK, c.chunk(csrf, big, 8L * 1024 * 1024, data.copyOfRange(8 * 1024 * 1024, data.size)).status)

        c.post("/api/uploads/$big/complete") { header(CSRF_HEADER, csrf) }
        val done = c.waitDone(big)
        assertEquals("done", done["state"]!!.jsonPrimitive.content)
        assertEquals(data.size.toLong(), done["finalized"]!!.jsonPrimitive.long)
        assertEquals("big (2).bin", done["item"]!!.jsonObject["name"]!!.jsonPrimitive.content)
        assertArrayEquals(data, File(root, "big (2).bin").readBytes())

        c.post("/api/uploads/$empty/complete") { header(CSRF_HEADER, csrf) }
        assertEquals("done", c.waitDone(empty)["state"]!!.jsonPrimitive.content)
        assertEquals(0L, File(root, "sub/empty.txt").length())
        assertTrue(staging.list()!!.isEmpty())
    }

    @Test fun replaceMovesTheOldFileToTrashAndHashWorks() = run { c, csrf ->
        // Hash of the existing file ("existing").
        val bigId = ItemIds.encode(Location("internal", "big.bin"))
        val h = json(c.get("/api/files/$bigId/hash").bodyAsText())
        assertEquals("afafb16ac47b9b3da9825787ce354896fce376ae6cb1b5a157fa682a122011a1", h["sha256"]!!.jsonPrimitive.content)
        assertEquals(8L, h["size"]!!.jsonPrimitive.long)
        File(root, "d").mkdir()
        assertEquals(HttpStatusCode.BadRequest, c.get("/api/files/${ItemIds.encode(Location("internal", "d"))}/hash").status)

        val id = json(c.create(csrf, """[{"name":"big.bin","size":3,"replace":true}]""").bodyAsText())["uploads"]!!.jsonArray[0].jsonObject["id"]!!.jsonPrimitive.content
        c.chunk(csrf, id, 0, "new".toByteArray())
        c.post("/api/uploads/$id/complete") { header(CSRF_HEADER, csrf) }
        val done = c.waitDone(id)
        assertEquals("done", done["state"]!!.jsonPrimitive.content)
        assertEquals("big.bin", done["item"]!!.jsonObject["name"]!!.jsonPrimitive.content)
        assertEquals("new", File(root, "big.bin").readText())
        assertTrue(c.get("/api/trash").bodyAsText().contains("big.bin"))
    }

    @Test fun spaceAndCancel() = run { c, csrf ->
        free = 1000
        val res = c.create(csrf, """[{"name":"a","size":600},{"name":"b","size":600}]""")
        assertEquals(HttpStatusCode(507, "Insufficient Storage"), res.status)
        val err = json(res.bodyAsText())
        assertEquals("insufficient_storage", err["code"]!!.jsonPrimitive.content)
        assertEquals(1200L, err["requiredBytes"]!!.jsonPrimitive.long)
        assertEquals(1000L, err["availableBytes"]!!.jsonPrimitive.long)

        val id = json(c.create(csrf, """[{"name":"a","size":600}]""").bodyAsText())["uploads"]!!.jsonArray[0].jsonObject["id"]!!.jsonPrimitive.content
        assertEquals(507, c.create(csrf, """[{"name":"b","size":600}]""").status.value) // reserved by the open session
        c.chunk(csrf, id, 0, ByteArray(100))
        assertEquals(1, staging.list()!!.size)
        assertEquals(HttpStatusCode.NoContent, c.delete("/api/uploads/$id") { header(CSRF_HEADER, csrf) }.status)
        assertTrue(staging.list()!!.isEmpty())
        assertEquals(HttpStatusCode.NotFound, c.get("/api/uploads/$id").status)
        // A rejected chunk still gets its answer.
        assertEquals(HttpStatusCode.NotFound, c.chunk(csrf, id, 0, ByteArray(1024 * 1024)).status)
        assertEquals(HttpStatusCode.BadRequest, c.create(csrf, """[{"name":"../x","size":1}]""").status)
    }
}
