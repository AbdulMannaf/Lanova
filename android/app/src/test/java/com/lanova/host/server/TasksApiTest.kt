package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Scope
import com.lanova.host.auth.UserInput
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.files.Archives
import com.lanova.host.files.CancelledOpException
import com.lanova.host.files.FileOpException
import com.lanova.host.files.Tasks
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
import io.ktor.client.statement.HttpResponse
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
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.After
import org.junit.Assert.assertArrayEquals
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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.util.zip.GZIPOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/** Background tasks (docs/API.md "Background tasks") end to end over real directories. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class TasksApiTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var db: LanovaDatabase
    private lateinit var auth: AuthService
    private lateinit var root: File
    private lateinit var other: File
    private lateinit var storage: StorageSource
    /** Milliseconds each write on the "other" volume sleeps (to cancel mid-copy). */
    @Volatile private var slowMs = 0L
    private var free: Long = Long.MAX_VALUE

    private val env = object : HostEnvironment {
        override val version = "1.0.0"
        override val hostName = "Phone"
        override val platformLabel = "Android 15"
        override fun startedAt() = "2026-11-29T10:00:00Z"
        override fun addresses() = emptyList<ServerAddress>()
        override fun webAsset(path: String): ByteArray? = null
    }

    /** Delegates to a real directory; writes can be slowed down. */
    private inner class SlowProvider(private val d: StorageProvider) : StorageProvider by d {
        override fun writeNew(parentRel: String, name: String, modifiedAt: Long?, body: (OutputStream) -> Unit) =
            d.writeNew(parentRel, name, modifiedAt) { out ->
                body(object : OutputStream() {
                    override fun write(b: Int) = out.write(b)
                    override fun write(b: ByteArray, off: Int, len: Int) {
                        if (slowMs > 0) Thread.sleep(slowMs)
                        out.write(b, off, len)
                    }
                })
            }
    }

    @Before fun setUp() {
        root = tmp.newFolder("internal")
        File(root, "Docs/Sub").mkdirs()
        File(root, "Docs/a.txt").writeText("hello")
        File(root, "Docs/Sub/b.bin").writeBytes(ByteArray(3000) { it.toByte() })
        File(root, "Dest").mkdirs()
        other = tmp.newFolder("other")
        fun info(id: String, path: File) =
            VolumeInfo(id, id, VolumeKind.INTERNAL, AccessMethod.FILE, path.path, true, false, false, 1000, 500, true, true)
        val providers = mapOf(
            "internal" to FileStorageProvider(info("internal", root), root),
            "other" to SlowProvider(FileStorageProvider(info("other", other), other)),
        )
        storage = object : StorageSource {
            override fun volumes() = providers.values.map { it.info }
            override fun provider(volumeId: String): StorageProvider? = providers[volumeId]
        }
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
        auth = AuthService(db)
        runBlocking {
            auth.seed()
            val viewer = db.auth().roleBySlug("viewer")!!.id
            val admin = db.auth().roleBySlug("administrator")!!.id
            auth.saveUser(0, UserInput("viewer", "", "pw", true, false, listOf(viewer), listOf(Scope("all"))))
            auth.saveUser(0, UserInput("admin2", "", "pw", true, false, listOf(admin), listOf(Scope("all"))))
        }
    }

    @After fun tearDown() = db.close()

    private fun id(rel: String, vol: String = "internal") = ItemIds.encode(Location(vol, rel))
    private fun json(s: String) = Json.parseToJsonElement(s).jsonObject

    private class Session(val c: HttpClient, val csrf: String)

    private fun run(block: suspend ApplicationTestBuilder.(suspend (String, String) -> Session) -> Unit) = testApplication {
        val host = HostServices(db, storage, freeSpace = { free })
        application { lanovaModule(env, auth, host, MutableStateFlow(false)) }
        block { user, pw ->
            val c = createClient {
                install(HttpCookies)
                install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") }
            }
            val login = c.post("/api/auth/login") { contentType(ContentType.Application.Json); setBody("""{"username":"$user","password":"$pw"}""") }
            Session(c, json(login.bodyAsText())["csrfToken"]!!.jsonPrimitive.content)
        }
        host.tasks.stop()
    }

    private suspend fun Session.post(path: String, body: String): HttpResponse =
        c.post(path) { header(CSRF_HEADER, csrf); contentType(ContentType.Application.Json); setBody(body) }

    private suspend fun Session.start(body: String): JsonObject {
        val r = post("/api/tasks", body)
        assertEquals(r.bodyAsText(), HttpStatusCode.Accepted, r.status)
        return json(r.bodyAsText())
    }

    private suspend fun Session.await(id: String): JsonObject {
        repeat(500) {
            val t = json(c.get("/api/tasks/$id").bodyAsText())
            if (t.s("status") !in setOf("queued", "running")) return t
            delay(20)
        }
        throw AssertionError("task did not finish")
    }

    private fun JsonObject.s(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun JsonObject.n(k: String) = this[k]!!.jsonPrimitive.long
    private fun JsonObject.results() = this["resultIds"]!!.jsonArray.map { it.jsonPrimitive.content }

    @Test fun copyAcrossVolumesReportsBytes() = run { login ->
        val s = login("root", "root")
        val t = s.start("""{"type":"copy","itemIds":["${id("Docs")}"],"destinationFolderId":"${id("", "other")}"}""")
        assertEquals("bytes", t.s("unit"))
        assertEquals("Docs", t.s("name"))
        val done = s.await(t.s("id")!!)
        assertEquals("done", done.s("status"))
        assertEquals(3005L, done.n("total"))
        assertEquals(3005L, done.n("processed"))
        assertEquals(null, done.s("error"))
        assertTrue(done["errorCode"] is kotlinx.serialization.json.JsonNull)
        assertEquals(listOf(id("Docs", "other")), done.results())
        assertArrayEquals(File(root, "Docs/Sub/b.bin").readBytes(), File(other, "Docs/Sub/b.bin").readBytes())
        assertTrue(File(root, "Docs/a.txt").exists())
        // Recorded like the synchronous copy.
        val acts = Json.parseToJsonElement(s.c.get("/api/activity/mine").bodyAsText()).jsonArray.map { it.jsonObject.s("type") }
        assertTrue(acts.toString(), "copy" in acts)
        // Newest first; the list only shows the caller's own tasks.
        val t2 = s.start("""{"type":"copy","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Dest")}"}""")
        s.await(t2.s("id")!!)
        val list = Json.parseToJsonElement(s.c.get("/api/tasks").bodyAsText()).jsonArray.map { it.jsonObject.s("id") }
        assertEquals(listOf(t2.s("id"), t.s("id")), list)
        val other = login("admin2", "pw")
        assertEquals("[]", other.c.get("/api/tasks").bodyAsText())
    }

    @Test fun moveWithinVolumeCountsItems() = run { login ->
        val s = login("root", "root")
        val t = s.start("""{"type":"move","itemIds":["${id("Docs/a.txt")}","${id("Docs/Sub")}"],"destinationFolderId":"${id("Dest")}"}""")
        assertEquals("items", t.s("unit"))
        assertEquals("2 items", t.s("name"))
        val done = s.await(t.s("id")!!)
        assertEquals("done", done.s("status"))
        assertEquals(2L, done.n("total"))
        assertEquals(2L, done.n("processed"))
        assertTrue(File(root, "Dest/a.txt").exists() && File(root, "Dest/Sub/b.bin").exists())
        assertFalse(File(root, "Docs/a.txt").exists())
        assertEquals(setOf(id("Dest/a.txt"), id("Dest/Sub")), done.results().toSet())
        // Move across volumes is counted in bytes.
        val x = s.start("""{"type":"move","itemIds":["${id("Dest/Sub")}"],"destinationFolderId":"${id("", "other")}"}""")
        assertEquals("bytes", x.s("unit"))
        val xd = s.await(x.s("id")!!)
        assertEquals(3000L, xd.n("processed"))
        assertTrue(File(other, "Sub/b.bin").exists() && !File(root, "Dest/Sub").exists())
    }

    @Test fun conflictsAndBadRequests() = run { login ->
        val s = login("root", "root")
        File(root, "Dest/a.txt").writeText("old")
        val r = s.post("/api/tasks", """{"type":"copy","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Dest")}"}""")
        assertEquals(HttpStatusCode.Conflict, r.status)
        assertTrue(r.bodyAsText().contains("conflicts"))
        // keepBoth resolves it.
        val k = s.start("""{"type":"copy","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Dest")}","resolution":"keepBoth"}""")
        assertEquals(listOf(id("Dest/a (2).txt")), s.await(k.s("id")!!).results())
        assertEquals(HttpStatusCode.BadRequest, s.post("/api/tasks", """{"type":"nope"}""").status)
        assertEquals(HttpStatusCode.BadRequest, s.post("/api/tasks", """{"type":"copy","itemIds":[]}""").status)
        assertEquals(HttpStatusCode.NotFound, s.post("/api/tasks", """{"type":"trash","ids":["${id("missing")}"]}""").status)
        val u = s.post("/api/tasks", """{"type":"extract","itemId":"${id("Docs/a.txt")}"}""")
        assertEquals(HttpStatusCode.BadRequest, u.status)
        assertTrue(u.bodyAsText().contains("unsupported_archive"))
        // A conflict that appears while the task runs ends it with errorCode "conflict".
        assertEquals("conflict", Tasks.errorCode(FileOpException(409, "exists", "x")))
        assertEquals("cancelled", Tasks.errorCode(CancelledOpException()))
        assertEquals("no_space", Tasks.errorCode(java.io.IOException("write failed: ENOSPC (No space left on device)")))
        assertEquals("internal", Tasks.errorCode(IllegalStateException()))
    }

    @Test fun trashDeleteAndEmptyTrash() = run { login ->
        val s = login("root", "root")
        val t = s.start("""{"type":"trash","ids":["${id("Docs/a.txt")}","${id("Docs/Sub")}"]}""")
        val done = s.await(t.s("id")!!)
        assertEquals("done", done.s("status"))
        assertEquals("items", done.s("unit"))
        assertEquals(2L, done.n("processed"))
        assertEquals(emptyList<String>(), done.results())
        assertFalse(File(root, "Docs/a.txt").exists())
        val trash = Json.parseToJsonElement(s.c.get("/api/trash").bodyAsText()).jsonArray.map { it.jsonObject.s("id")!! }
        assertEquals(2, trash.size)
        // delete accepts trash ids
        val d = s.await(s.start("""{"type":"delete","ids":["${trash[0]}"]}""").s("id")!!)
        assertEquals(1L, d.n("processed"))
        assertEquals(1, Json.parseToJsonElement(s.c.get("/api/trash").bodyAsText()).jsonArray.size)
        val e = s.await(s.start("""{"type":"emptyTrash"}""").s("id")!!)
        assertEquals("done", e.s("status"))
        assertEquals(1L, e.n("total"))
        assertEquals("[]", s.c.get("/api/trash").bodyAsText())
        // permanent delete of a live item
        File(root, "Docs/c.txt").writeText("c")
        s.await(s.start("""{"type":"delete","ids":["${id("Docs/c.txt")}"]}""").s("id")!!)
        assertFalse(File(root, "Docs/c.txt").exists())
    }

    @Test fun permissionsAndOwnership() = run { login ->
        val v = login("viewer", "pw")
        for (body in listOf(
            """{"type":"copy","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Dest")}"}""",
            """{"type":"move","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Dest")}"}""",
            """{"type":"trash","ids":["${id("Docs/a.txt")}"]}""",
            """{"type":"delete","ids":["${id("Docs/a.txt")}"]}""",
            """{"type":"emptyTrash"}""",
            """{"type":"extract","itemId":"${id("Docs/a.zip")}"}""",
            """{"type":"compress","itemIds":["${id("Docs")}"],"name":"x"}""",
        )) {
            val r = v.post("/api/tasks", body)
            assertEquals(body, HttpStatusCode.Forbidden, r.status)
        }
        val s = login("root", "root")
        val t = s.start("""{"type":"copy","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Dest")}"}""")
        val tid = t.s("id")!!
        s.await(tid)
        val o = login("admin2", "pw")
        assertEquals(HttpStatusCode.NotFound, o.c.get("/api/tasks/$tid").status)
        assertEquals(HttpStatusCode.NotFound, o.post("/api/tasks/$tid/cancel", "").status)
        assertEquals(HttpStatusCode.NotFound, o.c.delete("/api/tasks/$tid") { header(CSRF_HEADER, o.csrf) }.status)
        // Finished: cancel is 409, delete removes it.
        val r = s.post("/api/tasks/$tid/cancel", "")
        assertEquals(HttpStatusCode.Conflict, r.status)
        assertTrue(r.bodyAsText().contains("invalid_state"))
        assertEquals(HttpStatusCode.NoContent, s.c.delete("/api/tasks/$tid") { header(CSRF_HEADER, s.csrf) }.status)
        assertEquals(HttpStatusCode.NotFound, s.c.get("/api/tasks/$tid").status)
    }

    @Test fun cancelMidCopyRemovesThePartialFile() = run { login ->
        val s = login("root", "root")
        File(root, "big.bin").writeBytes(ByteArray(12 * 1024 * 1024))
        slowMs = 150
        val t = s.start("""{"type":"copy","itemIds":["${id("big.bin")}"],"destinationFolderId":"${id("", "other")}"}""")
        val tid = t.s("id")!!
        var waited = 0
        while (json(s.c.get("/api/tasks/$tid").bodyAsText()).n("processed") == 0L && waited++ < 300) delay(20)
        val c = json(s.post("/api/tasks/$tid/cancel", "").bodyAsText())
        val end = s.await(tid)
        assertEquals("cancelled", end.s("status"))
        assertTrue(end["errorCode"] is kotlinx.serialization.json.JsonNull) // like the desktop host: a cancel is not an error
        assertTrue(end.n("processed") in 1 until 12L * 1024 * 1024)
        assertEquals(emptyList<String>(), end.results())
        assertTrue(c.s("status") in setOf("running", "cancelled"))
        assertEquals(emptyList<String>(), other.list()!!.toList()) // neither the file nor a temporary part
        slowMs = 0
    }

    @Test fun twoRunAtOnceAndQueuedCancel() = run { login ->
        val s = login("root", "root")
        File(root, "big.bin").writeBytes(ByteArray(4 * 1024 * 1024))
        slowMs = 200
        val body = """{"type":"copy","itemIds":["${id("big.bin")}"],"destinationFolderId":"${id("", "other")}","resolution":"keepBoth"}"""
        val a = s.start(body).s("id")!!
        val b = s.start(body).s("id")!!
        val q = s.start(body).s("id")!!
        delay(300)
        assertEquals("queued", json(s.c.get("/api/tasks/$q").bodyAsText()).s("status"))
        assertEquals("cancelled", json(s.post("/api/tasks/$q/cancel", "").bodyAsText()).s("status"))
        assertEquals(HttpStatusCode.NoContent, s.c.delete("/api/tasks/$a") { header(CSRF_HEADER, s.csrf) }.status)
        s.post("/api/tasks/$b/cancel", "")
        s.await(b)
        slowMs = 0
    }

    // ── archives ──

    private fun zipBytes(entries: List<Pair<String, ByteArray?>>): ByteArray {
        val bo = ByteArrayOutputStream()
        ZipOutputStream(bo, Charsets.UTF_8).use { z ->
            for ((n, data) in entries) {
                z.putNextEntry(ZipEntry(n))
                data?.let { z.write(it) }
                z.closeEntry()
            }
        }
        return bo.toByteArray()
    }

    /** Marks [name] in the central directory as a Unix symbolic link (made by Unix, mode 0120777). */
    private fun markZipLink(zip: ByteArray, name: String): ByteArray {
        val n = name.toByteArray()
        for (i in 0 until zip.size - 46) {
            if (zip[i] == 0x50.toByte() && zip[i + 1] == 0x4b.toByte() && zip[i + 2] == 1.toByte() && zip[i + 3] == 2.toByte()) {
                val len = (zip[i + 28].toInt() and 0xff) or ((zip[i + 29].toInt() and 0xff) shl 8)
                if (len == n.size && zip.copyOfRange(i + 46, i + 46 + len).contentEquals(n)) {
                    zip[i + 5] = 3
                    val mode = 0xA1FF // S_IFLNK | 0777
                    zip[i + 40] = (mode and 0xff).toByte()
                    zip[i + 41] = (mode shr 8).toByte()
                }
            }
        }
        return zip
    }

    private fun tarHeader(name: String, size: Long, type: Char, link: String = ""): ByteArray {
        val h = ByteArray(512)
        fun put(s: String, off: Int) = s.toByteArray().copyInto(h, off)
        put(name, 0)
        put("0000644\u0000", 100); put("0000000\u0000", 108); put("0000000\u0000", 116)
        put(String.format("%011o\u0000", size), 124)
        put(String.format("%011o\u0000", 1_700_000_000L), 136)
        put("        ", 148)
        h[156] = type.code.toByte()
        put(link, 157)
        put("ustar\u000000", 257)
        val sum = h.sumOf { it.toInt() and 0xff }
        put(String.format("%06o\u0000 ", sum), 148)
        return h
    }

    private fun tarGz(entries: List<Triple<String, Char, ByteArray>>, link: String = "/etc/passwd"): ByteArray {
        val bo = ByteArrayOutputStream()
        GZIPOutputStream(bo).use { g ->
            for ((name, type, data) in entries) {
                g.write(tarHeader(name, if (type == '2') 0 else data.size.toLong(), type, if (type == '2') link else ""))
                if (type != '2') {
                    g.write(data)
                    g.write(ByteArray(((512 - data.size % 512) % 512)))
                }
            }
            g.write(ByteArray(1024))
        }
        return bo.toByteArray()
    }

    @Test fun extractZip() = run { login ->
        val s = login("root", "root")
        val zip = markZipLink(
            zipBytes(listOf("dir/" to null, "dir/x.txt" to "xx".toByteArray(), "ü.txt" to "u".toByteArray(), "link" to "/etc/passwd".toByteArray())),
            "link",
        )
        File(root, "Docs/pack.zip").writeBytes(zip)
        File(root, "Docs/pack").mkdirs() // the folder name is made unique
        val t = s.start("""{"type":"extract","itemId":"${id("Docs/pack.zip")}"}""")
        assertEquals("pack.zip", t.s("name"))
        val done = s.await(t.s("id")!!)
        assertEquals(done.toString(), "done", done.s("status"))
        assertEquals(listOf(id("Docs/pack (2)")), done.results())
        assertEquals(3L, done.n("total"))
        assertEquals(3L, done.n("processed"))
        assertEquals("xx", File(root, "Docs/pack (2)/dir/x.txt").readText())
        assertEquals("u", File(root, "Docs/pack (2)/ü.txt").readText())
        assertFalse(File(root, "Docs/pack (2)/link").exists()) // links are skipped
    }

    @Test fun extractWithChosenNameAndRenameResolution() = run { login ->
        val s = login("root", "root")
        File(root, "Docs/pack.zip").writeBytes(zipBytes(listOf("x.txt" to "xx".toByteArray())))
        val bad = s.post("/api/tasks", """{"type":"extract","itemId":"${id("Docs/pack.zip")}","name":"a/b"}""")
        assertEquals(HttpStatusCode.BadRequest, bad.status)
        assertTrue(bad.bodyAsText().contains("invalid_name"))
        val taken = s.post("/api/tasks", """{"type":"extract","itemId":"${id("Docs/pack.zip")}","name":"Sub"}""")
        assertEquals(HttpStatusCode.Conflict, taken.status)
        val c = json(taken.bodyAsText())["conflicts"]!!.jsonArray.single().jsonObject
        assertEquals(id("Docs/pack.zip"), c.s("itemId"))
        assertEquals(id("Docs/Sub"), c.s("existingId"))
        val done = s.await(s.start("""{"type":"extract","itemId":"${id("Docs/pack.zip")}","name":"Unpacked"}""").s("id")!!)
        assertEquals(listOf(id("Docs/Unpacked")), done.results())
        assertEquals("xx", File(root, "Docs/Unpacked/x.txt").readText())

        // Copy task with chosen names.
        val r = s.start("""{"type":"copy","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Docs")}","resolution":"rename","names":{"${id("Docs/a.txt")}":"c.txt"}}""")
        assertEquals(listOf(id("Docs/c.txt")), s.await(r.s("id")!!).results())
        assertEquals("hello", File(root, "Docs/c.txt").readText())
        val clash = s.post("/api/tasks", """{"type":"move","itemIds":["${id("Docs/a.txt")}"],"destinationFolderId":"${id("Docs")}","resolution":"rename","names":{"${id("Docs/a.txt")}":"c.txt"}}""")
        assertEquals(HttpStatusCode.Conflict, clash.status)
    }

    @Test fun extractRefusesUnsafeZipEntries() = run { login ->
        val s = login("root", "root")
        for ((i, bad) in listOf("../evil.txt", "/abs.txt", "C:/win.txt", "a/../../evil.txt", "a\\..\\..\\evil.txt").withIndex()) {
            File(root, "Docs/bad$i.zip").writeBytes(zipBytes(listOf("ok.txt" to "1".toByteArray(), bad to "x".toByteArray())))
            val done = s.await(s.start("""{"type":"extract","itemId":"${id("Docs/bad$i.zip")}"}""").s("id")!!)
            assertEquals(bad, "error", done.s("status"))
            assertEquals(bad, "bad_archive", done.s("errorCode"))
            assertFalse(File(root, "Docs/bad$i").exists()) // nothing was written
        }
        assertFalse(File(root, "evil.txt").exists() || File(tmp.root, "evil.txt").exists())
    }

    @Test fun extractTarGz() = run { login ->
        val s = login("root", "root")
        File(root, "Docs/t.tar.gz").writeBytes(
            tarGz(listOf(Triple("top/", '5', ByteArray(0)), Triple("top/f.txt", '0', "tar!".toByteArray()), Triple("top/l", '2', ByteArray(0)))),
        )
        val done = s.await(s.start("""{"type":"extract","itemId":"${id("Docs/t.tar.gz")}","destinationFolderId":"${id("Dest")}"}""").s("id")!!)
        assertEquals(done.toString(), "done", done.s("status"))
        assertEquals(listOf(id("Dest/t")), done.results())
        assertEquals(4L, done.n("total"))
        assertEquals("tar!", File(root, "Dest/t/top/f.txt").readText())
        assertFalse(File(root, "Dest/t/top/l").exists())
        // Unsafe names and a link escaping with "..": refused, nothing written.
        for ((i, bad) in listOf("../up.txt", "/abs.txt").withIndex()) {
            File(root, "Docs/b$i.tgz").writeBytes(tarGz(listOf(Triple(bad, '0', "x".toByteArray()))))
            val r = s.await(s.start("""{"type":"extract","itemId":"${id("Docs/b$i.tgz")}"}""").s("id")!!)
            assertEquals("bad_archive", r.s("errorCode"))
            assertFalse(File(root, "Docs/b$i").exists())
        }
        File(root, "Docs/l.tar.gz").writeBytes(tarGz(listOf(Triple("../l", '2', ByteArray(0)))))
        assertEquals("bad_archive", s.await(s.start("""{"type":"extract","itemId":"${id("Docs/l.tar.gz")}"}""").s("id")!!).s("errorCode"))
        // Single-file gzip
        File(root, "Docs/note.txt.gz").writeBytes(ByteArrayOutputStream().also { GZIPOutputStream(it).use { g -> g.write("gz".toByteArray()) } }.toByteArray())
        val g = s.await(s.start("""{"type":"extract","itemId":"${id("Docs/note.txt.gz")}"}""").s("id")!!)
        assertEquals("done", g.s("status"))
        assertEquals("gz", File(root, "Docs/note.txt/note.txt").readText())
    }

    @Test fun extractChecksFreeSpace() = run { login ->
        val s = login("root", "root")
        File(root, "Docs/p.zip").writeBytes(zipBytes(listOf("a.bin" to ByteArray(5000))))
        free = 4000
        val done = s.await(s.start("""{"type":"extract","itemId":"${id("Docs/p.zip")}"}""").s("id")!!)
        assertEquals("error", done.s("status"))
        assertEquals("no_space", done.s("errorCode"))
        assertFalse(File(root, "Docs/p").exists())
        free = Long.MAX_VALUE
    }

    @Test fun compressRoundTrip() = run { login ->
        val s = login("root", "root")
        java.nio.file.Files.createSymbolicLink(File(root, "Docs/Sub/link").toPath(), File(root, "Docs/a.txt").toPath())
        val t = s.start("""{"type":"compress","itemIds":["${id("Docs")}"],"name":"Ärchiv"}""")
        assertEquals("Ärchiv.zip", t.s("name"))
        val done = s.await(t.s("id")!!)
        assertEquals(done.toString(), "done", done.s("status"))
        assertEquals(listOf(id("Ärchiv.zip")), done.results())
        assertEquals(3005L, done.n("total"))
        assertEquals(3005L, done.n("processed"))
        val got = HashMap<String, ByteArray>()
        ZipInputStream(File(root, "Ärchiv.zip").inputStream(), Charsets.UTF_8).use { z ->
            while (true) {
                val e = z.nextEntry ?: break
                assertEquals(ZipEntry.DEFLATED, e.method)
                got[e.name] = z.readBytes()
            }
        }
        assertEquals(setOf("Docs/", "Docs/Sub/", "Docs/a.txt", "Docs/Sub/b.bin"), got.keys)
        assertArrayEquals(File(root, "Docs/Sub/b.bin").readBytes(), got["Docs/Sub/b.bin"])
        // A second archive with the same name is made unique; extracting it gives the same files back.
        val again = s.await(s.start("""{"type":"compress","itemIds":["${id("Docs/a.txt")}"],"name":"Ärchiv.zip","destinationFolderId":"${id("")}"}""").s("id")!!)
        assertEquals(listOf(id("Ärchiv (2).zip")), again.results())
        val x = s.await(s.start("""{"type":"extract","itemId":"${id("Ärchiv.zip")}","destinationFolderId":"${id("Dest")}"}""").s("id")!!)
        assertEquals("done", x.s("status"))
        assertArrayEquals(File(root, "Docs/Sub/b.bin").readBytes(), File(root, "Dest/Ärchiv/Docs/Sub/b.bin").readBytes())
        assertEquals(HttpStatusCode.BadRequest, s.post("/api/tasks", """{"type":"compress","itemIds":["${id("Docs")}"],"name":"a/b"}""").status)
    }

    @Test fun compressLevels() = run { login ->
        val s = login("root", "root")
        File(root, "Docs/big.txt").writeText("lanova compresses text well. ".repeat(4000))
        val sizes = HashMap<String, Long>()
        for (fmt in listOf("zip" to ".zip", "tgz" to ".tar.gz")) for (lv in listOf("store", "fast", "max")) {
            val t = s.start("""{"type":"compress","itemIds":["${id("Docs")}"],"name":"${fmt.first}-$lv","format":"${fmt.first}","level":"$lv"}""")
            val done = s.await(t.s("id")!!)
            assertEquals(done.toString(), "done", done.s("status"))
            sizes["${fmt.first}-$lv"] = File(root, "${fmt.first}-$lv${fmt.second}").length()
        }
        for (f in listOf("zip", "tgz")) assertTrue(sizes.toString(), sizes["$f-store"]!! > sizes["$f-fast"]!! && sizes["$f-fast"]!! >= sizes["$f-max"]!!)
        val x = s.await(s.start("""{"type":"extract","itemId":"${id("zip-store.zip")}","destinationFolderId":"${id("Dest")}"}""").s("id")!!)
        assertEquals(x.toString(), "done", x.s("status"))
        assertEquals(HttpStatusCode.BadRequest, s.post("/api/tasks", """{"type":"compress","itemIds":["${id("Docs")}"],"name":"x","level":"ultra"}""").status)
    }

    @Test fun compressTarFormatsAndListing() = run { login ->
        val s = login("root", "root")
        for ((fmt, ext) in listOf("tar" to ".tar", "tgz" to ".tar.gz")) {
            val t = s.start("""{"type":"compress","itemIds":["${id("Docs")}"],"name":"Pack","format":"$fmt"}""")
            assertEquals("Pack$ext", t.s("name"))
            val done = s.await(t.s("id")!!)
            assertEquals(done.toString(), "done", done.s("status"))
            val res = s.c.get("/api/files/${id("Pack$ext")}/archive")
            assertEquals(HttpStatusCode.OK, res.status)
            val l = json(res.bodyAsText())
            assertEquals(fmt, l.s("format"))
            val paths = l["entries"]!!.jsonArray.map { it.jsonObject.s("path") }.toSet()
            assertTrue(paths.toString(), paths.containsAll(listOf("Docs/a.txt", "Docs/Sub/b.bin")))
            val x = s.await(s.start("""{"type":"extract","itemId":"${id("Pack$ext")}","destinationFolderId":"${id("Dest")}"}""").s("id")!!)
            assertEquals(x.toString(), "done", x.s("status"))
            File(root, "Dest").listFiles()!!.forEach { d ->
                assertArrayEquals(File(root, "Docs/Sub/b.bin").readBytes(), File(d, "Docs/Sub/b.bin").readBytes())
                d.deleteRecursively()
            }
        }
        val zl = json(s.c.get("/api/files/${id("Docs/a.txt")}/archive").bodyAsText())
        assertTrue(zl.toString(), zl.containsKey("message"))
        assertEquals(HttpStatusCode.BadRequest, s.post("/api/tasks", """{"type":"compress","itemIds":["${id("Docs")}"],"name":"x","format":"rar"}""").status)
    }

    @Test fun folderSummary() = run { login ->
        val s = login("root", "root")
        val res = s.c.get("/api/folders/${id("Docs")}/summary")
        assertEquals(HttpStatusCode.OK, res.status)
        val j = json(res.bodyAsText())
        val expectFiles = File(root, "Docs").walk().count { it.isFile }.toLong()
        val expectSize = File(root, "Docs").walk().filter { it.isFile }.sumOf { it.length() }
        val expectDirs = File(root, "Docs").walk().count { it.isDirectory }.toLong() - 1
        assertEquals(j.toString(), expectFiles, j.n("files"))
        assertEquals(expectSize, j.n("size"))
        assertEquals(expectDirs, j.n("folders"))
        assertEquals(HttpStatusCode.BadRequest, s.c.get("/api/folders/${id("Docs/a.txt")}/summary").status)
        assertEquals(HttpStatusCode.BadRequest, s.c.get("/api/folders/root/summary").status)
    }

    @Test fun folderSizes() = run { login ->
        val s = login("root", "root")
        val res = s.c.get("/api/folders/${id("Docs")}/sizes")
        assertEquals(HttpStatusCode.OK, res.status)
        val j = json(res.bodyAsText())
        val docs = File(root, "Docs")
        assertEquals(docs.walk().filter { it.isFile }.sumOf { it.length() }, j.n("size"))
        val items = (j["items"] as kotlinx.serialization.json.JsonArray).map { it as kotlinx.serialization.json.JsonObject }
        val direct = docs.listFiles()!!
        assertEquals(direct.size, items.size)
        val sizes = items.map { it.n("size") }
        assertEquals(sizes.sortedDescending(), sizes)
        for (it in items) {
            val f = File(docs, it.s("name")!!)
            assertEquals(f.walk().filter { x -> x.isFile }.sumOf { x -> x.length() }, it.n("size"))
            assertEquals(if (f.isDirectory) "folder" else "file", it.s("type"))
            assertEquals(id("Docs/${f.name}"), it.s("id"))
        }
        assertEquals(HttpStatusCode.BadRequest, s.c.get("/api/folders/root/sizes").status)
    }

    @Test fun folderSizesCache() = run { login ->
        com.lanova.host.files.FolderSizeCache.clear()
        val s = login("root", "root")
        val url = "/api/folders/${id("Docs")}/sizes"
        fun get(u: String) = json(kotlinx.coroutines.runBlocking { s.c.get(u).bodyAsText() })
        fun cached(j: kotlinx.serialization.json.JsonObject) = j["cached"]!!.jsonPrimitive.content == "true"
        val first = get("$url?cached=true")
        assertEquals(false, cached(first))
        assertTrue(first.s("measuredAt")!!.isNotEmpty())
        // Changed outside Lanova: the saved map is still returned, a fresh measurement sees it.
        File(root, "Docs/extra.bin").writeBytes(ByteArray(70))
        val saved = get("$url?cached=true")
        assertEquals(true, cached(saved))
        assertEquals(first.n("size"), saved.n("size"))
        val fresh = get(url)
        assertEquals(false, cached(fresh))
        assertEquals(first.n("size") + 70, fresh.n("size"))
        // A change through the API clears the saved maps.
        s.post("/api/folders", """{"name":"new","parentId":"${id("Docs")}"}""")
        assertEquals(false, cached(get("$url?cached=true")))
    }

    @Test fun hostPaths() = run { login ->
        val s = login("root", "root")
        val res = s.post("/api/files/paths", """{"ids":["${id("Docs/a.txt")}"]}""")
        assertEquals(HttpStatusCode.OK, res.status)
        val base = root.path.replace('\\', '/').trimEnd('/')
        val got = (json(res.bodyAsText())["paths"] as kotlinx.serialization.json.JsonArray)[0].jsonPrimitive.content
        assertEquals("$base/Docs/a.txt", got.replace('\\', '/'))
        val ok = s.post("/api/files/resolve-path", """{"path":"$base/Docs/"}""")
        assertEquals(HttpStatusCode.OK, ok.status)
        assertEquals(id("Docs"), json(ok.bodyAsText()).s("id"))
        assertEquals(HttpStatusCode.NotFound, s.post("/api/files/resolve-path", """{"path":"$base/Docs/missing"}""").status)
        assertEquals(HttpStatusCode.NotFound, s.post("/api/files/resolve-path", """{"path":"/elsewhere"}""").status)
    }

    @Test fun cleanNames() {
        assertEquals("a/b", Archives.cleanName("./a//b/"))
        assertEquals(null, Archives.cleanName("./"))
        for (bad in listOf("../x", "/x", "C:x", "a/../../x", "\\x")) {
            assertEquals(bad, "bad_archive", runCatching { Archives.cleanName(bad) }.exceptionOrNull().let { (it as FileOpException).code })
        }
    }
}
