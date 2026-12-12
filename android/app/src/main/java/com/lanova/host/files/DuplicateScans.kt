package com.lanova.host.files

import com.lanova.host.auth.User
import com.lanova.host.log.AppLog
import com.lanova.host.server.scopePaths
import com.lanova.host.storage.AccessMethod
import com.lanova.host.storage.Entry
import com.lanova.host.storage.Location
import com.lanova.host.storage.PathRules
import com.lanova.host.storage.Scopes
import com.lanova.host.storage.StorageProvider
import com.lanova.host.storage.StorageSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicInteger

/** DuplicateScan (docs/API.md), field-for-field. */
@Serializable
data class DuplicateScanJson(
    val id: String,
    val folderIds: List<String>,
    val folderNames: List<String>,
    val folderId: String,
    val folderName: String,
    val mode: String,
    /** What an `empty` scan looks for ("files", "folders"); null for other modes. */
    val empty: List<String>?,
    /** Smallest size in bytes a `large` scan lists; null for other modes. */
    val minSize: Long?,
    val status: String,
    val phase: String,
    val processed: Int,
    val total: Int,
    val filesFound: Int,
    val skipped: Int,
    val groupCount: Int,
    val duplicateCount: Int,
    val reclaimableBytes: Long,
    val truncated: Boolean,
    val startedAt: String,
    val finishedAt: String?,
    val error: String?,
)

/** Keeps the device's CPU awake; [hold] expires by itself unless renewed. */
interface ScanWake {
    fun hold(timeoutMs: Long)
    fun release()
}

data class DuplicateLimits(val files: Int = 500_000, val images: Int = 20_000, val groups: Int = 2_000, val large: Int = 10_000)

/** One file of a result group. [print] is null for exact scans; [exactSet] 0 = no identical twin. */
class DuplicateEntry(val loc: Location, val size: Long, val modifiedAt: Long, val print: Fingerprint?, val exactSet: Int)

/** [kind] is set for `empty` ("emptyFile" / "emptyFolder") and `large` ("largeFile") scans; null for exact and visual groups. */
class DuplicateGroupEntry(val id: String, val items: List<DuplicateEntry>, val kind: String? = null)

/** A result item that still exists unchanged. */
class LiveDuplicate(val resolved: Resolved, val similarity: Int, val width: Int?, val height: Int?, val exactSet: Int?)
class LiveDuplicateGroup(val id: String, val exact: Boolean, val items: List<LiveDuplicate>, val kind: String = if (exact) "exact" else "visual")

/**
 * Background duplicate scans (docs/API.md "Duplicate scans"), in memory only. They read through
 * [StorageProvider] and never change anything. Same rules as desktop/internal/dups.
 */
