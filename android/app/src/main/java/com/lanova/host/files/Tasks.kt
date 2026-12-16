package com.lanova.host.files

import com.lanova.host.auth.User
import com.lanova.host.log.AppLog
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.storage.PathRules
import com.lanova.host.storage.StorageProvider
import com.lanova.host.storage.StorageSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import java.io.IOException
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** `Task` (docs/API.md "Background tasks"). */
@Serializable
data class TaskJson(
    val id: String,
    val type: String,
    val status: String,
    val name: String,
    val processed: Long,
    val total: Long,
    val unit: String,
    val startedAt: String,
    val finishedAt: String?,
    val error: String?,
    val errorCode: String?,
    val resultIds: List<String>,
)

/**
 * Background file operations (docs/API.md "Background tasks"): in memory, per user, at most [MAX_RUNNING]
 * at once. Every `start*` function checks the request completely (throwing the usual [FileOpException]s)
 * before it queues anything; the work itself reuses [FileOperations] and [FilesService].
 */
class Tasks(
    private val storage: StorageSource,
    private val files: FilesService,
    private val ops: FileOperations,
    private val clock: () -> Long = System::currentTimeMillis,
    private val wake: ScanWake? = null,
    /** Free bytes on a volume, for the extract space check. */
    private val freeSpace: (StorageProvider) -> Long = { it.info.freeBytes },
) {
    companion object {
        const val MAX_RUNNING = 2
        /** Finished tasks stay until cleared or the host stops; only the oldest beyond this are dropped. */
        private const val KEEP_PER_USER = 500
        private const val WAKE_MS = 10 * 60_000L
        val TYPES = setOf("move", "copy", "trash", "delete", "emptyTrash", "extract", "compress")
        private val CODES = setOf(
            "conflict", "read_only", "outside_scope", "protected", "not_found", "os_denied", "no_space",
            "unsupported_archive", "bad_archive", "cancelled", "internal",
        )

        /** Maps an operation failure onto the contract's stable task error codes. */
        fun errorCode(t: Throwable): String = when {
            t is CancelledOpException -> "cancelled"
            t is FileOpException && (t.code == "exists" || t.code == "conflict") -> "conflict"
            t is FileOpException && t.code in CODES -> t.code
            isNoSpace(t) -> "no_space"
            else -> "internal"
        }

        private fun isNoSpace(t: Throwable): Boolean {
            var c: Throwable? = t
            while (c != null) {
                val m = c.message.orEmpty()
                if (c is IOException && ("ENOSPC" in m || "No space left" in m)) return true
                c = c.cause
            }
            return false
        }
    }

    /** One task; also the [OpControl] its operation reports to. */
    inner class Task(val id: String, val userId: Long, val type: String, val name: String, val unit: String) : OpControl {
        @Volatile var status = "queued"
        val processed = AtomicLong()
        @Volatile var total = 0L
        val startedAt = clock()
        @Volatile var finishedAt: Long? = null
        @Volatile var error: String? = null
        @Volatile var errorCode: String? = null
        @Volatile var resultIds: List<String> = emptyList()
        @Volatile var cancelRequested = false
        var job: Job? = null

        override fun check() { if (cancelRequested) throw CancelledOpException() }
        override fun bytes(n: Long) { if (unit == "bytes") processed.addAndGet(n) }
        override fun item() { if (unit == "items") processed.incrementAndGet() }

        val active get() = status == "queued" || status == "running"

        /** Moves to a final state once; false when it already was final. */
        fun finish(st: String, err: String? = null, code: String? = null, results: List<String> = emptyList()): Boolean = synchronized(this) {
            if (!active) return false
            error = err
            errorCode = code
            resultIds = if (st == "done") results else emptyList()
            finishedAt = clock()
            status = st
            true
        }

        fun snapshot() = TaskJson(
            id, type, status, name, processed.get(), total, unit, FilesService.iso(startedAt), finishedAt?.let { FilesService.iso(it) },
            error, errorCode, resultIds,
        )
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val slots = Semaphore(MAX_RUNNING)
    private val tasks = mutableListOf<Task>() // oldest first, guarded by itself
    private val rng = SecureRandom()
    private val awake = MutableStateFlow(false)

    init {
        if (wake != null) scope.launch {
            awake.collectLatest { on ->
                if (on) try {
                    while (true) {
                        wake.hold(WAKE_MS)
                        delay(WAKE_MS / 2)
                    }
                } finally {
                    wake.release()
                }
            }
        }
    }

    private fun updateAwake() = synchronized(tasks) { awake.value = tasks.any { it.status == "running" } }

    /** Queues [body]; it returns the result ids. */
    private fun submit(userId: Long, type: String, name: String, unit: String, total: Long = 0, body: suspend (Task) -> List<String>): TaskJson {
        val id = "k" + ByteArray(8).also(rng::nextBytes).joinToString("") { "%02x".format(it) }
        val t = Task(id, userId, type, name, unit).also { it.total = total }
        synchronized(tasks) { tasks += t }
        prune(userId)
        t.job = scope.launch {
            slots.withPermit {
                synchronized(t) {
                    if (!t.active || t.cancelRequested) {
                        t.finish("cancelled")
                        return@withPermit
                    }
                    t.status = "running"
                }
                updateAwake()
                try {
                    val results = body(t)
                    t.finish("done", results = results) // a cancel that came after the last check changes nothing
                } catch (x: Throwable) {
                    val code = errorCode(x)
                    if (code == "cancelled" || t.cancelRequested && x is kotlinx.coroutines.CancellationException) {
                        t.finish("cancelled")
                    } else {
                        if (code == "internal") AppLog.e("Task $type failed", x)
                        val msg = when {
                            x is FileOpException -> x.message ?: "The task failed."
                            code == "no_space" -> "There is not enough free space."
                            else -> "The task failed."
                        }
                        t.finish("error", msg, code)
                    }
                } finally {
                    updateAwake()
                }
            }
        }
        return t.snapshot()
    }

    fun list(userId: Long): List<TaskJson> {
        prune(userId)
        return synchronized(tasks) { tasks.filter { it.userId == userId } }.asReversed().map { it.snapshot() }
    }

    fun get(userId: Long, id: String): TaskJson = find(userId, id).snapshot()

    /** Cancels a queued or running task; waits briefly for a running one to stop between blocks. */
    suspend fun cancel(userId: Long, id: String): TaskJson {
        val t = find(userId, id)
        if (!requestCancel(t)) throw FileOpException(409, "invalid_state", "The task has already finished.")
        withTimeoutOrNull(5_000) { t.job?.join() }
        return t.snapshot()
    }

    /** Removes a task, cancelling it first when it is active. */
    fun delete(userId: Long, id: String) {
        val t = find(userId, id)
        requestCancel(t)
        synchronized(tasks) { tasks.remove(t) }
    }

    /** Cancels every active task (the server is stopping). */
    fun stop() {
        synchronized(tasks) { tasks.toList() }.forEach { requestCancel(it) }
        updateAwake()
    }

    private fun requestCancel(t: Task): Boolean {
        synchronized(t) {
            if (!t.active) return false
            t.cancelRequested = true
            if (t.status == "queued") t.finish("cancelled")
        }
        return true
    }

    private fun find(userId: Long, id: String): Task {
        prune(userId)
        return synchronized(tasks) { tasks.firstOrNull { it.userId == userId && it.id == id } }
            ?: throw FileOpException(404, "not_found", "This task no longer exists.")
    }

    /** Drops the oldest finished tasks beyond [KEEP_PER_USER] per user. */
    private fun prune(userId: Long) {
        synchronized(tasks) {
            val finished = tasks.filter { it.userId == userId && !it.active }
            if (finished.size > KEEP_PER_USER) tasks.removeAll(finished.sortedBy { it.finishedAt ?: 0 }.take(finished.size - KEEP_PER_USER).toSet())
        }
    }

    private fun describe(names: List<String>) = if (names.size == 1) names[0] else "${names.size} items"

    // ── task types ──

    /** `move` / `copy`: same checks as the synchronous routes. */
    fun startTransfer(
        user: User, actor: Actor, mode: String, ids: List<String>, destId: String?, resolution: String?, names: Map<String, String> = emptyMap(),
        choices: Map<String, ItemChoice> = emptyMap(),
    ): TaskJson {
        val (dest, sources) = files.checkTransfer(user, ids, destId, mode, resolution, names, choices)
        val renames = mode == "move" && sources.all { it.provider === dest.provider && it.provider.info.nativeRenameMove }
        val unit = if (renames) "items" else "bytes"
        val name = describe(sources.map { it.entry.name.ifEmpty { it.provider.info.name } })
        return submit(user.id, mode, name, unit, if (renames) sources.size.toLong() else 0) { t ->
            if (!renames) t.total = sources.sumOf { FilesService.io { files.treeBytes(it.provider, it.loc, it.entry, t) } }
            ops.transfer(user, actor, ids, destId, mode, resolution, names, t, choices).map { it.item.id }
        }
    }

    /** `trash` (permanent = false) and `delete` (permanent; accepts trash ids). */
    suspend fun startDelete(user: User, actor: Actor, ids: List<String>, permanent: Boolean): TaskJson {
        val plan = ops.planDelete(user, ids, permanent)
        val names = plan.trashed.map { it.name } + plan.live.map { it.entry.name }
        return submit(user.id, if (permanent) "delete" else "trash", describe(names), "items", plan.count.toLong()) { t ->
            ops.runDelete(plan, user, actor, t)
            emptyList()
        }
    }

    suspend fun startEmptyTrash(user: User, actor: Actor): TaskJson {
        val entries = ops.trashToEmpty(user)
        return submit(user.id, "emptyTrash", "Trash", "items", entries.size.toLong()) { t ->
            ops.emptyTrash(entries, actor, t)
            emptyList()
        }
    }

    /** `extract`: into a new folder named after the archive, in [destId] (default: the archive's folder). */
    fun startExtract(user: User, actor: Actor, itemId: String, destId: String?, name: String? = null): TaskJson {
        val src = files.resolve(user, itemId)
        if (src.entry.isDirectory) throw FileOpException(400, "unsupported_archive", "This item is not an archive.")
        val format = ArchiveFormat.of(src.entry.name) ?: throw FileOpException(400, "unsupported_archive", "This archive type is not supported.")
        val dest = destFolder(user, destId, src.loc)
        files.checkWriteInto(dest.provider)
        // An explicit folder name must be valid and free; it is never made unique.
        val chosen = name?.trim()?.takeIf { it.isNotEmpty() }
        if (name != null && (chosen == null || !PathRules.isValidName(chosen))) throw FileOpException(400, "invalid_name", "\"$name\" is not a valid name.")
        if (chosen != null) {
            val target = dest.loc.child(chosen)
            if (PathRules.isForbidden(target.rel)) throw FileOpException(403, "protected", "This location is not accessible.")
            if (FilesService.io { dest.provider.stat(target.rel) } != null) {
                throw FileOpException(409, "conflict", "An item with this name already exists.", listOf(MoveConflict(ItemIds.encode(src.loc), chosen, ItemIds.encode(target))))
            }
        }
        return submit(user.id, "extract", src.entry.name, "bytes") { t -> listOf(extract(user, actor, src, format, dest, t, chosen)) }
    }

    /** `compress`: a ZIP named [name] (".zip" added) in [destId] (default: the first item's folder). */
    fun startCompress(user: User, actor: Actor, ids: List<String>, destId: String?, name: String, format: CompressFormat = CompressFormat.ZIP, level: CompressLevel = CompressLevel.NORMAL): TaskJson {
        val sources = ids.map { files.resolve(user, it) }
        var zipName = name.trim()
        if (!zipName.endsWith(format.ext, ignoreCase = true)) zipName += format.ext
        if (!PathRules.isValidName(zipName) || zipName.equals(format.ext, ignoreCase = true)) {
            throw FileOpException(400, "invalid_name", "\"$name\" is not a valid name.")
        }
        val dest = destFolder(user, destId, sources.first().loc)
        files.checkWriteInto(dest.provider)
        if (PathRules.isForbidden(dest.loc.child(zipName).rel)) throw FileOpException(403, "protected", "This location is not accessible.")
        return submit(user.id, "compress", zipName, "bytes") { t -> listOf(compress(user, actor, sources, dest, zipName, format, level, t)) }
    }

    /** [destId], or the folder containing [of]; the virtual top level is refused like other writes. */
    private fun destFolder(user: User, destId: String?, of: Location): Resolved {
        val id = destId?.takeIf { it.isNotEmpty() } ?: of.parent?.let(ItemIds::encode)
        return id?.let { files.resolveFolder(user, it) }
            ?: throw FileOpException(403, "read_only", "Items cannot be placed at the top level. Choose a volume or folder.")
    }

    // ── archives ──

    private suspend fun extract(user: User, actor: Actor, src: Resolved, format: ArchiveFormat, dest: Resolved, t: Task, chosen: String? = null): String {
        val p = src.provider
        fun reader() = Archives.open(format, src.entry.name, src.entry.size) { FilesService.io { p.openRead(src.loc.rel) } }
        val free = freeSpace(dest.provider)
        // Pass 1: every name is checked (nothing is written for a bad archive) and the sizes add up.
        val dirs = HashSet<String>()
        val filesSeen = HashSet<String>()
        var total = 0L
        reader().use { r ->
            while (true) {
                t.check()
                val e = r.next() ?: break
                val parents = e.path.split('/').let { s -> (1 until s.size).map { s.take(it).joinToString("/") } }
                if (parents.any { it in filesSeen } || (e.isDir && e.path in filesSeen) || (!e.isDir && e.path in dirs)) {
                    throw badArchive("The archive contains a file and a folder with the same name.")
                }
                dirs += parents
                if (e.isDir) { dirs += e.path; continue }
                if (!filesSeen.add(e.path)) continue
                // ZIP and gzip sizes are not always declared: the content is counted.
                val size = if (format == ArchiveFormat.TAR || format == ArchiveFormat.TGZ) e.size else count(r.data, t)
                total += size
                if (total > free) throw FileOpException(507, "no_space", "There is not enough free space to extract this archive.")
            }
        }
        t.total = total
        // Pass 2: write into a new folder.
        val dp = dest.provider
        val folderName = chosen ?: files.uniqueIfTaken(dp, dest.loc, format.stem(src.entry.name).let { if (PathRules.isValidName(it)) it else "archive" }, true)
        FilesService.io { dp.mkdir(dest.loc.rel, folderName) }
        val folder = dest.loc.child(folderName)
        val made = HashSet<String>()
        val written = HashSet<String>()
        fun ensureDir(rel: String) {
            if (rel.isEmpty() || rel in made) return
            ensureDir(rel.substringBeforeLast('/', ""))
            val loc = folder.child(rel)
            if (FilesService.io { dp.stat(loc.rel) } == null) FilesService.io { dp.mkdir(loc.parent!!.rel, loc.name) }
            made += rel
        }
        reader().use { r ->
            while (true) {
                t.check()
                val e = r.next() ?: break
                if (PathRules.isForbidden(folder.child(e.path).rel)) continue
                if (e.isDir) { ensureDir(e.path); continue }
                if (!written.add(e.path)) continue // repeated entry: the first one wins
                val parent = e.path.substringBeforeLast('/', "")
                ensureDir(parent)
                val target = folder.child(e.path)
                FilesService.io {
                    dp.writeNew(target.parent!!.rel, target.name, e.modifiedAt.takeIf { it > 0 }) { out -> copyStream(r.data, out, t) }
                }
            }
        }
        val id = ItemIds.encode(folder)
        ops.logCreated(actor, folder, isDir = true, details = mapOf("extractedFrom" to src.entry.name))
        return id
    }

    private fun count(input: java.io.InputStream, t: Task): Long {
        val buf = ByteArray(COPY_BLOCK)
        var n = 0L
        while (true) {
            t.check()
            val k = input.read(buf)
            if (k < 0) return n
            n += k
        }
    }

    private fun writeTar(tar: TarWriter, items: List<ZipItem>, t: Task) {
        for (i in items) {
            t.check()
            if (i.isDir) tar.dir(i.path, i.modifiedAt)
            else i.provider.openRead(i.loc.rel).use { input ->
                // The size in the header is fixed: exactly that many bytes are copied.
                tar.file(i.path, i.size, i.modifiedAt) { o -> copyStream(BoundedInput(input, i.size), o, t) }
            }
        }
        tar.finish()
    }

    /** Reads at most [limit] bytes, so a file that grows during the walk still matches its header. */
    private class BoundedInput(input: java.io.InputStream, private var limit: Long) : java.io.FilterInputStream(input) {
        override fun read(): Int = if (limit <= 0) -1 else super.read().also { if (it >= 0) limit-- }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (limit <= 0) return -1
            return super.read(b, off, minOf(len.toLong(), limit).toInt()).also { if (it > 0) limit -= it }
        }
    }

    private class ZipItem(val provider: StorageProvider, val loc: Location, val path: String, val isDir: Boolean, val size: Long, val modifiedAt: Long)

    private suspend fun compress(user: User, actor: Actor, sources: List<Resolved>, dest: Resolved, zipName: String, format: CompressFormat, level: CompressLevel, t: Task): String {
        // Walk first (links and special files are skipped), so the total is known before writing.
        val items = ArrayList<ZipItem>()
        val used = HashSet<String>()
        for (s in sources) {
            t.check()
            val top = FilesService.io { s.provider.scanStat(s.loc.rel) } ?: continue // a link
            var base = s.entry.name.ifEmpty { s.provider.info.name }
            var n = 2
            while (base in used) base = "${s.entry.name.ifEmpty { s.provider.info.name }} (${n++})"
            used += base
            items += ZipItem(s.provider, s.loc, base, top.isDirectory, top.size, top.modifiedAt)
            if (!top.isDirectory) continue
            val stack = ArrayDeque(listOf(s.loc to base))
            while (stack.isNotEmpty()) {
                t.check()
                val (dir, path) = stack.removeLast()
                val kids = FilesService.io { runCatching { s.provider.scanList(dir.rel, null) }.getOrDefault(emptyList()) }
                for (k in kids.sortedBy { it.name }) {
                    val loc = dir.child(k.name)
                    if (k.name.startsWith(".lanova-part-") || PathRules.isForbidden(loc.rel)) continue
                    items += ZipItem(s.provider, loc, "$path/${k.name}", k.isDirectory, k.size, k.modifiedAt)
                    if (k.isDirectory) stack.addLast(loc to "$path/${k.name}")
                }
            }
        }
        t.total = items.filter { !it.isDir }.sumOf { it.size }
        val dp = dest.provider
        val finalName = files.uniqueIfTaken(dp, dest.loc, zipName, false)
        FilesService.io {
            dp.writeNew(dest.loc.rel, finalName) { out ->
                if (format != CompressFormat.ZIP) {
                    val gz = if (format == CompressFormat.TGZ) object : java.util.zip.GZIPOutputStream(out, 64 * 1024) { init { def.setLevel(level.deflate) } } else null
                    writeTar(TarWriter((gz ?: out).buffered(64 * 1024)), items, t) // finish() flushes the buffer
                    gz?.finish()
                    out.flush()
                    return@writeNew
                }
                val zip = ZipOutputStream(out, Charsets.UTF_8)
                zip.setMethod(ZipOutputStream.DEFLATED)
                // "store" is deflate at level 0: no compression, without reading every file twice for its checksum.
                zip.setLevel(level.deflate)
                for (i in items) {
                    t.check()
                    if (i.isDir) {
                        zip.putNextEntry(ZipEntry("${i.path}/").apply { if (i.modifiedAt > 0) time = i.modifiedAt })
                        zip.closeEntry()
                        continue
                    }
                    zip.putNextEntry(ZipEntry(i.path).apply { if (i.modifiedAt > 0) time = i.modifiedAt })
                    i.provider.openRead(i.loc.rel).use { copyStream(it, zip, t) }
                    zip.closeEntry()
                }
                zip.finish()
                zip.flush()
            }
        }
        val loc = dest.loc.child(finalName)
        ops.logCreated(actor, loc, isDir = false, details = mapOf("compressed" to sources.size))
        return ItemIds.encode(loc)
    }
}
