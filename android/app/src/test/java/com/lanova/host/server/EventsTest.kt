package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Scope
import com.lanova.host.auth.User
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.files.FolderWatcher
import com.lanova.host.storage.AccessMethod
import com.lanova.host.storage.FileStorageProvider
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.storage.MediaState
import com.lanova.host.storage.StorageChanges
import com.lanova.host.storage.StorageProvider
import com.lanova.host.storage.StorageSource
import com.lanova.host.storage.VolumeInfo
import com.lanova.host.storage.VolumeKind
import io.ktor.client.plugins.DefaultRequest
import io.ktor.client.plugins.cookies.HttpCookies
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import io.ktor.server.testing.testApplication
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** `storage` / `files` events: format, per-user filtering, watch scope, change detection, the SSE stream. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class EventsTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var root: File
    private lateinit var storage: StorageSource
    private lateinit var db: LanovaDatabase

    @Before fun setUp() {
        root = tmp.newFolder("internal")
        listOf("a", "b", "c", "Docs").forEach { File(root, it).mkdirs() }
        val info = VolumeInfo("internal", "Internal", VolumeKind.INTERNAL, AccessMethod.FILE, root.path, true, false, false, 1000, 500, true, true)
        val p = FileStorageProvider(info, root)
        storage = object : StorageSource {
            override fun volumes() = listOf(p.info)
            override fun provider(volumeId: String): StorageProvider? = p.takeIf { volumeId == "internal" }
        }
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
    }

    @After fun tearDown() = db.close()

    private fun loc(rel: String) = Location("internal", rel)
    private fun user(scopes: List<Scope>, root: Boolean = false) = User(1, "u", "", true, root, root, 0, emptyList(), scopes, emptySet())
    private fun FolderWatcher.list(rel: String) = listed(loc(rel), storage.provider("internal")!!.list(rel))

    @Test fun eventFormatAndUserFiltering() {
        val admin = user(emptyList(), root = true)
        val ann = user(listOf(Scope("path", "internal:Docs")))
        val s = ServerEvent.Storage(ServerEvent.MOUNTED, "sd-1234", "SD card")
        assertEquals("storage" to """{"change":"mounted","volumeId":"vsd-1234","name":"SD card"}""", s.encodeFor(admin))
        assertNull(s.encodeFor(ann)) // ann cannot open that volume

        val f = ServerEvent.Files(listOf(loc("a"), loc("Docs"), loc("Docs/x"), loc("a")))
        val (name, data) = f.encodeFor(admin)!!
        assertEquals("files", name)
        val ids = Json.parseToJsonElement(data).jsonObject["folderIds"]!!.jsonArray.map { it.jsonPrimitive.content }
        assertEquals(listOf(loc("a"), loc("Docs"), loc("Docs/x")).map(ItemIds::encode), ids) // same opaque ids as the API, no duplicates
        val annIds = Json.parseToJsonElement(f.encodeFor(ann)!!.second).jsonObject["folderIds"]!!.jsonArray.map { it.jsonPrimitive.content }
        assertEquals(listOf(loc("Docs"), loc("Docs/x")).map(ItemIds::encode), annIds) // folders outside her scope are dropped
        assertNull(ServerEvent.Files(listOf(loc("a"))).encodeFor(ann))
    }

    @Test fun watchScopeTtlAndLimit() {
        var now = 0L
        val w = FolderWatcher(storage, EventHub(), { now }, ttlMs = 1_000, maxFolders = 2)
        w.list("a"); w.list("b"); w.list("c")
        assertEquals(listOf(loc("b"), loc("c")), w.watchedFolders()) // least recently listed dropped
        w.list("b")
        now = 500
        w.list("a")
        assertEquals(listOf(loc("b"), loc("a")), w.watchedFolders())
        now = 1_200 // b was listed at 0: expired; a at 500: still watched
        assertEquals(listOf(loc("a")), w.watchedFolders())
        now = 1_600
        assertTrue(w.watchedFolders().isEmpty())
        // Defaults from the contract.
        FolderWatcher(storage, EventHub()).let { assertEquals(600_000L, it.ttlMs); assertEquals(256, it.maxFolders) }
    }

    @Test fun pollDetectsOnlyWatchedChanges() {
        val hub = EventHub()
        val w = FolderWatcher(storage, hub)
        w.list("a")
        assertTrue(w.poll().isEmpty())
        File(root, "a/new.txt").writeText("x")
        File(root, "b/other.txt").writeText("x") // nobody listed b
        assertEquals(listOf(loc("a")), w.poll())
        assertTrue(w.poll().isEmpty()) // reported once
        File(root, "a/.lanova-part-123").writeText("x") // upload temp items do not count
        assertTrue(w.poll().isEmpty())
        File(root, "a").deleteRecursively()
        assertEquals(listOf(loc("a")), w.poll()) // folder gone
        w.stop()
        assertTrue(w.watchedFolders().isEmpty())
    }

    @Test fun storageChangeDiff() {
        val card = MediaState("SD card", mounted = true, access = false, removable = true)
        assertEquals(listOf("mounted"), StorageChanges.diff(emptyMap(), mapOf("sd-1" to card)).map { it.change })
        assertEquals(listOf("granted"), StorageChanges.diff(mapOf("sd-1" to card), mapOf("sd-1" to card.copy(access = true))).map { it.change })
        assertEquals(listOf("revoked"), StorageChanges.diff(mapOf("sd-1" to card.copy(access = true)), mapOf("sd-1" to card)).map { it.change })
        assertEquals(listOf("ejected"), StorageChanges.diff(mapOf("sd-1" to card), mapOf("sd-1" to card.copy(mounted = false))).map { it.change })
        assertEquals(listOf("ejected"), StorageChanges.diff(mapOf("sd-1" to card), emptyMap()).map { it.change })
        val picked = MediaState("Photos", mounted = true, access = true, removable = false, picked = true)
        assertEquals(listOf("granted"), StorageChanges.diff(emptyMap(), mapOf("saf-x" to picked)).map { it.change })
        assertEquals(listOf("revoked"), StorageChanges.diff(mapOf("saf-x" to picked), emptyMap()).map { it.change })
        assertTrue(StorageChanges.diff(mapOf("sd-1" to card), mapOf("sd-1" to card)).isEmpty())
        assertEquals(false, StorageChanges.diff(emptyMap(), mapOf("sd-1" to card)).single().access) // drives the access prompt
    }

    @Test fun eventStreamDeliversStorageAndFiles() = testApplication {
        val auth = AuthService(db)
        runBlocking { auth.seed() }
        val host = HostServices(db, storage)
        val env = object : HostEnvironment {
            override val version = "1.0.0"
            override val hostName = "Phone"
            override val platformLabel = "Android 15"
            override fun startedAt() = "2026-11-29T10:00:00Z"
            override fun addresses() = emptyList<ServerAddress>()
            override fun webAsset(path: String): ByteArray? = null
        }
        val shuttingDown = MutableStateFlow(false)
        application { lanovaModule(env, auth, host, shuttingDown) }
        val c = createClient {
            install(HttpCookies)
            install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") }
        }
        c.post("/api/auth/login") { contentType(ContentType.Application.Json); setBody("""{"username":"root","password":"root"}""") }
        // Listing a folder puts it in the watch scope.
        c.get("/api/folders/${ItemIds.encode(loc("Docs"))}/children").bodyAsText()
        assertEquals(listOf(loc("Docs")), host.watcher.watchedFolders())

        // The test engine delivers the body when the stream ends, so events are published from the side
        // once the stream subscribed, then the shutdown signal ends it.
        suspend fun pause() = withContext(Dispatchers.Default) { delay(300) }
        val publisher = kotlinx.coroutines.CoroutineScope(Dispatchers.Default).launch {
            host.events.subscribers.first { it > 0 }
            host.events.emit(ServerEvent.Storage(ServerEvent.EJECTED, "sd-1", "SD card"))
            pause()
            File(root, "Docs/new.txt").writeText("x")
            host.watcher.queue(host.watcher.poll())
            pause()
            shuttingDown.value = true
        }
        val body = withContext(Dispatchers.Default) { withTimeout(20_000) { c.get("/api/events").bodyAsText() } }
        publisher.join()
        val events = body.trim().split("\n\n").map { block ->
            val lines = block.lines()
            lines[0].removePrefix("event: ") to lines[1].removePrefix("data: ")
        }
        assertEquals(
            listOf(
                "hello" to """{"status":"online"}""",
                "storage" to """{"change":"ejected","volumeId":"vsd-1","name":"SD card"}""",
                "files" to """{"folderIds":["${ItemIds.encode(loc("Docs"))}"]}""",
                "shutdown" to """{"status":"offline"}""",
            ),
            events,
        )
    }
}
