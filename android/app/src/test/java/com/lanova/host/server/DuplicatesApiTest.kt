package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Perm
import com.lanova.host.auth.RoleInput
import com.lanova.host.auth.Scope
import com.lanova.host.auth.UserInput
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.files.DuplicateLimits
import com.lanova.host.files.DuplicateScans
import com.lanova.host.files.ImageSampler
import com.lanova.host.files.SampledImage
import com.lanova.host.storage.AccessMethod
import com.lanova.host.storage.Entry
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
import io.ktor.http.contentType
import io.ktor.server.testing.ApplicationTestBuilder
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.After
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
import java.io.InputStream
import java.util.concurrent.CountDownLatch
import kotlin.math.cos
import kotlin.math.sin

/** Duplicate scans over HTTP, against real directories; images are small text files read by a fake decoder. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class DuplicatesApiTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var db: LanovaDatabase
    private lateinit var auth: AuthService
    private lateinit var root: File
    private lateinit var storage: StorageSource
    private val providers = LinkedHashMap<String, StorageProvider>()
    private var limits = DuplicateLimits()
    /** Reads block here until opened (pause and cancel tests). */
    private var gate = CountDownLatch(0)

    private val env = object : HostEnvironment {
        override val version = "1.0.0"
        override val hostName = "Phone"
        override val platformLabel = "Android 15"
        override fun startedAt() = "2026-11-29T10:00:00Z"
        override fun addresses() = emptyList<ServerAddress>()
        override fun webAsset(path: String): ByteArray? = null
    }

    /** "width height pattern brightness [padding]" */
    private val sampler = ImageSampler { open ->
        val t = open().use { it.readBytes().decodeToString() }.split(' ')
        val (w, h, pattern, light) = t.map { it.toIntOrNull() ?: 0 }
        require(w > 0) { "broken image" }
        SampledImage(w, h, IntArray(w * h) {
            val x = (it % w + 0.5) / w
            val y = (it / w + 0.5) / h
            val v = when (pattern) {
                0 -> 128.0
                1 -> 120 + 70 * sin(9 * x + 2 * y) + 45 * cos(11 * y - 3 * x)
                else -> 120 + 70 * cos(17 * x * y + 5 * y) + 45 * sin(23 * x - 2)
            }
            val g = (v + light).toInt().coerceIn(0, 255)
            (255 shl 24) or (g shl 16) or (g shl 8) or g
        })
    }

    private fun info(id: String, dir: File, method: AccessMethod = AccessMethod.FILE, mount: String = dir.path) =
        VolumeInfo(id, id, VolumeKind.INTERNAL, method, mount, true, false, false, 1000, 500, true, true)

    @Before fun setUp() {
        root = tmp.newFolder("internal").canonicalFile
        val real = FileStorageProvider(info("internal", root), root)
        providers["internal"] = object : StorageProvider by real {
            override fun scanOpen(rel: String, ref: String?): InputStream { gate.await(); return real.openRead(rel) }
        }
        storage = object : StorageSource {
            override fun volumes() = providers.values.map { it.info }
            override fun provider(volumeId: String) = providers[volumeId]
        }
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
        auth = AuthService(db)
        runBlocking { auth.seed() }
    }

    @After fun tearDown() { gate.countDown(); db.close() }

    private fun put(rel: String, text: String, modified: Long = 0) = File(root, rel).apply {
        parentFile!!.mkdirs()
        writeText(text)
        if (modified > 0) setLastModified(modified)
    }

    private fun run(block: suspend ApplicationTestBuilder.(Client) -> Unit) = testApplication {
        val host = HostServices(db, storage, duplicates = DuplicateScans(storage, limits = limits, sampler = sampler))
        application { lanovaModule(env, auth, host, MutableStateFlow(false)) }
        block(login("root", "root"))
        host.duplicates.stop()
    }

    private class Client(val c: HttpClient, val csrf: String) {
        suspend fun get(p: String) = c.get("/api/duplicates/scans$p")
        suspend fun post(p: String, body: String = "{}"): HttpResponse =
            c.post("/api/duplicates/scans$p") { header(CSRF_HEADER, csrf); contentType(ContentType.Application.Json); setBody(body) }
        suspend fun remove(id: String) = c.delete("/api/duplicates/scans/$id") { header(CSRF_HEADER, csrf) }
        suspend fun start(mode: String, folder: String = "root"): String {
            val r = post("", """{"folderId":"$folder","mode":"$mode"}""")
            assertEquals(202, r.status.value)
            return obj(r).str("id")
        }
        suspend fun result(id: String): JsonObject = obj(get("/$id"))
        suspend fun status(id: String) = result(id)["scan"]!!.jsonObject.str("status")
        suspend fun await(id: String, status: String = "done"): JsonObject {
            repeat(500) {
                val r = result(id)
                if (r["scan"]!!.jsonObject.str("status") == status) return r
                Thread.sleep(10)
            }
            error("Scan did not reach $status: ${result(id)}")
        }
    }

    private suspend fun ApplicationTestBuilder.login(user: String, pw: String): Client {
        val c = createClient {
            install(HttpCookies)
            install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") }
        }
        val r = c.post("/api/auth/login") { contentType(ContentType.Application.Json); setBody("""{"username":"$user","password":"$pw"}""") }
        return Client(c, obj(r).str("csrfToken"))
    }

    private fun id(rel: String) = ItemIds.encode(Location("internal", rel))
    private fun groups(r: JsonObject) = r["groups"]!!.jsonArray.map { it.jsonObject }
    private fun items(g: JsonObject) = g["items"]!!.jsonArray.map { it.jsonObject }
    private fun names(g: JsonObject) = items(g).map { it.str("name") }
    private fun scan(r: JsonObject) = r["scan"]!!.jsonObject
    private fun JsonObject.num(k: String) = this[k]!!.jsonPrimitive.long

    @Test fun exactGroups() = run { c ->
        val head = "x".repeat(70_000)
        put("a/one.bin", head + "same", 2_000_000)
        put("b/deep/er/two.txt", head + "same", 1_000_000)
        put("b/tail.bin", head + "diff")
        put("s1.txt", "hello", 3_000_000)
        put("b/s2.md", "hello", 4_000_000)
        put("b/s3.md", "world")
        put("e1", ""); put("e2", "")
        for (hidden in listOf(".s4", ".cache/s5", ".lanova-trash/ab/s6", "Android/data/app/s7")) put(hidden, "hello")

        val r = c.await(c.start("exact"))
        val g = groups(r)
        assertEquals(listOf(listOf("two.txt", "one.bin"), listOf("s1.txt", "s2.md")), g.map(::names)) // most space first, oldest first
        assertTrue(g.all { it.str("kind") == "exact" })
        val item = items(g[0])[0]
        assertEquals(id("b/deep/er/two.txt"), item.str("id"))
        assertEquals(100, item.num("similarity").toInt())
        assertEquals(1, item.num("exactSet").toInt())
        assertEquals(JsonNull, item["width"])
        assertEquals(JsonNull, item["height"])
        val s = scan(r)
        assertEquals(6, s.num("filesFound"))
        assertEquals(2, s.num("groupCount"))
        assertEquals(2, s.num("duplicateCount"))
        assertEquals(70_009, s.num("reclaimableBytes"))
        assertEquals(s.num("total"), s.num("processed"))
        assertEquals(JsonNull, s["error"])
        assertEquals("root", s.str("folderId"))
        assertEquals(listOf("root"), s["folderIds"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(listOf(""), s["folderNames"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertTrue(s.str("finishedAt").endsWith("Z"))
        assertEquals(
            setOf(
                "id", "folderIds", "folderNames", "folderId", "folderName", "mode", "empty", "minSize", "status", "phase", "processed", "total", "filesFound", "skipped", "groupCount",
                "duplicateCount", "reclaimableBytes", "truncated", "startedAt", "finishedAt", "error",
            ),
            s.keys,
        )
        // Only below the chosen folder.
        val b = c.await(c.start("exact", id("b")))
        assertEquals("b", scan(b).str("folderName"))
        assertEquals(0, groups(b).size)
        // Nothing was changed.
        assertEquals("hello", File(root, "s1.txt").readText())
        assertEquals(12, root.walk().count { it.isFile })
    }

    @Test fun emptyFilesAndFolders() = run { c ->
        put("a/z.txt", ""); put("a/B.txt", ""); put("a/full.txt", "x"); put(".hidden0", "")
        File(root, "top/nested/deeper").mkdirs() // only "top" is listed
        File(root, "a/solo").mkdirs()
        File(root, "withDot/sub").mkdirs(); put("withDot/sub/.keep", "x") // hidden content: not empty
        File(root, "withTrash/.lanova-trash").mkdirs()
        File(root, "chosen/inner").mkdirs()

        val r = c.await(c.start("empty"))
        val s = scan(r)
        assertEquals(listOf("files", "folders"), s["empty"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals("listing", s.str("phase"))
        assertEquals(0, s.num("reclaimableBytes"))
        val g = groups(r)
        assertEquals(listOf("emptyFile", "emptyFolder"), g.map { it.str("kind") })
        assertEquals(listOf("B.txt", "z.txt"), names(g[0]))
        assertEquals(listOf("chosen", "top", "solo"), names(g[1])) // "chosen" only holds an empty folder
        assertEquals(2, s.num("groupCount"))
        assertEquals(5, s.num("duplicateCount"))
        val item = items(g[1])[0]
        assertEquals(100, item.num("similarity").toInt())
        assertEquals(JsonNull, item["exactSet"])

        // A chosen folder is never listed itself; only folders asked for.
        val only = c.post("", """{"folderIds":["${id("chosen")}"],"mode":"empty","empty":["folders"]}""")
        assertEquals(202, only.status.value)
        val o = c.await(obj(only).str("id"))
        assertEquals(listOf(listOf("inner")), groups(o).map(::names))

        // Re-check: items that are gone or no longer empty are left out.
        put("top/nested/deeper/now.txt", "x")
        File(root, "a/B.txt").writeText("x")
        val again = groups(c.result(scan(r).str("id")))
        assertEquals(listOf(listOf("z.txt"), listOf("chosen", "solo")), again.map(::names))
    }

    @Test fun emptyScansOfOtherModesAndBadKinds() = run { c ->
        assertEquals(JsonNull, obj(c.post("", """{"folderId":"root","mode":"exact"}"""))["empty"])
        for (bad in listOf("[]", "[\"links\"]", "\"files\"", "[1]")) {
            assertEquals(400, c.post("", """{"folderId":"root","mode":"empty","empty":$bad}""").status.value)
        }
        assertEquals(JsonNull, obj(c.post("", """{"folderId":"root","mode":"exact","empty":["files"]}"""))["empty"])
    }

    private fun putSize(rel: String, size: Long, modified: Long = 0) = File(root, rel).apply {
        parentFile!!.mkdirs()
        java.io.RandomAccessFile(this, "rw").use { it.setLength(size) }
        if (modified > 0) setLastModified(modified)
    }

    @Test fun largeFiles() = run { c ->
        val mib = 1L shl 20
        putSize("b/big.bin", 3 * mib, 2_000_000)
        putSize("a/Two.bin", 2 * mib); putSize("a/one.bin", 2 * mib); putSize("A0/x.bin", 2 * mib)
        putSize("a/exact.bin", mib)
        putSize("a/small.bin", mib - 1)
        putSize(".hidden.bin", 4 * mib); putSize(".lanova-trash/ab/t.bin", 4 * mib); putSize("Android/data/app/p.bin", 4 * mib)
        put("note.txt", "x")

        val post = c.post("", """{"folderId":"root","mode":"large","minSize":$mib}""")
        assertEquals(202, post.status.value)
        assertEquals(mib, obj(post).num("minSize"))
        val r = c.await(obj(post).str("id"))
        val s = scan(r)
        assertEquals("large", s.str("mode"))
        assertEquals("listing", s.str("phase"))
        assertEquals(JsonNull, s["empty"])
        val g = groups(r).single()
        assertEquals("large", g.str("id"))
        assertEquals("largeFile", g.str("kind"))
        assertEquals(listOf("big.bin", "x.bin", "one.bin", "Two.bin", "exact.bin"), names(g)) // size, then location and name
        val item = items(g)[0]
        assertEquals(100, item.num("similarity").toInt())
        assertEquals(JsonNull, item["exactSet"]); assertEquals(JsonNull, item["width"]); assertEquals(JsonNull, item["height"])
        assertEquals(7, s.num("filesFound"))
        assertEquals(1, s.num("groupCount"))
        assertEquals(5, s.num("duplicateCount"))
        assertEquals(10 * mib, s.num("reclaimableBytes"))
        assertEquals("false", s.str("truncated"))

        // Re-check: gone or changed files are left out; the group stays with a single item.
        File(root, "a/Two.bin").delete(); File(root, "a/one.bin").delete(); File(root, "A0/x.bin").delete()
        File(root, "b/big.bin").setLastModified(3_000_000)
        assertEquals(listOf(listOf("exact.bin")), groups(c.result(s.str("id"))).map(::names))
        File(root, "a/exact.bin").delete()
        assertEquals(0, groups(c.result(s.str("id"))).size)

        // Nothing large: no group.
        val none = c.post("", """{"folderId":"root","mode":"large","minSize":${100 * mib}}""")
        assertEquals(0, groups(c.await(obj(none).str("id"))).size)
    }

    @Test fun largeScanLimitAndMinSize() {
        limits = DuplicateLimits(large = 2)
        run { c ->
            val mib = 1L shl 20
            for (n in 1..3) putSize("f$n", n * mib)
            val r = c.await(obj(c.post("", """{"folderId":"root","mode":"large","minSize":$mib}""")).str("id"))
            assertEquals(listOf("f3", "f2"), names(groups(r).single())) // the largest kept
            assertEquals("true", scan(r).str("truncated"))
            assertEquals(2, scan(r).num("duplicateCount"))
            assertEquals(5 * mib, scan(r).num("reclaimableBytes"))
            assertEquals(3, scan(r).num("filesFound"))

            for (bad in listOf("", ""","minSize":null""", ""","minSize":"1048576"""", ""","minSize":1048575""",
                    ""","minSize":1099511627777""", ""","minSize":1.5e6""", ""","minSize":2097152.5""")) {
                assertEquals(400, c.post("", """{"folderId":"root","mode":"large"$bad}""").status.value)
            }
            assertEquals(1099511627776L, obj(c.post("", """{"folderId":"root","mode":"large","minSize":1099511627776}""")).num("minSize"))
            // Ignored for other modes.
            assertEquals(JsonNull, obj(c.post("", """{"folderId":"root","mode":"exact","minSize":5}"""))["minSize"])
            assertEquals(JsonNull, obj(c.post("", """{"folderId":"root","mode":"empty","minSize":"x"}"""))["minSize"])
        }
    }

    @Test fun badRequestsAndMissingPermission() = run { c ->
        put("f.txt", "x")
        assertEquals(400, c.post("", """{"folderId":"root","mode":"fuzzy"}""").status.value)
        assertEquals(400, c.post("", "nonsense").status.value)
        assertEquals(400, c.post("", """{"folderId":"${id("f.txt")}","mode":"exact"}""").status.value)
        assertEquals(404, c.post("", """{"folderId":"${id("gone")}","mode":"exact"}""").status.value)
        val role = auth.saveRole(0, RoleInput("Browser", "", listOf(Perm.BROWSE)))
        auth.saveUser(0, UserInput("bob", "", "pw", true, false, listOf(role), listOf(Scope("all"))))
        val bob = login("bob", "pw")
        val scan = c.start("exact")
        val answers = listOf(bob.get(""), bob.get("/$scan"), bob.post("", """{"folderId":"root","mode":"exact"}"""), bob.post("/$scan/cancel"), bob.remove(scan))
        assertEquals(List(5) { 403 }, answers.map { it.status.value })
    }

    @Test fun severalFolders() = run { c ->
        put("a/x.txt", "same")
        put("a/in/y.txt", "same")
        put("b/z.txt", "same")
        put("c/w.txt", "same")
        suspend fun scanOf(ids: List<String>): JsonObject {
            val r = c.post("", """{"folderIds":[${ids.joinToString(",") { "\"$it\"" }}],"mode":"exact"}""")
            assertEquals(202, r.status.value)
            return c.await(obj(r).str("id"))
        }
        // A folder inside another chosen one, and a repeated id, are listed once: each file counted once.
        val r = scanOf(listOf(id("a"), id("a/in"), id("b"), id("a")))
        val s = scan(r)
        assertEquals(listOf(id("a"), id("a/in"), id("b"), id("a")), s["folderIds"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(listOf("a", "in", "b", "a"), s["folderNames"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(id("a"), s.str("folderId"))
        assertEquals("a", s.str("folderName"))
        assertEquals(3, s.num("filesFound"))
        assertEquals(listOf(listOf("x.txt", "y.txt", "z.txt")), groups(r).map { names(it).sorted() })
        // "root" with a folder: every location, still once.
        val all = scan(scanOf(listOf(id("c"), "root")))
        assertEquals(4, all.num("filesFound"))
        assertEquals(listOf("c", ""), all["folderNames"]!!.jsonArray.map { it.jsonPrimitive.content })
        // 0 or more than 20 ids, a file, or a non-string id are invalid.
        for (body in listOf("""{"folderIds":[],"mode":"exact"}""", """{"folderIds":[${List(21) { "\"root\"" }.joinToString(",")}],"mode":"exact"}""",
            """{"folderIds":["${id("c/w.txt")}"],"mode":"exact"}""", """{"folderIds":[1],"mode":"exact"}""", """{"folderIds":"root","mode":"exact"}""")) {
            val bad = c.post("", body)
            assertEquals(body, 400, bad.status.value)
            assertTrue(bad.bodyAsText().contains("invalid"))
        }
        assertEquals(404, c.post("", """{"folderIds":["${id("c")}","${id("gone")}"],"mode":"exact"}""").status.value)
        assertEquals(202, c.post("", """{"folderIds":[${List(20) { "\"root\"" }.joinToString(",")}],"mode":"exact"}""").status.value)
    }

    @Test fun scansBelongToTheirUser() = run { c ->
        auth.saveUser(0, UserInput("eve", "", "pw", true, true, emptyList(), listOf(Scope("all"))))
        val eve = login("eve", "pw")
        val scan = c.start("exact")
        assertEquals("[]", eve.get("").bodyAsText())
        assertEquals(listOf(404, 404, 404), listOf(eve.get("/$scan"), eve.post("/$scan/pause"), eve.remove(scan)).map { it.status.value })
        c.await(scan)
        val second = c.start("exact")
        assertEquals(listOf(second, scan), Json.parseToJsonElement(c.get("").bodyAsText()).jsonArray.map { it.jsonObject.str("id") })
        assertEquals(204, c.remove(scan).status.value)
        assertEquals(404, c.get("/$scan").status.value)
    }

    @Test fun pauseResumeCancelAndQueue() = run { c ->
        put("a", "same"); put("b", "same")
        gate = CountDownLatch(1)
        val one = c.start("exact")
        val two = c.start("exact")
        c.await(one, "running"); c.await(two, "running")
        val three = c.start("exact")
        Thread.sleep(50)
        assertEquals("queued", c.status(three)) // two at a time

        assertEquals("paused", obj(c.post("/$one/pause")).str("status"))
        val again = c.post("/$one/pause")
        assertEquals(409, again.status.value)
        assertEquals("invalid_state", obj(again).str("code"))
        assertEquals(409, c.post("/$two/resume").status.value)
        assertEquals("cancelled", obj(c.post("/$two/cancel")).str("status"))
        assertEquals(409, c.post("/$two/cancel").status.value)
        assertEquals("paused", obj(c.post("/$three/pause")).str("status"))
        assertEquals("queued", obj(c.post("/$three/resume")).str("status"))

        gate.countDown()
        c.await(three)
        Thread.sleep(100)
        assertEquals("paused", c.status(one))
        assertEquals(0, groups(c.result(one)).size)
        assertEquals("queued", obj(c.post("/$one/resume")).str("status"))
        assertEquals(1, groups(c.await(one)).size)
        assertEquals(409, c.post("/$one/pause").status.value)
        assertEquals("cancelled", c.status(two))
        assertEquals(0, groups(c.result(two)).size)
    }

    @Test fun pausedScansGiveTheirSlotBack() = run { c ->
        put("a", "same"); put("b", "same"); put("p/1.jpg", "40 30 1 0"); put("p/2.jpg", "40 30 1 0"); put("p/3.jpg", "40 30 1 0")
        gate = CountDownLatch(1)
        val one = c.start("exact")
        val two = c.start("visual") // two decoders wait together
        for (s in listOf(one, two)) { c.await(s, "running"); assertEquals(200, c.post("/$s/pause").status.value) }
        gate.countDown()
        c.await(c.start("exact"))

        gate = CountDownLatch(1)
        val busy = List(2) { c.start("exact") }
        busy.forEach { c.await(it, "running") }
        for (s in listOf(one, two)) assertEquals("queued", obj(c.post("/$s/resume")).str("status"))
        Thread.sleep(50)
        assertEquals(listOf("queued", "queued"), listOf(c.status(one), c.status(two))) // no free slot yet
        gate.countDown()
        (busy + one + two).forEach { assertTrue(groups(c.await(it)).isNotEmpty()) }
        // Every slot came back exactly once.
        List(3) { c.start("visual") }.forEach { c.await(it) }
    }

    @Test fun wakeLockOnlyWhileRunning() {
        put("a", "same"); put("b", "same")
        gate = CountDownLatch(1)
        val held = java.util.concurrent.atomic.AtomicBoolean()
        val wake = object : com.lanova.host.files.ScanWake {
            override fun hold(timeoutMs: Long) { assertTrue(timeoutMs > 0); held.set(true) }
            override fun release() = held.set(false)
        }
        fun expect(on: Boolean) {
            repeat(300) { if (held.get() == on) return; Thread.sleep(10) }
            error("wake lock held: ${held.get()}")
        }
        val scans = DuplicateScans(storage, sampler = sampler, wake = wake)
        fun start() = scans.start(1, "root", "", "exact", listOf(Location("internal", ""))).id
        val s = start()
        expect(true)
        scans.control(1, s, "pause"); expect(false)
        gate.countDown() // the blocked read ends, the scan waits at its next checkpoint
        gate = CountDownLatch(1)
        scans.control(1, s, "resume"); expect(true)
        scans.stop(); expect(false)
        val t = start()
        expect(true)
        gate.countDown()
        while (scans.list(1).first { it.id == t }.status != "done") Thread.sleep(5)
        expect(false)
    }

    @Test fun serverStopCancelsScans() {
        put("a", "same"); put("b", "same")
        gate = CountDownLatch(1)
        val scans = DuplicateScans(storage, sampler = sampler)
        val s = List(3) { scans.start(1, "root", "", "exact", listOf(Location("internal", ""))) }
        scans.stop()
        assertEquals(List(3) { "cancelled" }, scans.list(1).map { it.status })
        assertEquals(s.map { it.id }.reversed(), scans.list(1).map { it.id })
    }

    @Test fun oldScansAreDropped() {
        var now = 1_000_000_000L
        val scans = DuplicateScans(storage, clock = { now }, sampler = sampler)
        repeat(12) {
            scans.start(1, "root", "", "exact", listOf(Location("internal", "")))
            while (scans.list(1).first().finishedAt == null) Thread.sleep(5)
        }
        assertEquals(10, scans.list(1).size)
        now += 24 * 3600_000L + 1
        assertEquals(0, scans.list(1).size)
    }

    @Test fun changedAndOutOfScopeItemsAreLeftOut() = run { c ->
        listOf("in/a", "in/b", "in/c", "out/d").forEach { put(it, "same") }
        put("in/x", "other1"); put("out/y", "other1")
        val role = auth.saveRole(0, RoleInput("Reader", "", listOf(Perm.BROWSE, Perm.READ)))
        val uid = auth.saveUser(0, UserInput("ann", "", "pw", true, false, listOf(role), listOf(Scope("all"))))
        val ann = login("ann", "pw")
        val scan = ann.start("exact")
        assertEquals(listOf(4, 2), groups(ann.await(scan)).map { names(it).size }.sortedDescending())

        File(root, "in/a").delete()
        assertEquals(setOf("b", "c", "d"), names(groups(ann.result(scan)).single { names(it).size == 3 }).toSet())
        auth.saveUser(uid, UserInput("ann", "", "", true, false, listOf(role), listOf(Scope("path", "internal:in"))))
        // Changing a user may end their sessions, so sign in again.
        val scoped = login("ann", "pw")
        assertEquals(listOf(setOf("b", "c")), groups(scoped.result(scan)).map { names(it).toSet() })
        File(root, "in/b").setLastModified(1_000_000)
        assertEquals(0, groups(scoped.result(scan)).size)
        assertEquals(2, scan(scoped.result(scan)).num("groupCount")) // the summary keeps the scan's own numbers
    }

    @Test fun visualGroups() = run { c ->
        put("big.jpg", "400 300 1 0")
        put("copy/big2.jpg", "400 300 1 0")
        put("small.png", "160 120 1 0")
        put("bright.webp", "200 150 1 12")
        put("square.jpg", "300 300 1 0")
        put("other.jpg", "400 300 2 0")
        put("flat1.jpg", "400 300 0 0"); put("flat2.jpg", "400 300 0 1")
        put("broken.jpg", "not an image")
        put("note.txt", "400 300 1 0")
        val id = c.start("visual")
        val r = c.await(id)
        val g = groups(r).single()
        assertEquals("visual", g.str("kind"))
        assertEquals(listOf("big2.jpg", "big.jpg", "bright.webp", "small.png").toSet(), names(g).toSet())
        val it = items(g)
        assertEquals(listOf(400L, 400L, 200L, 160L), it.map { i -> i.num("width") })
        assertEquals(listOf(300L, 300L, 150L, 120L), it.map { i -> i.num("height") })
        assertEquals(1L, it[0].num("exactSet"))
        assertEquals(1L, it[1].num("exactSet"))
        assertEquals(JsonNull, it[2]["exactSet"])
        assertEquals(100L, it[0].num("similarity"))
        assertTrue(it.all { i -> i.num("similarity") >= 91 })
        assertEquals(9, scan(r).num("filesFound"))
        assertEquals(1, scan(r).num("skipped"))
        assertEquals("comparing", scan(r).str("phase"))

        // Without the lower versions only the identical pair is left; without one twin there is no exact set.
        File(root, "small.png").delete()
        File(root, "bright.webp").renameTo(File(root, "moved.webp"))
        assertEquals("exact", groups(c.result(id)).single().str("kind"))
        File(root, "moved.webp").renameTo(File(root, "bright.webp"))
        File(root, "big.jpg").delete()
        val left = groups(c.result(id)).single()
        assertEquals("visual", left.str("kind"))
        assertEquals(JsonNull, items(left)[0]["exactSet"])
    }

    @Test fun limitsTruncate() {
        limits = DuplicateLimits(files = 4, images = 2, groups = 1)
        run { c ->
            for (n in 1..3) { put("a$n", "x".repeat(n)); put("b$n", "x".repeat(n)) }
            val r = c.await(c.start("exact"))
            assertEquals(4, scan(r).num("filesFound"))
            assertEquals("true", scan(r).str("truncated"))
            assertTrue(groups(r).size <= 1)
            for (n in 1..3) put("p/$n.jpg", "40 30 1 0")
            val v = c.await(c.start("visual", id("p")))
            assertEquals(2, scan(v).num("filesFound"))
            assertEquals("true", scan(v).str("truncated"))
        }
        limits = DuplicateLimits(groups = 1)
        run { c ->
            val r = c.await(c.start("exact"))
            assertEquals(9L, items(groups(r).single())[0].num("size")) // most reclaimable space kept (the images)
            assertEquals(1, scan(r).num("groupCount"))
            assertEquals("true", scan(r).str("truncated"))
        }
    }

    /** A SAF-like provider: document ids as refs, and path lookups are not allowed for bulk work. */
    private fun saf(id: String, dir: File, mount: String, prefix: String = "primary:x"): StorageProvider {
        val real = FileStorageProvider(info(id, dir), dir)
        fun rel(ref: String) = ref.removePrefix(prefix).removePrefix("/")
        fun withRef(parent: String, l: List<Entry>) = l.map { it.copy(ref = "$parent/${it.name}") }
        return object : StorageProvider by real {
            override val info = info(id, dir, AccessMethod.SAF, mount)
            override fun scanList(rel: String, ref: String?) = withRef(ref ?: prefix, real.scanList(ref?.let(::rel) ?: rel, null))
            override fun scanStat(rel: String): Entry = error("slow on SAF")
            override fun scanOpen(rel: String, ref: String?): InputStream = real.openRead(rel(requireNotNull(ref)))
        }
    }

    @Test fun safVolumesAndOverlappingFolders() = run { c ->
        put("DCIM/Camera/1.bin", "photo", 5_000_000)
        put("DCIM/2.bin", "video!", 5_000_000)
        val card = tmp.newFolder("card").canonicalFile
        File(card, "d/e").mkdirs()
        File(card, "d/e/copy.bin").writeText("photo")
        // A picked folder inside shared storage, and the same folder through a provider with an unknown location.
        providers["saf-in"] = saf("saf-in", File(root, "DCIM"), root.path + "/DCIM")
        providers["saf-unknown"] = saf("saf-unknown", File(root, "DCIM"), "com.other.provider/tree")
        providers["sd-x"] = saf("sd-x", card, "/storage/x")
        val id = c.start("exact")
        val g = groups(c.await(id)).single()
        assertEquals(listOf("1.bin", "copy.bin"), names(g).sorted()) // one physical file is never its own duplicate
        File(card, "d/e/copy.bin").writeText("phot0!")
        assertEquals(0, groups(c.result(id)).size)
    }
}

private fun JsonObject.str(k: String) = this[k]!!.jsonPrimitive.content
private suspend fun obj(r: HttpResponse): JsonObject = Json.parseToJsonElement(r.bodyAsText()).jsonObject