class DuplicateScans(
    private val storage: StorageSource,
    private val clock: () -> Long = System::currentTimeMillis,
    private val limits: DuplicateLimits = DuplicateLimits(),
    private val sampler: ImageSampler = AndroidImageSampler,
    private val wake: ScanWake? = null,
) {
    companion object {
        const val EXACT = "exact"
        const val VISUAL = "visual"
        const val EMPTY = "empty"
        const val EMPTY_FILES = "files"
        const val EMPTY_FOLDERS = "folders"
        const val KIND_EMPTY_FILE = "emptyFile"
        const val KIND_EMPTY_FOLDER = "emptyFolder"
        const val LARGE = "large"
        const val KIND_LARGE_FILE = "largeFile"
        /** Bounds of `minSize` for `large` scans: 1 MiB to 1 TiB. */
        const val MIN_LARGE = 1L shl 20
        const val MAX_LARGE = 1L shl 40
        /** Most items per kind an `empty` scan reports. */
        const val MAX_EMPTY = 10_000
        /** Most folders one scan accepts. */
        const val MAX_FOLDERS = 20

        /** [roots] without repeats and without locations inside another one (same volume), in their order. */
        fun outermost(roots: List<Location>): List<Location> {
            fun inside(a: Location, b: Location) =
                a.volumeId == b.volumeId && (b.rel.isEmpty() || a.rel == b.rel || a.rel.startsWith(b.rel + "/"))
            val unique = roots.distinct()
            return unique.filter { a -> unique.none { b -> b != a && inside(a, b) } }
        }
        private const val HEAD_BYTES = 64 * 1024L
        private const val BLOCK_BYTES = 256 * 1024L
        private const val MAX_RUNNING = 2
        private const val DECODERS = 2
        private const val WAKE_MS = 10 * 60_000L
        private const val KEEP_PER_USER = 10
        private const val KEEP_MS = 24 * 3600_000L
        private val IMAGE_EXTS = setOf("jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "bmp", "heic", "heif", "avif")
        private val ACTIVE = setOf("queued", "running", "paused")
        private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
    }

    /** A listed folder, shared by its files to keep 500 000 entries small. */
    private class Dir(val provider: StorageProvider, val loc: Location, val ref: String?)

    private class Found(val dir: Dir, val name: String, val size: Long, val mod: Long, private val ownRef: String?) {
        val loc get() = dir.loc.child(name)
        /** Document ids of real folders are "<parent>/<name>": rebuilt instead of stored. */
        val ref get() = ownRef ?: dir.ref?.let { "$it/$name" }
        val key get() = "${dir.loc.volumeId}:${dir.loc.rel}/$name"
    }

    private class Picture(val file: Found, val print: Fingerprint)

    /** State of one scan. The monitor guards fields only and is never held during IO. */
    private inner class Scan(val userId: Long, first: DuplicateScanJson, val roots: List<Location>) {
        private var info = first
        private var finished = 0L
        private var groups: List<DuplicateGroupEntry> = emptyList()
        private val paused = MutableStateFlow(false)
        private val turn = Mutex()
        @Volatile private var holdsSlot = false
        @Volatile private var running = false
        lateinit var job: Job

        val id = first.id
        val mode = first.mode

        @Synchronized fun snapshot() = info
        @Synchronized fun result() = info to groups
        @Synchronized fun isRunning() = info.status == "running"
        @Synchronized fun isActive() = info.status in ACTIVE
        @Synchronized fun expired(now: Long) = info.status !in ACTIVE && now - finished > KEEP_MS
        /** Progress; ignored once the scan ended, so a late decode never changes a finished scan. */
        @Synchronized fun update(fn: (DuplicateScanJson) -> DuplicateScanJson) { if (info.status in ACTIVE) info = fn(info) }

        fun step(skipped: Boolean) = update { it.copy(processed = it.processed + 1, skipped = it.skipped + if (skipped) 1 else 0) }
        fun phase(name: String, total: Int) = update { it.copy(phase = name, processed = 0, total = total) }

        /** Ends the scan; false when it already ended. */
        @Synchronized fun end(status: String, error: String? = null): Boolean {
            if (info.status !in ACTIVE) return false
            finished = clock()
            info = info.copy(status = status, error = error, finishedAt = FilesService.iso(finished))
            return true
        }

        /** False unless running: a scan paused during its last step finishes after it is resumed. */
        @Synchronized fun finish(result: List<DuplicateGroupEntry>, cut: Boolean): Boolean {
            if (info.status != "running") return false
            groups = result
            info = if (mode == EMPTY) info.copy(
                truncated = info.truncated || cut, groupCount = result.size, duplicateCount = result.sumOf { it.items.size },
                reclaimableBytes = 0,
            ) else if (mode == LARGE) info.copy(
                truncated = info.truncated || cut, groupCount = result.size, duplicateCount = result.sumOf { it.items.size },
                reclaimableBytes = result.sumOf { g -> g.items.sumOf { it.size } },
            ) else info.copy(
                truncated = info.truncated || cut, groupCount = result.size, duplicateCount = result.sumOf { it.items.size - 1 },
                reclaimableBytes = result.sumOf { g -> reclaimable(g.items) },
            )
            return end("done")
        }

        fun cancel(): Boolean = end("cancelled").also { if (it) job.cancel() }

        @Synchronized fun pause(): Boolean {
            if (info.status != "running" && info.status != "queued") return false
            info = info.copy(status = "paused")
            running = false
            paused.value = true
            return true
        }

        /** Always back to the queue: pausing gave the worker slot away. */
        @Synchronized fun resume(): Boolean {
            if (info.status != "paused") return false
            info = info.copy(status = "queued")
            paused.value = false
            return true
        }

        /** Starts or continues with a worker slot; false when paused or ended meanwhile. */
        @Synchronized private fun begin(): Boolean {
            if (info.status != "queued") return false
            info = info.copy(status = "running")
            running = true
            return true
        }

        /**
         * Called between files and read blocks; throws when cancelled. While the scan is not running it gives its
         * worker slot back, waits until resumed and then for a free slot. Several decoders may call it at once.
         */
        suspend fun checkpoint() {
            currentCoroutineContext().ensureActive()
            if (running) return
            turn.withLock {
                while (!running) {
                    currentCoroutineContext().ensureActive()
                    if (paused.value) {
                        releaseSlot()
                        paused.first { !it }
                    }
                    if (!holdsSlot) {
                        slots.acquire()
                        holdsSlot = true
                    }
                    if (begin()) updateAwake()
                }
            }
        }

        /** Only from [checkpoint] (under [turn]) and after all workers ended. */
        fun releaseSlot() {
            if (holdsSlot) {
                holdsSlot = false
                slots.release()
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val slots = Semaphore(MAX_RUNNING)
    private val scans = mutableListOf<Scan>() // oldest first, guarded by itself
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

    /** Awake only while a scan is running (not queued or paused). Never call it holding a scan's monitor. */
    private fun updateAwake() = synchronized(scans) { awake.value = scans.any { it.isRunning() } }

    private fun reclaimable(items: List<DuplicateEntry>) = items.sumOf { it.size } - items[0].size

    /** Queues a scan of [roots] (already authorized locations). */
    fun start(userId: Long, folderId: String, folderName: String, mode: String, roots: List<Location>): DuplicateScanJson =
        start(userId, listOf(folderId), listOf(folderName), mode, roots)

    /**
     * Queues a scan of [roots] (already authorized locations) for the requested [folderIds] / [folderNames].
     * Roots inside another root (or repeated) are dropped, so every folder is listed once.
     */
    fun start(
        userId: Long, folderIds: List<String>, folderNames: List<String>, mode: String, roots: List<Location>,
        empty: List<String>? = null,
        minSize: Long? = null,
    ): DuplicateScanJson {
        require(folderIds.isNotEmpty() && folderIds.size == folderNames.size)
        val wanted = if (mode != EMPTY) null else (empty ?: listOf(EMPTY_FILES, EMPTY_FOLDERS)).distinct()
        require(wanted == null || (wanted.isNotEmpty() && wanted.all { it == EMPTY_FILES || it == EMPTY_FOLDERS }))
        val least = if (mode != LARGE) null else requireNotNull(minSize).also { require(it in MIN_LARGE..MAX_LARGE) }
        val s = Scan(
            userId,
            DuplicateScanJson(
                id = hex(ByteArray(12).also(rng::nextBytes)), folderIds = folderIds, folderNames = folderNames,
                folderId = folderIds[0], folderName = folderNames[0], mode = mode, empty = wanted, minSize = least, status = "queued",
                phase = "listing", processed = 0, total = 0, filesFound = 0, skipped = 0, groupCount = 0, duplicateCount = 0,
                reclaimableBytes = 0, truncated = false, startedAt = FilesService.iso(clock()), finishedAt = null, error = null,
            ),
            outermost(roots),
        )
        s.job = scope.launch(start = CoroutineStart.LAZY) { run(s) }
        synchronized(scans) { scans += s }
        prune(userId)
        s.job.start()
        return s.snapshot()
    }

    fun list(userId: Long): List<DuplicateScanJson> {
        prune(userId)
        return synchronized(scans) { scans.filter { it.userId == userId } }.asReversed().map { it.snapshot() }
    }

    /** pause, resume or cancel. */
    fun control(userId: Long, id: String, action: String): DuplicateScanJson {
        val s = find(userId, id)
        val ok = when (action) {
            "pause" -> s.pause()
            "resume" -> s.resume()
            "cancel" -> s.cancel()
            else -> false
        }
        if (!ok) throw FileOpException(409, "invalid_state", "The scan cannot do that now.")
        updateAwake()
        return s.snapshot()
    }

    fun delete(userId: Long, id: String) {
        val s = find(userId, id)
        s.cancel()
        synchronized(scans) { scans.remove(s) }
        updateAwake()
    }

    /** Cancels every active scan (the server is stopping). */
    fun stop() {
        synchronized(scans) { scans.toList() }.forEach { it.cancel() }
        updateAwake()
    }

    private fun find(userId: Long, id: String): Scan {
        prune(userId)
        return synchronized(scans) { scans.firstOrNull { it.userId == userId && it.id == id } }
            ?: throw FileOpException(404, "not_found", "This scan no longer exists.")
    }

    /** Drops finished scans after 24 h, and the oldest finished ones when a user has more than 10. */
    private fun prune(userId: Long) {
        val now = clock()
        synchronized(scans) {
            scans.removeAll { it.expired(now) }
            val extra = scans.count { it.userId == userId } - KEEP_PER_USER
            if (extra > 0) scans.removeAll(scans.filter { it.userId == userId && !it.isActive() }.take(extra))
        }
    }

    /** The scan and its groups, re-checked against [user]'s current locations and the disk. */
    fun get(user: User, id: String): Pair<DuplicateScanJson, List<LiveDuplicateGroup>> {
        val (info, groups) = find(user.id, id).result()
        val disk = DiskCheck()
        return info to groups.mapNotNull { g ->
            if (g.kind == KIND_LARGE_FILE) {
                // Large files: kept while they still exist unchanged; the group stays with 1 item.
                val live = g.items.mapNotNull { e ->
                    if (PathRules.isForbidden(e.loc.rel) || !Scopes.allows(user.allAccess, user.scopePaths, e.loc)) null
                    else disk.unchanged(e)?.let { LiveDuplicate(it, 100, null, null, null) }
                }
                return@mapNotNull if (live.isEmpty()) null else LiveDuplicateGroup(g.id, false, live, g.kind)
            }
            if (g.kind != null) {
                // Empty items: kept while they still exist and are still empty.
                val live = g.items.mapNotNull { e ->
                    if (PathRules.isForbidden(e.loc.rel) || !Scopes.allows(user.allAccess, user.scopePaths, e.loc)) null
                    else disk.stillEmpty(e, g.kind == KIND_EMPTY_FOLDER)?.let { LiveDuplicate(it, 100, null, null, null) }
                }
                return@mapNotNull if (live.isEmpty()) null else LiveDuplicateGroup(g.id, false, live, g.kind)
            }
            val live = g.items.mapNotNull { e ->
                if (PathRules.isForbidden(e.loc.rel) || !Scopes.allows(user.allAccess, user.scopePaths, e.loc)) null
                else disk.unchanged(e)?.let { e to it }
            }
            val first = live.firstOrNull()?.first ?: return@mapNotNull null
            // The best item may be gone: the rest is then compared with the new first item.
            val kept = live.filter { (e, _) -> first.print == null || e.print == null || first.print.matches(e.print) }
            if (kept.size < 2) return@mapNotNull null
            val twins = kept.groupingBy { it.first.exactSet }.eachCount()
            val items = kept.map { (e, r) ->
                val similarity = if (first.print == null || e.print == null) 100 else first.print.similarity(e.print)
                LiveDuplicate(r, similarity, e.print?.width, e.print?.height, e.exactSet.takeIf { it != 0 && twins.getValue(it) > 1 })
            }
            LiveDuplicateGroup(g.id, items.all { it.exactSet != null && it.exactSet == items[0].exactSet }, items)
        }
    }

    /** Looks items up for one request. SAF folders are listed once each, because a path lookup there walks every parent. */
    private inner class DiskCheck {
        private val listed = HashMap<Location, Map<String, Entry>>()

        fun unchanged(e: DuplicateEntry): Resolved? {
            val p = storage.provider(e.loc.volumeId)?.takeIf { it.info.available } ?: return null
            val now = runCatching { if (p.info.method == AccessMethod.FILE) p.scanStat(e.loc.rel) else lookup(p, e.loc) }.getOrNull() ?: return null
            return if (now.isDirectory || now.size != e.size || now.modifiedAt != e.modifiedAt) null else Resolved(p, e.loc, now)
        }

        /** The item when it is still an empty file ([folder] false) or a folder with nothing but empty folders below it. */
        fun stillEmpty(e: DuplicateEntry, folder: Boolean): Resolved? {
            val p = storage.provider(e.loc.volumeId)?.takeIf { it.info.available } ?: return null
            if (e.loc.rel.isEmpty()) return null
            val now = runCatching { if (p.info.method == AccessMethod.FILE) p.scanStat(e.loc.rel) else lookup(p, e.loc) }.getOrNull() ?: return null
            val ok = if (folder) now.isDirectory && runCatching { emptyBelow(p, e.loc.rel, now.ref) }.getOrDefault(false)
            else !now.isDirectory && now.size == 0L
            return if (ok) Resolved(p, e.loc, now) else null
        }

        private fun emptyBelow(p: StorageProvider, rel: String, ref: String?): Boolean {
            val kids = p.scanList(rel, ref)
            if (p.scanCount(rel, ref) != kids.size) return false
            return kids.all { k ->
                val child = "$rel/${k.name}"
                k.isDirectory && !k.name.startsWith(".") && PathRules.normalize(k.name) == k.name &&
                    !PathRules.isForbidden(child) && emptyBelow(p, child, k.ref)
            }
        }

        private fun lookup(p: StorageProvider, l: Location): Entry? = l.parent?.let { children(p, it)[l.name] }

        private fun children(p: StorageProvider, dir: Location): Map<String, Entry> {
            listed[dir]?.let { return it }
            val list = if (dir.rel.isEmpty()) runCatching { p.scanList("", null) }.getOrNull()
            else lookup(p, dir)?.takeIf { it.isDirectory }?.let { d -> runCatching { p.scanList(dir.rel, d.ref) }.getOrNull() }
            return list.orEmpty().associateBy { it.name }.also { listed[dir] = it }
        }
    }

    // ── the scan itself ──

    private suspend fun run(s: Scan) {
        try {
            s.checkpoint() // queued: waits for a slot
            if (s.mode == EMPTY) {
                val groups = empties(s)
                do s.checkpoint() while (!s.finish(groups, false))
                return
            }
            if (s.mode == LARGE) {
                val (groups, cut) = large(s)
                do s.checkpoint() while (!s.finish(groups, cut))
                return
            }
            val found = scan(s).sortedByDescending(::reclaimable)
            val kept = found.take(limits.groups).mapIndexed { i, g -> DuplicateGroupEntry("g$i", g) }
            do s.checkpoint() while (!s.finish(kept, found.size > kept.size))
        } catch (e: CancellationException) {
            s.end("cancelled")
            throw e
        } catch (t: Throwable) { // also OutOfMemoryError: a scan must not take the server down
            AppLog.e("Duplicate scan failed", t)
            s.end("error", "The scan failed unexpectedly.")
        } finally {
            s.releaseSlot()
            updateAwake()
        }
    }

    private suspend fun scan(s: Scan): List<List<DuplicateEntry>> {
        val files = list(s)
        return if (s.mode == VISUAL) visual(s, files) else exact(s, files)
    }

    /**
     * Absolute path of a volume's root when known. Volumes may overlap (a picked folder inside shared storage or
     * inside another picked folder); one file must never be reported as a duplicate of itself.
     */
    private fun basePath(p: StorageProvider): String? {
        val m = p.info.mountPath.trimEnd('/')
        if (p.info.method == AccessMethod.FILE) return m
        // "home" is the document provider's alias of Documents, not a real path.
        return m.takeIf { java.io.File(it).isAbsolute && it != "/storage/home" && !it.startsWith("/storage/home/") }
    }

    private suspend fun list(s: Scan): MutableList<Found> {
        val out = ArrayList<Found>()
        val visited = HashSet<String>()
        val limit = if (s.mode == VISUAL) limits.images else limits.files
        val least = s.snapshot().minSize ?: 0L
        var listed = 0
        for (root in s.roots) {
            val p = storage.provider(root.volumeId)?.takeIf { it.info.available } ?: continue
            val base = basePath(p)
            val stack = ArrayDeque(listOf(Dir(p, root, null)))
            while (stack.isNotEmpty()) {
                s.checkpoint()
                val dir = stack.removeLast()
                val path = if (base == null || s.roots.size < 2) null else if (dir.loc.rel.isEmpty()) base else "$base/${dir.loc.rel}"
                if (path != null && path in visited) continue
                val kids = try {
                    p.scanList(dir.loc.rel, dir.ref)
                } catch (_: Exception) {
                    s.update { it.copy(skipped = it.skipped + 1) }
                    continue
                }
                if (path != null) visited += path
                for (k in kids) {
                    if (k.name.startsWith(".") || PathRules.normalize(k.name) != k.name) continue
                    val loc = dir.loc.child(k.name)
                    if (PathRules.isForbidden(loc.rel)) continue
                    if (k.isDirectory) {
                        stack.addLast(Dir(p, loc, k.ref))
                        continue
                    }
                    if (k.size <= 0 || (s.mode == VISUAL && FileKinds.extension(k.name) !in IMAGE_EXTS)) continue
                    s.checkpoint()
                    if (listed >= limit) {
                        s.update { it.copy(truncated = true) }
                        return out
                    }
                    listed++
                    s.update { it.copy(processed = it.processed + 1, filesFound = it.filesFound + 1) }
                    if (k.size < least) continue
                    val derived = dir.ref != null && k.ref == "${dir.ref}/${k.name}"
                    out += Found(dir, k.name, k.size, k.modifiedAt, if (derived) null else k.ref)
                }
            }
        }
        return out
    }

    /**
     * `empty` scans: empty files (size 0) and the topmost empty folder of each branch. A folder is empty when nothing
     * below it is a file, link or special file; hidden entries, Lanova's trash and protected trees count as content.
     * The chosen folders themselves are never listed.
     */
    private suspend fun empties(s: Scan): List<DuplicateGroupEntry> {
        val want = s.snapshot().empty.orEmpty()
        val files = ArrayList<DuplicateEntry>()
        val folders = ArrayList<DuplicateEntry>()
        val visited = HashSet<String>()
        var listed = 0
        var stopped = false

        fun add(to: MutableList<DuplicateEntry>, e: DuplicateEntry) {
            if (to.size < MAX_EMPTY) to += e else s.update { it.copy(truncated = true) }
        }

        /** True when [dir] is empty; its empty subfolders are then reported by the caller instead. */
        suspend fun walk(base: String?, dir: Dir, top: Boolean): Boolean {
            s.checkpoint()
            if (stopped) return false
            val p = dir.provider
            val path = if (base == null || s.roots.size < 2) null else if (dir.loc.rel.isEmpty()) base else "$base/${dir.loc.rel}"
            if (path != null && path in visited) return false
            val kids = try {
                p.scanList(dir.loc.rel, dir.ref)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                s.update { it.copy(skipped = it.skipped + 1) }
                return false
            }
            if (path != null) visited += path
            // Links and special files are left out of scanList but still make a folder non-empty.
            var empty = runCatching { p.scanCount(dir.loc.rel, dir.ref) }.getOrDefault(kids.size) == kids.size
            val emptyKids = ArrayList<DuplicateEntry>()
            for (k in kids) {
                if (stopped) { empty = false; break }
                val loc = dir.loc.child(k.name)
                if (k.name.startsWith(".") || PathRules.normalize(k.name) != k.name || PathRules.isForbidden(loc.rel)) {
                    empty = false
                    continue
                }
                if (listed >= limits.files) {
                    s.update { it.copy(truncated = true) }
                    stopped = true
                    empty = false
                    break
                }
                listed++
                s.update { it.copy(processed = it.processed + 1, filesFound = it.filesFound + 1) }
                if (k.isDirectory) {
                    if (walk(base, Dir(p, loc, k.ref), false)) emptyKids += DuplicateEntry(loc, 0, k.modifiedAt, null, 0)
                    else empty = false
                } else {
                    empty = false
                    if (k.size == 0L && EMPTY_FILES in want) add(files, DuplicateEntry(loc, 0, k.modifiedAt, null, 0))
                }
            }
            if (empty && !top) return true
            if (EMPTY_FOLDERS in want) emptyKids.forEach { add(folders, it) }
            return false
        }

        for (root in s.roots) {
            val p = storage.provider(root.volumeId)?.takeIf { it.info.available } ?: continue
            walk(basePath(p), Dir(p, root, null), true)
        }
        val order = compareBy<DuplicateEntry>({ it.loc.volumeId }, { it.loc.parent?.rel ?: "" }, { it.loc.name.lowercase() }, { it.loc.name })
        val out = ArrayList<DuplicateGroupEntry>()
        if (EMPTY_FILES in want && files.isNotEmpty()) out += DuplicateGroupEntry("g${out.size}", files.sortedWith(order), KIND_EMPTY_FILE)
        if (EMPTY_FOLDERS in want && folders.isNotEmpty()) out += DuplicateGroupEntry("g${out.size}", folders.sortedWith(order), KIND_EMPTY_FOLDER)
        return out
    }

    /**
     * `large` scans: listed files of at least `minSize` bytes, hard links once, largest first, then location and
     * name. Returns the group (none when nothing was found) and whether files beyond the limit were dropped.
     */
    private suspend fun large(s: Scan): Pair<List<DuplicateGroupEntry>, Boolean> {
        val files = distinctOnDisk(list(s)) { it }
        val order = compareByDescending<Found> { it.size }
            .thenBy { it.dir.loc.volumeId }.thenBy { it.dir.loc.rel }.thenBy { it.name.lowercase() }.thenBy { it.name }
        val kept = files.sortedWith(order).take(limits.large)
        if (kept.isEmpty()) return emptyList<DuplicateGroupEntry>() to false
        val items = kept.map { DuplicateEntry(it.loc, it.size, it.mod, null, 0) }
        return listOf(DuplicateGroupEntry("large", items, KIND_LARGE_FILE)) to (files.size > kept.size)
    }

    /** SHA-256 of the first [limit] bytes. */
    private suspend fun hash(s: Scan, f: Found, limit: Long): String {
        f.dir.provider.scanOpen(f.loc.rel, f.ref).use { input ->
            val md = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(minOf(BLOCK_BYTES, limit).toInt())
            var left = limit
            while (left > 0) {
                s.checkpoint()
                val n = input.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                if (n < 0) break
                md.update(buf, 0, n)
                left -= n
            }
            return hex(md.digest())
        }
    }

    /** Runs of equal size with at least two files. Sorts in place instead of building a map of 500 000 lists. */
    private fun bySize(files: MutableList<Found>): List<List<Found>> {
        files.sortBy { it.size }
        val out = mutableListOf<List<Found>>()
        var i = 0
        while (i < files.size) {
            var k = i + 1
            while (k < files.size && files[k].size == files[i].size) k++
            if (k - i > 1) out += files.subList(i, k)
            i = k
        }
        return out
    }

    /** Splits files of equal size into byte-identical sets; [onFile] runs once per file with "could not be read". */
    private suspend fun identical(s: Scan, same: List<Found>, onFile: (Boolean) -> Unit): List<List<Found>> {
        suspend fun split(files: List<Found>, limit: Long, last: Boolean): List<List<Found>> {
            val by = LinkedHashMap<String, MutableList<Found>>()
            for (f in files) {
                s.checkpoint()
                val h = try {
                    hash(s, f, limit)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    onFile(true)
                    continue
                }
                if (last) onFile(false)
                by.getOrPut(h) { mutableListOf() } += f
            }
            val (sets, single) = by.values.partition { it.size > 1 }
            if (!last) repeat(single.size) { onFile(false) }
            return sets
        }
        val small = same[0].size <= HEAD_BYTES
        var sets = split(same, HEAD_BYTES, small)
        if (!small) sets = sets.flatMap { split(it, Long.MAX_VALUE, true) }
        return sets.map { set -> distinctOnDisk(set) { it } }.filter { it.size > 1 }
    }

    /**
     * Keeps one name per file on disk: hard links, and the same file seen through a volume whose real location is
     * unknown (other document providers), recognised by equal name, size and modification time.
     */
    private fun <T> distinctOnDisk(items: List<T>, file: (T) -> Found): List<T> {
        val keys = HashSet<Any>()
        val byName = HashMap<String, MutableList<Found>>()
        return items.filter { item ->
            val f = file(item)
            val key = f.dir.provider.fileKey(f.loc.rel)
            if (key != null && !keys.add(key)) return@filter false
            val others = byName.getOrPut(f.name) { mutableListOf() }
            val alias = others.any { o ->
                o.dir.loc.volumeId != f.dir.loc.volumeId && o.size == f.size &&
                    (basePath(o.dir.provider) == null || basePath(f.dir.provider) == null) &&
                    (o.mod == 0L || f.mod == 0L || o.mod / 1000 == f.mod / 1000)
            }
            if (!alias) others += f
            !alias
        }
    }

    private suspend fun exact(s: Scan, files: MutableList<Found>): List<List<DuplicateEntry>> {
        val candidates = bySize(files)
        s.phase("hashing", candidates.sumOf { it.size })
        return candidates.flatMap { c ->
            identical(s, c, s::step).map { set ->
                set.sortedWith(compareBy({ it.mod }, { it.key })).map { DuplicateEntry(it.loc, it.size, it.mod, null, 1) }
            }
        }
    }

    private suspend fun visual(s: Scan, files: List<Found>): List<List<DuplicateEntry>> {
        s.phase("hashing", files.size)
        val pictures = arrayOfNulls<Picture>(files.size)
        val next = AtomicInteger()
        coroutineScope {
            repeat(DECODERS) {
                launch {
                    while (true) {
                        s.checkpoint()
                        val i = next.getAndIncrement()
                        if (i >= files.size) break
                        val f = files[i]
                        val job = currentCoroutineContext().job
                        val failed = try {
                            val img = sampler.sample { Cancellable(f.dir.provider.scanOpen(f.loc.rel, f.ref), job) }
                            pictures[i] = DuplicateMath.fingerprint(img)?.let { Picture(f, it) }
                            false
                        } catch (_: Exception) {
                            true
                        } catch (_: OutOfMemoryError) {
                            true
                        }
                        job.ensureActive()
                        s.step(failed)
                    }
                }
            }
        }
        // Best first, so every group is compared with its best version.
        val pics = pictures.filterNotNull()
            .sortedWith(compareByDescending<Picture> { it.print.pixels }.thenByDescending { it.file.size }.thenBy { it.file.key })
        s.phase("comparing", pics.size)
        val groups = DuplicateMath.groupVisual(pics, { it.print }) { s.checkpoint(); s.step(false) }
        return groups.mapNotNull { g -> visualGroup(s, distinctOnDisk(g) { it.file }) }
    }

    /** Marks which members are byte-identical. */
    private suspend fun visualGroup(s: Scan, members: List<Picture>): List<DuplicateEntry>? {
        if (members.size < 2) return null
        val sets = HashMap<Found, Int>()
        var n = 0
        for (same in bySize(members.mapTo(ArrayList()) { it.file })) {
            for (set in identical(s, same) {}) {
                n++
                set.forEach { sets[it] = n }
            }
        }
        return members.map { DuplicateEntry(it.file.loc, it.file.size, it.file.mod, it.print, sets[it.file] ?: 0) }
    }

    /** Stops a running image decode at the next read once the scan is cancelled. */
    private class Cancellable(input: InputStream, private val job: Job) : FilterInputStream(input) {
        private fun check() { if (!job.isActive) throw IOException("Scan cancelled") }
        override fun read(): Int { check(); return super.read() }
        override fun read(b: ByteArray, off: Int, len: Int): Int { check(); return super.read(b, off, len) }
    }
}
