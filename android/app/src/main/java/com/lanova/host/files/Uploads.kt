package com.lanova.host.files

import com.lanova.host.auth.User
import com.lanova.host.log.AppLog
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.StorageProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.SecureRandom

/** JSON `UploadSession` (docs/API.md "Chunked uploads"). */
@Serializable
data class UploadSessionJson(
    val id: String,
    val name: String,
    val size: Long,
    val received: Long,
    val state: String,
    val finalized: Long,
    val item: FileItemJson? = null,
    val code: String? = null,
    val message: String? = null,
)

@Serializable data class UploadBatchJson(val chunkSize: Int, val uploads: List<UploadSessionJson>)

/**
 * Chunked uploads. Chunks are appended to a staging file in the app's private cache (never visible in
 * a volume, works the same for SAF), so no request holds a file in memory. Completing copies the
 * staged file into place in the background and reports the copied bytes as `finalized`.
 */
class Uploads(
    private val files: FilesService,
    private val stagingDir: File,
    private val clock: () -> Long = System::currentTimeMillis,
    /** Free bytes on a volume (tests inject one). */
    private val freeSpace: (StorageProvider) -> Long = { it.info.freeBytes },
    /** Free bytes for staging (tests inject one). */
    private val stagingFree: () -> Long = { stagingDir.usableSpace },
) {
    companion object {
        const val CHUNK_SIZE = 8 * 1024 * 1024
        /** Long enough to continue an upload after the browser was closed; same as the desktop host. */
        const val IDLE_MS = 24 * 60 * 60 * 1000L
        const val KEEP_DONE_MS = 10 * 60 * 1000L
        const val MAX_BATCH = 10_000
        /** Device key of the internal shared storage, which shares its partition with the app's cache. */
        private const val PRIMARY = "primary"
    }

    private class Session(
        val id: String,
        val name: String,
        val size: Long,
        val user: User,
        val parentId: String,
        val volumeId: String,
        val deviceKey: String,
        val staged: File,
        /** A file already at the target goes to Trash instead of keeping both. */
        val replace: Boolean = false,
    ) {
        var received = 0L
        var state = "uploading"
        var finalized = 0L
        var item: FileItemJson? = null
        var code: String? = null
        var message: String? = null
        var touched = 0L
        var busy = false
        @Volatile var stopped = false
        fun json() = UploadSessionJson(id, name, size, received, state, finalized, item, code, message)
    }

    private val sessions = HashMap<String, Session>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val random = SecureRandom()

    init {
        // Staged data of a previous run is never resumable (sessions live in memory).
        stagingDir.mkdirs()
        stagingDir.listFiles()?.forEach { it.delete() }
    }

    private fun newId(): String = ByteArray(12).also(random::nextBytes).joinToString("") { "%02x".format(it) }

    /** Caller holds the lock. */
    private fun prune(now: Long) {
        val it = sessions.values.iterator()
        while (it.hasNext()) {
            val s = it.next()
            val open = s.state == "uploading" || s.state == "finalizing"
            val idle = now - s.touched
            if ((s.state == "uploading" && !s.busy && idle > IDLE_MS) || (!open && idle > KEEP_DONE_MS)) {
                s.staged.delete()
                it.remove()
            }
        }
    }

    /** Bytes still expected by open sessions, per device (caller holds the lock). */
    private fun pendingOn(deviceKey: String?): Long =
        sessions.values.filter { it.state == "uploading" && (deviceKey == null || it.deviceKey == deviceKey) }.sumOf { it.size - it.received }

    /** Validates a whole batch (names, limit, space) before creating any session. */
    fun create(user: User, parentId: String?, entries: List<Pair<String, Long>>, maxBytes: Long?, replace: Set<Int> = emptySet()): UploadBatchJson {
        if (entries.isEmpty() || entries.size > MAX_BATCH) throw FileOpException(400, "invalid", "Invalid request.")
        val parent = files.resolveFolder(user, parentId)
            ?: throw FileOpException(403, "read_only", "Files cannot be uploaded to the top level. Open a volume or folder first.")
        files.checkWriteInto(parent.provider)
        var total = 0L
        for ((name, size) in entries) {
            if (size < 0) throw FileOpException(400, "invalid", "Invalid file size.")
            files.checkUploadName(parent, name)
            if (maxBytes != null && size > maxBytes) throw FileOpException(413, "too_large", "\"$name\" is larger than the allowed upload size.")
            total += size
        }
        val p = parent.provider
        val now = clock()
        synchronized(sessions) {
            prune(now)
            val deviceKey = p.info.deviceKey
            // Staging (app cache) and the final copy both need room until the staged file is removed.
            // On the internal storage both copies share one partition.
            val avail = if (deviceKey == PRIMARY) (minOf(stagingFree(), freeSpace(p)) - 2 * pendingOn(null)) / 2
            else minOf(stagingFree() - pendingOn(null), freeSpace(p) - pendingOn(deviceKey))
            if (total > avail) {
                throw FileOpException(
                    507, "insufficient_storage", "There is not enough free space on the host for these files.",
                    numbers = mapOf("requiredBytes" to total, "availableBytes" to maxOf(0L, avail)),
                )
            }
            val out = entries.mapIndexed { i, (name, size) ->
                val id = newId()
                Session(id, name, size, user, ItemIds.encode(parent.loc), parent.loc.volumeId, deviceKey, File(stagingDir, "$id.part"), i in replace)
                    .also { it.touched = now; sessions[id] = it }
                    .json()
            }
            return UploadBatchJson(CHUNK_SIZE, out)
        }
    }

    private fun session(user: User, id: String): Session = synchronized(sessions) {
        prune(clock())
        sessions[id]?.takeIf { it.user.id == user.id } ?: throw FileOpException(404, "not_found", "This upload no longer exists.")
    }

    fun get(user: User, id: String): UploadSessionJson = session(user, id).let { synchronized(sessions) { it.json() } }

    /** Appends one chunk at [offset] (must equal `received`); at most [CHUNK_SIZE] bytes and never past `size`. */
    fun write(user: User, id: String, offset: Long, body: InputStream): UploadSessionJson {
        val s = session(user, id)
        synchronized(sessions) {
            if (s.state != "uploading" || s.busy || offset != s.received) {
                throw FileOpException(409, "offset_mismatch", "Unexpected offset.", numbers = mapOf("received" to s.received))
            }
            s.busy = true
        }
        var written = 0L
        var tooMuch = false
        try {
            val limit = minOf(CHUNK_SIZE.toLong(), s.size - offset)
            RandomAccessFile(s.staged, "rw").use { f ->
                f.seek(offset)
                val buf = ByteArray(256 * 1024)
                while (written < limit) {
                    val n = body.read(buf, 0, minOf(buf.size.toLong(), limit - written).toInt())
                    if (n < 0) break
                    f.write(buf, 0, n)
                    written += n
                }
                tooMuch = body.read() >= 0
                f.fd.sync()
            }
        } catch (e: java.io.IOException) {
            if (stagingFree() < 1024 * 1024) throw FileOpException(507, "insufficient_storage", "The host ran out of space while receiving the file.")
            throw e
        } finally {
            synchronized(sessions) {
                s.busy = false
                s.received = offset + written
                s.touched = clock()
                if (s.state == "cancelled") s.staged.delete()
            }
        }
        if (tooMuch) throw FileOpException(400, "invalid", "The chunk is larger than allowed or past the end of the file.")
        return synchronized(sessions) { s.json() }
    }

    /** Starts moving the staged file into place; poll [get] until `done` or `failed`. */
    fun complete(user: User, id: String, maxBytes: Long?, onReplace: suspend (Resolved) -> Unit = {}, onDone: suspend (FileItemJson) -> Unit): UploadSessionJson {
        val s = session(user, id)
        synchronized(sessions) {
            if (s.state == "finalizing" || s.state == "done") return s.json()
            if (s.state != "uploading" || s.busy || s.received != s.size) throw FileOpException(409, "incomplete", "The upload is not complete yet.")
            s.state = "finalizing"
            s.touched = clock()
        }
        scope.launch {
            try {
                if (!s.staged.exists()) s.staged.createNewFile()
                val parent = files.resolveFolder(s.user, s.parentId) ?: throw FileOpException(404, "not_found", "The folder no longer exists.")
                if (s.replace) {
                    // Only a file is replaced (moved to Trash, so it stays recoverable); a folder never is.
                    val loc = files.checkUploadName(parent, s.name).fold(parent.loc) { l, x -> l.child(x) }
                    val existing = FilesService.io { parent.provider.stat(loc.rel) }
                    if (existing != null && !existing.isDirectory) onReplace(Resolved(parent.provider, loc, existing))
                }
                val item = s.staged.inputStream().buffered(256 * 1024).use { raw ->
                    val counted = object : FilterInputStream(raw) {
                        override fun read(b: ByteArray, off: Int, len: Int): Int =
                            if (s.stopped) throw java.io.IOException("The host is stopping.")
                            else super.read(b, off, len).also { n -> if (n > 0) synchronized(sessions) { s.finalized += n; s.touched = clock() } }
                    }
                    files.saveUpload(s.user, parent, s.name, counted, maxBytes)
                }
                if (item.size != null && item.size != s.size) throw FileOpException(500, "incomplete", "The stored file does not have the expected size.")
                synchronized(sessions) { s.state = "done"; s.finalized = s.size; s.item = item; s.touched = clock() }
                runCatching { onDone(item) }
            } catch (t: Throwable) {
                AppLog.e("Upload finalization failed: ${s.name}", t)
                val e = t as? FileOpException
                synchronized(sessions) {
                    s.state = "failed"
                    s.code = e?.code ?: "upload_failed"
                    s.message = e?.message ?: "The file could not be stored on the host."
                    s.touched = clock()
                }
            } finally {
                s.staged.delete()
            }
        }
        return synchronized(sessions) { s.json() }
    }

    fun cancel(user: User, id: String) {
        val s = runCatching { session(user, id) }.getOrNull() ?: return
        synchronized(sessions) {
            when (s.state) {
                "uploading" -> {
                    s.state = "cancelled"
                    if (!s.busy) s.staged.delete()
                }
                // The copy stops at its next read; the provider removes its temporary item.
                "finalizing" -> s.stopped = true
                else -> return
            }
            sessions.remove(id)
        }
    }

    /** The host is stopping: drop every session and its staged data (finalizations stop and clean up). */
    fun stop() {
        synchronized(sessions) {
            for (s in sessions.values) {
                s.stopped = true
                if (!s.busy && s.state != "finalizing") s.staged.delete()
            }
            sessions.clear()
        }
    }
}
