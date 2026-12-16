package com.lanova.host.server

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Scope
import com.lanova.host.auth.UserInput
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.files.FilesService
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
import io.ktor.client.request.forms.formData
import io.ktor.client.request.forms.submitFormWithBinaryData
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.put
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsBytes
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.Headers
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
import java.io.File
import java.util.zip.ZipInputStream

/** The files API end to end, against a real directory as the "internal" volume. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class FilesApiTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var db: LanovaDatabase
    private lateinit var auth: AuthService
    private lateinit var root: File
    private lateinit var roRoot: File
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
        File(root, "Documents/Work").mkdirs()
        File(root, "Documents/Work/report.txt").writeText("0123456789")
        File(root, "Documents/notes.md").writeText("# hi")
        File(root, "Android/data/com.other.app").mkdirs()
        File(root, "Android/data/com.other.app/secret.txt").writeText("x")
        File(root, ".hidden").writeText("h")
        roRoot = tmp.newFolder("ro").also { File(it, "a.txt").writeText("a") }
        fun info(id: String, ro: Boolean, path: File) =
            VolumeInfo(id, if (ro) "Card" else "Internal shared storage", VolumeKind.INTERNAL, AccessMethod.FILE, path.path, true, ro, false, 1000, 500, true, !ro)
        val providers = mapOf(
            "internal" to FileStorageProvider(info("internal", false, root), root),
            "sd-RO" to FileStorageProvider(info("sd-RO", true, roRoot), roRoot),
        )
        storage = object : StorageSource {
            override fun volumes() = providers.values.map { it.info }
            override fun provider(volumeId: String): StorageProvider? = providers[volumeId]
        }
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
        auth = AuthService(db)
        runBlocking { auth.seed() }
    }

    @After fun tearDown() = db.close()

    private fun id(rel: String, vol: String = "internal") = ItemIds.encode(Location(vol, rel))
    private fun json(s: String) = Json.parseToJsonElement(s)
    private fun names(r: String) = json(r).jsonArray.map { it.jsonObject["name"]!!.jsonPrimitive.content }

    private fun run(user: String = "root", pw: String = "root", block: suspend ApplicationTestBuilder.(HttpClient, String) -> Unit) = testApplication {
        application { lanovaModule(env, auth, HostServices(db, storage), MutableStateFlow(false)) }
        val c = createClient {
            install(HttpCookies)
            install(DefaultRequest) { header(HttpHeaders.Host, "192.168.1.20:7468") }
        }
        val login = c.post("/api/auth/login") { contentType(ContentType.Application.Json); setBody("""{"username":"$user","password":"$pw"}""") }
        val csrf = json(login.bodyAsText()).jsonObject["csrfToken"]!!.jsonPrimitive.content
        block(c, csrf)
    }

    private suspend fun HttpClient.send(path: String, csrf: String, body: String, patch: Boolean = false): HttpResponse {
        val b: io.ktor.client.request.HttpRequestBuilder.() -> Unit = { header(CSRF_HEADER, csrf); contentType(ContentType.Application.Json); setBody(body) }
        return if (patch) patch(path, b) else post(path, b)
    }

    @Test fun listingAndNavigation() = run { c, _ ->
        val top = json(c.get("/api/folders/root/children").bodyAsText()).jsonArray.map { it.jsonObject }
        assertEquals(listOf("Internal shared storage", "Card"), top.map { it["name"]!!.jsonPrimitive.content }) // volume order, like desktop
        assertEquals("item", top[0]["protected"]!!.jsonPrimitive.content) // a volume root cannot be renamed or deleted
        assertEquals("tree", top[1]["protected"]!!.jsonPrimitive.content) // read-only volume
        assertEquals("root", top[0]["parentId"]!!.jsonPrimitive.content)

        // Other apps' data and hidden files are not listed; hidden ones are with ?hidden=true.
        assertEquals(listOf("Android", "Documents"), names(c.get("/api/folders/${id("")}/children").bodyAsText()))
        assertEquals(listOf(".hidden", "Android", "Documents"), names(c.get("/api/folders/${id("")}/children?hidden=true").bodyAsText()))
        assertEquals(emptyList<String>(), names(c.get("/api/folders/${id("Android")}/children").bodyAsText()))
        assertEquals(HttpStatusCode.Forbidden, c.get("/api/folders/${id("Android/data")}/children").status)

        val docs = json(c.get("/api/folders/${id("Documents")}/children").bodyAsText()).jsonArray.map { it.jsonObject }
        assertEquals(listOf("notes.md", "Work"), docs.map { it["name"]!!.jsonPrimitive.content })
        assertEquals("md", docs[0]["extension"]!!.jsonPrimitive.content)
        assertEquals("Internal shared storage/Documents", docs[0]["location"]!!.jsonPrimitive.content)

        assertEquals(listOf("Internal shared storage", "Documents", "Work"), names(c.get("/api/folders/${id("Documents/Work")}/path").bodyAsText()))
        assertTrue(names(c.get("/api/folders/tree").bodyAsText()).contains("Documents"))
        assertEquals(HttpStatusCode.BadRequest, c.get("/api/files/pGARBAGE").status)
        assertEquals(HttpStatusCode.NotFound, c.get("/api/files/${id("nope.txt")}").status)
        // No video converter on this host.
        val info = c.get("/api/files/${id("Documents/notes.md")}/stream/info")
        assertEquals(HttpStatusCode.NotImplemented, info.status)
        assertEquals("not_supported", json(info.bodyAsText()).jsonObject["code"]!!.jsonPrimitive.content)
        assertEquals(HttpStatusCode.NotImplemented, c.get("/api/files/${id("Documents/notes.md")}/stream?start=5").status)
    }

    @Test fun createRenameStarDelete() = run { c, csrf ->
        val bad = c.send("/api/folders", csrf, """{"name":"a:b","parentId":"${id("Documents")}"}""")
        assertTrue(bad.bodyAsText().contains("invalid_name"))
        assertTrue(c.send("/api/folders", csrf, """{"name":"x","parentId":"root"}""").bodyAsText().contains("read_only"))
        val made = json(c.send("/api/folders", csrf, """{"name":"ÃœnÃ¯code folder","parentId":"${id("Documents")}"}""").bodyAsText()).jsonObject
        assertTrue(File(root, "Documents/ÃœnÃ¯code folder").isDirectory)
        assertEquals(HttpStatusCode.Conflict, c.send("/api/folders", csrf, """{"name":"ÃœnÃ¯code folder","parentId":"${id("Documents")}"}""").status)

        val notes = id("Documents/notes.md")
        assertEquals(HttpStatusCode.NoContent, c.send("/api/files/star", csrf, """{"ids":["$notes"],"starred":true}""").status)
        val renamed = json(c.send("/api/files/$notes", csrf, """{"name":"todo.md"}""", patch = true).bodyAsText()).jsonObject
        assertTrue(renamed["isStarred"]!!.jsonPrimitive.boolean) // the star follows the rename
        assertTrue(File(root, "Documents/todo.md").exists())
        assertEquals(listOf("todo.md"), names(c.get("/api/files/starred").bodyAsText()))
        assertEquals(HttpStatusCode.Conflict, c.send("/api/files/${renamed["id"]!!.jsonPrimitive.content}", csrf, """{"name":"Work"}""", patch = true).status)
        assertTrue(c.send("/api/files/${id("")}", csrf, """{"name":"x"}""", patch = true).bodyAsText().contains("read_only"))

        // Trash, list, restore (to the original folder) and delete from the trash.
        assertEquals(HttpStatusCode.NoContent, c.send("/api/files/delete", csrf, """{"ids":["${made["id"]!!.jsonPrimitive.content}"]}""").status)
        assertFalse(File(root, "Documents/ÃœnÃ¯code folder").exists())
        val trash = json(c.get("/api/trash").bodyAsText()).jsonArray.map { it.jsonObject }
        assertEquals(listOf("ÃœnÃ¯code folder"), trash.map { it["name"]!!.jsonPrimitive.content })
        assertTrue(trash[0]["isTrashed"]!!.jsonPrimitive.boolean)
        assertEquals("Internal shared storage/Documents", trash[0]["location"]!!.jsonPrimitive.content)
        val tid = trash[0]["id"]!!.jsonPrimitive.content
        assertEquals(HttpStatusCode.OK, c.post("/api/trash/$tid/restore") { header(CSRF_HEADER, csrf) }.status)
        assertTrue(File(root, "Documents/ÃœnÃ¯code folder").isDirectory)
        assertEquals("[]", c.get("/api/trash").bodyAsText())
        assertEquals(listOf("Documents"), names(c.get("/api/folders/${id("")}/children").bodyAsText()).filter { it == "Documents" || it == ".lanova-trash" }) // trash dir never listed
        // The read-only volume has no trash.
        assertTrue(c.send("/api/files/delete", csrf, """{"ids":["${id("a.txt", "sd-RO")}"]}""").bodyAsText().contains("read_only"))
        assertEquals(HttpStatusCode.NoContent, c.send("/api/files/delete", csrf, """{"ids":["${renamed["id"]!!.jsonPrimitive.content}"],"permanent":true}""").status)
        assertFalse(File(root, "Documents/todo.md").exists())
        assertEquals(emptyList<String>(), names(c.get("/api/files/starred").bodyAsText()))
        // A read-only volume refuses changes.
        assertTrue(c.send("/api/files/delete", csrf, """{"ids":["${id("a.txt", "sd-RO")}"],"permanent":true}""").bodyAsText().contains("read_only"))
    }

    @Test fun moveCopyAndConflicts() = run { c, csrf ->
        val report = id("Documents/Work/report.txt")
        val docs = id("Documents")
        File(root, "Documents/report.txt").writeText("old")

        val v = json(c.send("/api/files/validate-move", csrf, """{"itemIds":["$report"],"destinationFolderId":"$docs","mode":"move"}""").bodyAsText()).jsonObject
        assertFalse(v["ok"]!!.jsonPrimitive.boolean)
        assertEquals(1, v["conflicts"]!!.jsonArray.size)
        val into = json(c.send("/api/files/validate-move", csrf, """{"itemIds":["$docs"],"destinationFolderId":"${id("Documents/Work")}"}""").bodyAsText()).jsonObject
        assertEquals(1, into["errors"]!!.jsonArray.size) // cannot be placed inside itself
        val noop = json(c.send("/api/files/validate-move", csrf, """{"itemIds":["$report"],"destinationFolderId":"${id("Documents/Work")}"}""").bodyAsText()).jsonObject
        assertTrue(noop["noop"]!!.jsonPrimitive.boolean)

        val conflict = c.send("/api/files/move", csrf, """{"itemIds":["$report"],"destinationFolderId":"$docs"}""")
        assertEquals(HttpStatusCode.Conflict, conflict.status)
        assertTrue(conflict.bodyAsText().contains("\"conflicts\""))

        val copies = json(c.send("/api/files/copy", csrf, """{"itemIds":["$report"],"destinationFolderId":"$docs","resolution":"keepBoth"}""").bodyAsText()).jsonArray
        assertEquals("report (2).txt", copies[0].jsonObject["name"]!!.jsonPrimitive.content)
        assertEquals("0123456789", File(root, "Documents/report (2).txt").readText())

        assertEquals(HttpStatusCode.NoContent, c.send("/api/files/move", csrf, """{"itemIds":["$report"],"destinationFolderId":"$docs","resolution":"replace"}""").status)
        assertEquals("0123456789", File(root, "Documents/report.txt").readText())
        assertFalse(File(root, "Documents/Work/report.txt").exists())

        // Folder copy across volumes is refused into a read-only volume.
        assertTrue(c.send("/api/files/copy", csrf, """{"itemIds":["$docs"],"destinationFolderId":"${id("", "sd-RO")}"}""").bodyAsText().contains("read_only"))
        // Recursive folder copy within the volume, then duplicate.
        c.send("/api/files/copy", csrf, """{"itemIds":["${id("Documents/Work")}"],"destinationFolderId":"${id("")}"}""")
        assertTrue(File(root, "Work").isDirectory)
        val dup = json(c.post("/api/files/${id("Documents/report.txt")}/duplicate") { header(CSRF_HEADER, csrf) }.bodyAsText()).jsonObject
        assertEquals("report (3).txt", dup["name"]!!.jsonPrimitive.content)
        // A copy into its own folder is a conflict with itself; keepBoth makes a unique name, replace is refused.
        val notesId = id("Documents/notes.md")
        val self = c.send("/api/files/copy", csrf, """{"itemIds":["$notesId"],"destinationFolderId":"$docs"}""")
        assertEquals(HttpStatusCode.Conflict, self.status)
        val sc = json(self.bodyAsText()).jsonObject["conflicts"]!!.jsonArray.single().jsonObject
        assertEquals(notesId, sc["existingId"]!!.jsonPrimitive.content)
        assertTrue(sc["self"]!!.jsonPrimitive.boolean)
        val sv = json(c.send("/api/files/validate-move", csrf, """{"itemIds":["$notesId"],"destinationFolderId":"$docs","mode":"copy"}""").bodyAsText()).jsonObject
        assertTrue(sv["conflicts"]!!.jsonArray.single().jsonObject["self"]!!.jsonPrimitive.boolean)
        assertFalse(v["conflicts"]!!.jsonArray.single().jsonObject.containsKey("self")) // omitted for ordinary conflicts
        val rep = c.send("/api/files/copy", csrf, """{"itemIds":["$notesId"],"destinationFolderId":"$docs","resolution":"replace"}""")
        assertEquals(HttpStatusCode.BadRequest, rep.status)
        assertTrue(rep.bodyAsText().contains("invalid_move"))
        val sameFolder = json(c.send("/api/files/copy", csrf, """{"itemIds":["$notesId"],"destinationFolderId":"$docs","resolution":"keepBoth"}""").bodyAsText()).jsonArray
        assertEquals("notes (2).md", sameFolder[0].jsonObject["name"]!!.jsonPrimitive.content) // copy into its own folder
        assertFalse(root.walk().any { it.name.startsWith(".lanova-part-") }) // no temporary files left
    }

    @Test fun renameResolution() = run { c, csrf ->
        val docs = id("Documents")
        val report = id("Documents/Work/report.txt")
        val notes = id("Documents/notes.md")
        File(root, "Documents/report.txt").writeText("old")
        fun body(mode: String, ids: List<String>, names: String) =
            """{"itemIds":[${ids.joinToString(",") { "\"$it\"" }}],"destinationFolderId":"$docs","resolution":"rename","names":{$names}}"""
        // Invalid name: 400; a taken name: 409 listing that item; nothing changes.
        assertTrue(c.send("/api/files/copy", csrf, body("copy", listOf(report), """"$report":"a/b"""")).bodyAsText().contains("invalid_name"))
        val taken = c.send("/api/files/move", csrf, body("move", listOf(report), """"$report":"notes.md""""))
        assertEquals(HttpStatusCode.Conflict, taken.status)
        assertEquals(report, json(taken.bodyAsText()).jsonObject["conflicts"]!!.jsonArray.single().jsonObject["itemId"]!!.jsonPrimitive.content)
        // A conflicting item without a name is still a conflict.
        assertEquals(HttpStatusCode.Conflict, c.send("/api/files/move", csrf, body("move", listOf(report), "")).status)
        assertTrue(File(root, "Documents/Work/report.txt").exists())
        // Chosen names are used.
        val copies = json(c.send("/api/files/copy", csrf, body("copy", listOf(report, notes), """"$report":"r2.txt","$notes":"n2.md"""")).bodyAsText()).jsonArray
        assertEquals(listOf("r2.txt", "n2.md"), copies.map { it.jsonObject["name"]!!.jsonPrimitive.content })
        assertEquals("0123456789", File(root, "Documents/r2.txt").readText())
        assertTrue(File(root, "Documents/notes.md").exists())
        // A move into the same folder with a name is a rename.
        assertEquals(HttpStatusCode.NoContent, c.send("/api/files/move", csrf, body("move", listOf(notes), """"$notes":"renamed.md"""")).status)
        assertTrue(File(root, "Documents/renamed.md").exists() && !File(root, "Documents/notes.md").exists())
        // Names are ignored for other resolutions.
        val kb = json(c.send("/api/files/copy", csrf, """{"itemIds":["$report"],"destinationFolderId":"$docs","resolution":"keepBoth","names":{"$report":"zzz.txt"}}""").bodyAsText()).jsonArray
        assertEquals("report (2).txt", kb[0].jsonObject["name"]!!.jsonPrimitive.content)
    }

    @Test fun perItemChoicesAndMerge() = run { c, csrf ->
        fun w(rel: String, t: String) = File(root, rel).also { it.parentFile!!.mkdirs() }.writeText(t)
        fun r(rel: String) = File(root, rel).takeIf { it.exists() }?.readText()
        w("src/Photos/1.jpg", "new-1"); w("src/Photos/2.jpg", "new-2"); w("src/Photos/3.jpg", "new-3")
        w("src/Photos/sub/4.jpg", "new-4"); w("src/Photos/sub/5.jpg", "only-src")
        w("dst/Photos/1.jpg", "old-1"); w("dst/Photos/2.jpg", "old-2"); w("dst/Photos/3.jpg", "old-3"); w("dst/Photos/sub/4.jpg", "old-4")
        w("src/a.txt", "new-a"); w("dst/a.txt", "old-a"); w("src/b.txt", "new-b"); w("dst/b.txt", "old-b")
        val ids = """["${id("src/Photos")}","${id("src/a.txt")}","${id("src/b.txt")}"]"""
        // An unanswered clash is still a conflict.
        val partial = c.send("/api/files/move", csrf, """{"itemIds":$ids,"destinationFolderId":"${id("dst")}","items":{"${id("src/Photos")}":{"action":"merge"}}}""")
        assertEquals(HttpStatusCode.Conflict, partial.status)
        val items = """{"${id("src/Photos")}":{"action":"merge","files":{"1.jpg":{"action":"replace"},"2.jpg":{"action":"skip"},"3.jpg":{"action":"rename","name":"3 copy.jpg"}}},""" +
            """"${id("src/a.txt")}":{"action":"replace"},"${id("src/b.txt")}":{"action":"rename","name":"b2.txt"}}"""
        assertEquals(HttpStatusCode.NoContent, c.send("/api/files/move", csrf, """{"itemIds":$ids,"destinationFolderId":"${id("dst")}","items":$items}""").status)
        assertEquals("new-1", r("dst/Photos/1.jpg")); assertEquals("old-2", r("dst/Photos/2.jpg")); assertEquals("new-2", r("src/Photos/2.jpg"))
        assertEquals("old-3", r("dst/Photos/3.jpg")); assertEquals("new-3", r("dst/Photos/3 copy.jpg"))
        assertEquals("old-4", r("dst/Photos/sub/4.jpg")); assertEquals("new-4", r("dst/Photos/sub/4 (2).jpg")); assertEquals("only-src", r("dst/Photos/sub/5.jpg"))
        assertEquals("new-a", r("dst/a.txt")); assertEquals("old-b", r("dst/b.txt")); assertEquals("new-b", r("dst/b2.txt"))
        assertEquals(false, File(root, "src/Photos/sub").exists())
        // Merging a file is refused.
        w("src/f", "x"); w("dst/f", "y")
        assertEquals(HttpStatusCode.BadRequest, c.send("/api/files/copy", csrf, """{"itemIds":["${id("src/f")}"],"destinationFolderId":"${id("dst")}","items":{"${id("src/f")}":{"action":"merge"}}}""").status)
    }

    @Test fun revealAndTrashLocations() = run { c, csrf ->
        val notes = id("Documents/notes.md")
        val r = c.post("/api/files/$notes/reveal") { header(CSRF_HEADER, csrf) }
        assertEquals(HttpStatusCode.BadRequest, r.status)
        assertTrue(r.bodyAsText().contains("\"unsupported\""))
        assertEquals(HttpStatusCode.NotFound, c.post("/api/files/${id("nope")}/reveal") { header(CSRF_HEADER, csrf) }.status)
        assertFalse(json(c.get("/api/server").bodyAsText()).jsonObject["client"]!!.jsonObject["canReveal"]!!.jsonPrimitive.boolean)

        assertEquals("""{"paths":[]}""", c.get("/api/trash/locations").bodyAsText())
        c.send("/api/files/delete", csrf, """{"ids":["$notes","${id("Documents/Work/report.txt")}"]}""")
        val paths = json(c.get("/api/trash/locations").bodyAsText()).jsonObject["paths"]!!.jsonArray.map { it.jsonPrimitive.content }
        assertEquals(listOf(root.path.trimEnd('/') + "/.lanova-trash"), paths)
    }

    @Test fun contentRangesAndDownloads() = run { c, _ ->
        val report = id("Documents/Work/report.txt")
        val full = c.get("/api/files/$report/content")
        assertEquals("0123456789", full.bodyAsText())
        assertTrue(full.headers[HttpHeaders.ContentType]!!.startsWith("text/plain"))
        assertEquals("bytes", full.headers[HttpHeaders.AcceptRanges])
        val part = c.get("/api/files/$report/content") { header(HttpHeaders.Range, "bytes=2-5") }
        assertEquals(HttpStatusCode.PartialContent, part.status)
        assertEquals("2345", part.bodyAsText())
        assertEquals("bytes 2-5/10", part.headers[HttpHeaders.ContentRange])
        assertEquals("789", c.get("/api/files/$report/content") { header(HttpHeaders.Range, "bytes=-3") }.bodyAsText())
        assertEquals(HttpStatusCode.RequestedRangeNotSatisfiable, c.get("/api/files/$report/content") { header(HttpHeaders.Range, "bytes=50-") }.status)

        File(root, "page.html").writeText("<script>alert(1)</script>")
        val csp = c.get("/api/files/${id("page.html")}/content").headers.getAll("Content-Security-Policy")!!
        assertEquals(1, csp.size)
        assertTrue(csp[0].startsWith("sandbox"))
        assertEquals(1, full.headers.getAll("Content-Security-Policy")!!.size)

        val dl = c.get("/api/files/download?ids=$report")
        assertTrue(dl.headers[HttpHeaders.ContentDisposition]!!.startsWith("attachment"))
        val zip = c.get("/api/files/download?ids=${id("Documents")}")
        assertEquals("application/zip", zip.headers[HttpHeaders.ContentType])
        val entries = mutableMapOf<String, String>()
        ZipInputStream(zip.bodyAsBytes().inputStream()).use { z ->
            while (true) {
                val e = z.nextEntry ?: break
                if (!e.isDirectory) entries[e.name] = z.readBytes().decodeToString()
            }
        }
        assertEquals(mapOf("Documents/notes.md" to "# hi", "Documents/Work/report.txt" to "0123456789"), entries)
        assertEquals(HttpStatusCode.Forbidden, c.get("/api/files/download?ids=${id("Android/data/com.other.app/secret.txt")}").status)
    }

    @Test fun uploadsWithFolders() = run { c, csrf ->
        val bytes = ByteArray(300_000) { (it % 251).toByte() }
        fun disp(name: String) = Headers.build { append(HttpHeaders.ContentDisposition, "form-data; name=\"files\"; filename=\"$name\"") }
        val r = c.submitFormWithBinaryData(
            "/api/files/upload",
            formData {
                append("parentId", id("Documents"))
                append("files", bytes, disp("Photos/2026/big.bin"))
                append("files", "dup".toByteArray(), disp("notes.md"))
            },
        ) { header(CSRF_HEADER, csrf) }
        assertEquals(HttpStatusCode.Created, r.status)
        assertEquals(listOf("big.bin", "notes (2).md"), names(r.bodyAsText()))
        assertArrayEquals(bytes, File(root, "Documents/Photos/2026/big.bin").readBytes())
        assertEquals("# hi", File(root, "Documents/notes.md").readText()) // existing file kept

        val evil = c.submitFormWithBinaryData("/api/files/upload", formData {
            append("parentId", id("Documents"))
            append("files", "x".toByteArray(), disp("../../escape.txt"))
        }) { header(CSRF_HEADER, csrf) }
        assertEquals(HttpStatusCode.BadRequest, evil.status) // ".." is not a valid name segment
        assertFalse(File(tmp.root, "escape.txt").exists())
        assertFalse(root.walk().any { it.name.startsWith(".lanova-part-") })
    }

    @Test fun search() = run { c, _ ->
        assertEquals(listOf("report.txt"), names(c.get("/api/search?q=REP&global=true").bodyAsText()))
        assertEquals(setOf("notes.md", "report.txt"), names(c.get("/api/search?q=&kinds=text&folderId=${id("Documents")}").bodyAsText()).toSet())
        assertEquals(listOf("Work"), names(c.get("/api/search?q=wor&kinds=folder&global=true").bodyAsText()))
        assertFalse(c.get("/api/search?q=secret&global=true").bodyAsText().contains("secret.txt"))
    }

    @Test fun trashedFilesCanBePreviewed() {
        File(root, "Documents/pic.png").writeBytes(byteArrayOf(1, 2, 3, 4))
        File(root, "Documents/Box").mkdirs()
        val roleId = runBlocking { db.auth().roleBySlug("editor")!!.id }
        val annId = runBlocking { auth.saveUser(0, UserInput("ann", "", "pw", true, false, listOf(roleId), listOf(Scope("path", "internal:Documents/Work")))) }
        suspend fun HttpClient.trashIds(): Map<String, String> =
            json(get("/api/trash").bodyAsText()).jsonArray.associate { it.jsonObject["name"]!!.jsonPrimitive.content to it.jsonObject["id"]!!.jsonPrimitive.content }
        lateinit var rootTrash: Map<String, String>
        run { c, csrf ->
            assertEquals(HttpStatusCode.NoContent, c.send("/api/files/delete", csrf, """{"ids":["${id("Documents/notes.md")}","${id("Documents/pic.png")}"]}""").status)
            assertEquals(HttpStatusCode.NoContent, c.send("/api/files/delete", csrf, """{"ids":["${id("Documents/Box")}"]}""").status)
            rootTrash = c.trashIds()
            val notes = rootTrash.getValue("notes.md")
            val full = c.get("/api/files/$notes/content")
            assertEquals(HttpStatusCode.OK, full.status)
            assertEquals("# hi", full.bodyAsText())
            assertTrue(full.headers[HttpHeaders.ContentType]!!.startsWith("text/markdown"))
            assertTrue(full.headers[HttpHeaders.ContentDisposition]!!.contains("notes.md"))
            assertEquals("bytes", full.headers[HttpHeaders.AcceptRanges])
            assertEquals(1, full.headers.getAll("Content-Security-Policy")!!.size)
            val part = c.get("/api/files/$notes/content") { header(HttpHeaders.Range, "bytes=1-2") }
            assertEquals(HttpStatusCode.PartialContent, part.status)
            assertEquals(" h", part.bodyAsText())
            assertEquals("bytes 1-2/4", part.headers[HttpHeaders.ContentRange])
            // Images fall back to the original bytes as thumbnails, typed by the original name.
            val thumb = c.get("/api/files/${rootTrash.getValue("pic.png")}/thumbnail")
            assertEquals(HttpStatusCode.OK, thumb.status)
            assertEquals("image/png", thumb.headers[HttpHeaders.ContentType])
            // Folders are refused; the item itself is still readable.
            assertEquals(HttpStatusCode.BadRequest, c.get("/api/files/${rootTrash.getValue("Box")}/content").status)
            assertEquals(HttpStatusCode.BadRequest, c.get("/api/files/${rootTrash.getValue("Box")}/thumbnail").status)
            assertEquals(HttpStatusCode.OK, c.get("/api/files/$notes").status)
            assertEquals(HttpStatusCode.NotFound, c.get("/api/files/t999999/content").status)
        }
        lateinit var annTrash: Map<String, String>
        run("ann", "pw") { c, csrf ->
            assertEquals(HttpStatusCode.NoContent, c.send("/api/files/delete", csrf, """{"ids":["${id("Documents/Work/report.txt")}"]}""").status)
            annTrash = c.trashIds()
            assertEquals("0123456789", c.get("/api/files/${annTrash.getValue("report.txt")}/content").bodyAsText())
            // Only the owner (and root) may read a trashed file.
            assertEquals(HttpStatusCode.NotFound, c.get("/api/files/${rootTrash.getValue("notes.md")}/content").status)
        }
        run { c, _ -> assertEquals("0123456789", c.get("/api/files/${annTrash.getValue("report.txt")}/content").bodyAsText()) }
        // Once the original location is outside the user's locations, the trashed file is no longer readable.
        runBlocking { auth.saveUser(annId, UserInput("ann", "", "", true, false, listOf(roleId), listOf(Scope("path", "internal:Documents/Other")))) }
        run("ann", "pw") { c, _ ->
            assertEquals(HttpStatusCode.NotFound, c.get("/api/files/${annTrash.getValue("report.txt")}/content").status)
        }
    }

    @Test fun trashedFolderContentsCanBePreviewed() {
        File(root, "Documents/Box/Sub").mkdirs()
        File(root, "Documents/Box/a.md").writeText("# a")
        File(root, "Documents/Box/.dot").writeText("d")
        File(root, "Documents/Box/Sub/deep.txt").writeText("deep text")
        File(root, "Documents/Work/Proj").mkdirs()
        File(root, "Documents/Work/Proj/p.txt").writeText("p")
        val roleId = runBlocking { db.auth().roleBySlug("editor")!!.id }
        val annId = runBlocking { auth.saveUser(0, UserInput("ann", "", "pw", true, false, listOf(roleId), listOf(Scope("path", "internal:Documents/Work")))) }
        val b64 = java.util.Base64.getUrlEncoder().withoutPadding()
        fun nested(tid: String, rel: String) = "$tid." + b64.encodeToString(rel.toByteArray())
        suspend fun HttpClient.items(path: String) = json(get(path).bodyAsText()).jsonArray.map { it.jsonObject }
        lateinit var box: String
        run { c, csrf ->
            assertEquals(HttpStatusCode.NoContent, c.send("/api/files/delete", csrf, """{"ids":["${id("Documents/Box")}","${id("Documents/notes.md")}"]}""").status)
            val trash = c.items("/api/trash").associateBy { it["name"]!!.jsonPrimitive.content }
            box = trash.getValue("Box")["id"]!!.jsonPrimitive.content
            val notes = trash.getValue("notes.md")["id"]!!.jsonPrimitive.content
            // Top level: folders first, hidden entries listed.
            val top = c.items("/api/trash/$box/children")
            assertEquals(listOf("Sub", ".dot", "a.md"), top.map { it["name"]!!.jsonPrimitive.content })
            for (i in top) {
                assertTrue(i["isTrashed"]!!.jsonPrimitive.boolean)
                assertEquals(box, i["parentId"]!!.jsonPrimitive.content)
                assertEquals("Internal shared storage/Documents/Box", i["location"]!!.jsonPrimitive.content)
            }
            val sub = top[0]["id"]!!.jsonPrimitive.content
            assertEquals(nested(box, "Sub"), sub)
            assertEquals("folder", top[0]["type"]!!.jsonPrimitive.content)
            assertEquals("text/markdown", top[2]["mimeType"]!!.jsonPrimitive.content)
            // Nested folder.
            val deep = c.items("/api/trash/$sub/children").single()
            assertEquals("deep.txt", deep["name"]!!.jsonPrimitive.content)
            assertEquals(sub, deep["parentId"]!!.jsonPrimitive.content)
            assertEquals(9L, deep["size"]!!.jsonPrimitive.content.toLong())
            assertEquals("Internal shared storage/Documents/Box/Sub", deep["location"]!!.jsonPrimitive.content)
            val deepId = deep["id"]!!.jsonPrimitive.content
            val content = c.get("/api/files/$deepId/content")
            assertEquals(HttpStatusCode.OK, content.status)
            assertEquals("deep text", content.bodyAsText())
            assertTrue(content.headers[HttpHeaders.ContentType]!!.startsWith("text/plain"))
            val meta = json(c.get("/api/files/$deepId").bodyAsText()).jsonObject
            assertEquals("deep.txt", meta["name"]!!.jsonPrimitive.content)
            assertTrue(meta["isTrashed"]!!.jsonPrimitive.boolean)
            // Tampering and wrong kinds.
            val bad = listOf(
                nested(box, "../notes.md"), nested(box, "Sub/../a.md"), nested(box, "/etc/passwd"), nested(box, ""), nested(box, "Sub//deep.txt"),
                nested(box, "Sub/"), "$box.a", "$box.YS5tZA==", "$box.${b64.encodeToString(byteArrayOf(0xff.toByte(), 0xfe.toByte()))}", "t.${b64.encodeToString("a.md".toByteArray())}", "tabc",
            )
            for (b in bad) {
                assertEquals(b, HttpStatusCode.BadRequest, c.get("/api/files/$b/content").status)
                assertEquals(b, HttpStatusCode.BadRequest, c.get("/api/trash/$b/children").status)
            }
            assertEquals(HttpStatusCode.BadRequest, c.get("/api/files/$sub/content").status) // folder content
            assertEquals(HttpStatusCode.BadRequest, c.get("/api/trash/$deepId/children").status) // file children
            assertEquals(HttpStatusCode.BadRequest, c.get("/api/trash/$notes/children").status)
            assertEquals(HttpStatusCode.NotFound, c.get("/api/files/${nested(box, "missing.txt")}/content").status)
            // Nested ids only preview: no restore, rename or delete.
            assertEquals(HttpStatusCode.NotFound, c.post("/api/trash/$deepId/restore") { header(CSRF_HEADER, csrf) }.status)
            assertTrue(File(root, "Documents/Box").exists().not())
        }
        // Another user's row is 404, even with a valid path.
        lateinit var proj: String
        run("ann", "pw") { c, csrf ->
            assertEquals(HttpStatusCode.NotFound, c.get("/api/trash/$box/children").status)
            assertEquals(HttpStatusCode.NotFound, c.get("/api/files/${nested(box, "a.md")}/content").status)
            assertEquals(HttpStatusCode.NoContent, c.send("/api/files/delete", csrf, """{"ids":["${id("Documents/Work/Proj")}"]}""").status)
            proj = c.items("/api/trash").single()["id"]!!.jsonPrimitive.content
            assertEquals(listOf("p.txt"), c.items("/api/trash/$proj/children").map { it["name"]!!.jsonPrimitive.content })
            assertEquals("p", c.get("/api/files/${nested(proj, "p.txt")}/content").bodyAsText())
        }
        run { c, _ -> assertEquals("p", c.get("/api/files/${nested(proj, "p.txt")}/content").bodyAsText()) } // root: any
        // Scope moved away: 404.
        runBlocking { auth.saveUser(annId, UserInput("ann", "", "", true, false, listOf(roleId), listOf(Scope("path", "internal:Documents/Other")))) }
        run("ann", "pw") { c, _ ->
            assertEquals(HttpStatusCode.NotFound, c.get("/api/trash/$proj/children").status)
            assertEquals(HttpStatusCode.NotFound, c.get("/api/files/${nested(proj, "p.txt")}/content").status)
            assertEquals(HttpStatusCode.NotFound, c.get("/api/files/${nested(proj, "p.txt")}").status)
        }
    }

    @Test fun scopedUserStaysInside() {
        runBlocking {
            auth.saveUser(0, UserInput("ann", "", "pw", true, false, listOf(db.auth().roleBySlug("editor")!!.id), listOf(Scope("path", "internal:Documents/Work"))))
        }
        run("ann", "pw") { c, csrf ->
            val top = json(c.get("/api/folders/root/children").bodyAsText()).jsonArray
            assertEquals(listOf("Work"), top.map { it.jsonObject["name"]!!.jsonPrimitive.content })
            assertEquals(listOf("Work"), names(c.get("/api/folders/${id("Documents/Work")}/path").bodyAsText()))
            for (p in listOf("/api/folders/${id("Documents")}/children", "/api/files/${id("Documents/notes.md")}/content", "/api/folders/${id("")}/children")) {
                val r = c.get(p)
                assertEquals(p, HttpStatusCode.Forbidden, r.status)
                assertTrue(r.bodyAsText().contains("outside_scope"))
            }
            // Moving out of the scope is refused; the scope root itself cannot be renamed.
            assertTrue(c.send("/api/files/move", csrf, """{"itemIds":["${id("Documents/Work/report.txt")}"],"destinationFolderId":"${id("Documents")}"}""").bodyAsText().contains("outside_scope"))
            assertTrue(c.send("/api/files/${id("Documents/Work")}", csrf, """{"name":"x"}""", patch = true).bodyAsText().contains("read_only"))
            // Editors cannot delete permanently.
            assertTrue(c.send("/api/files/delete", csrf, """{"ids":["${id("Documents/Work/report.txt")}"],"permanent":true}""").bodyAsText().contains("forbidden"))
            assertEquals(listOf("report.txt"), names(c.get("/api/search?q=re&global=true").bodyAsText()))
        }
    }

    @Test fun typeDetectionAndEditing() {
        File(root, "Documents/pic.txt").writeBytes(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0))
        File(root, "Documents/fake.png").writeText("just text")
        File(root, "Documents/le.txt").writeBytes(byteArrayOf(0xFF.toByte(), 0xFE.toByte(), 0x68, 0, 0x69, 0))
        File(root, "Documents/be.txt").writeBytes(byteArrayOf(0xFE.toByte(), 0xFF.toByte(), 0, 0x68, 0, 0x69))
        File(root, "Documents/a.docx").writeBytes("PK\u0003\u0004rest".toByteArray())
        File(root, "Documents/big.log").writeText("x".repeat(5 * 1024 * 1024 + 1))
        runBlocking {
            auth.saveUser(0, UserInput("vic", "", "pw", true, false, listOf(db.auth().roleBySlug("viewer")!!.id), listOf(Scope("path", "internal:Documents"))))
        }
        run { c, csrf ->
            fun type(rel: String, vol: String = "internal") = runBlocking { json(c.get("/api/files/${id(rel, vol)}/type").bodyAsText()).jsonObject }
            type("Documents/pic.txt").let {
                assertEquals("image/png", it["mimeType"]!!.jsonPrimitive.content)
                assertFalse(it["extensionMatches"]!!.jsonPrimitive.boolean)
                assertEquals("png", it["detectedExtension"]!!.jsonPrimitive.content)
                assertFalse(it["editable"]!!.jsonPrimitive.boolean)
            }
            type("Documents/fake.png").let {
                assertFalse(it["extensionMatches"]!!.jsonPrimitive.boolean)
                assertEquals("txt", it["detectedExtension"]!!.jsonPrimitive.content)
                assertTrue(it["text"]!!.jsonPrimitive.boolean)
            }
            type("Documents/a.docx").let {
                assertTrue(it["extensionMatches"]!!.jsonPrimitive.boolean)
                assertEquals("null", it["detectedExtension"].toString())
            }
            type("Documents/notes.md").let { assertTrue(it["editable"]!!.jsonPrimitive.boolean); assertTrue(it["text"]!!.jsonPrimitive.boolean) }
            for (f in listOf("le.txt", "be.txt")) type("Documents/$f").let {
                assertEquals("text/plain", it["mimeType"]!!.jsonPrimitive.content)
                assertTrue(it["extensionMatches"]!!.jsonPrimitive.boolean)
                assertTrue(it["editable"]!!.jsonPrimitive.boolean)
            }
            assertFalse(type("Documents/big.log")["editable"]!!.jsonPrimitive.boolean) // over 5 MiB
            assertFalse(type("a.txt", "sd-RO")["editable"]!!.jsonPrimitive.boolean) // read-only volume

            val notes = id("Documents/notes.md")
            val item = json(c.get("/api/files/$notes").bodyAsText()).jsonObject
            val base = item["modifiedAt"]!!.jsonPrimitive.content
            val ok = c.put("/api/files/$notes/content") { header(CSRF_HEADER, csrf); header("X-Lanova-Base-Modified", base); setBody("# edited âœ“".toByteArray()) }
            assertEquals(HttpStatusCode.OK, ok.status)
            assertEquals("# edited âœ“", File(root, "Documents/notes.md").readText())
            assertEquals("notes.md", json(ok.bodyAsText()).jsonObject["name"]!!.jsonPrimitive.content)
            assertEquals(emptyList<String>(), File(root, "Documents").list()!!.filter { it.startsWith(".lanova-part") })

            // Stale base: 409 "modified", nothing written.
            File(root, "Documents/notes.md").setLastModified(System.currentTimeMillis() + 60_000)
            val stale = c.put("/api/files/$notes/content") { header(CSRF_HEADER, csrf); header("X-Lanova-Base-Modified", "2020-01-01T00:00:00Z"); setBody("lost") }
            assertEquals(HttpStatusCode.Conflict, stale.status)
            assertTrue(stale.bodyAsText().contains("\"modified\""))
            assertEquals("# edited âœ“", File(root, "Documents/notes.md").readText())

            val big = c.put("/api/files/$notes/content") { header(CSRF_HEADER, csrf); setBody(ByteArray(5 * 1024 * 1024 + 1)) }
            assertEquals(HttpStatusCode.PayloadTooLarge, big.status)
            assertTrue(big.bodyAsText().contains("too_large"))
            val ro = c.put("/api/files/${id("a.txt", "sd-RO")}/content") { header(CSRF_HEADER, csrf); setBody("x") }
            assertEquals(HttpStatusCode.Forbidden, ro.status)
            assertTrue(ro.bodyAsText().contains("read_only"))
            assertEquals("a", File(roRoot, "a.txt").readText())
            assertTrue(c.get("/api/activity/mine").bodyAsText().contains("\"edit\""))
        }
        run("vic", "pw") { c, csrf ->
            assertFalse(runBlocking { json(c.get("/api/files/${id("Documents/notes.md")}/type").bodyAsText()).jsonObject["editable"]!!.jsonPrimitive.boolean })
            assertEquals(HttpStatusCode.Forbidden, c.put("/api/files/${id("Documents/notes.md")}/content") { header(CSRF_HEADER, csrf); setBody("x") }.status)
        }
    }
}