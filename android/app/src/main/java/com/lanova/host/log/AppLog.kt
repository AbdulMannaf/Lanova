package com.lanova.host.log

import java.io.File
import java.time.Instant
import java.util.concurrent.Executors

/**
 * Rotating app log in private storage (logs/lanova.log, .1 … .N). Writes happen on one background
 * thread. Values of keys that could hold secrets are replaced, and passwords/tokens are never passed in.
 */
object AppLog {
    enum class Level { DEBUG, INFO, WARN, ERROR }

    private val io = Executors.newSingleThreadExecutor { Thread(it, "lanova-log").apply { isDaemon = true } }
    @Volatile private var dir: File? = null
    @Volatile var level: Level = Level.INFO
    @Volatile var maxBytes: Long = 2L * 1024 * 1024
    @Volatile var maxBackups: Int = 5
    private val sensitive = Regex("(pass(word)?|token|secret|csrf|cookie|authorization)=\\S+", RegexOption.IGNORE_CASE)

    fun init(logDir: File) {
        logDir.mkdirs()
        dir = logDir
    }

    fun configure(levelName: String, maxSizeMB: Int, backups: Int) {
        level = runCatching { Level.valueOf(levelName.uppercase()) }.getOrDefault(Level.INFO)
        maxBytes = maxSizeMB.coerceIn(1, 50) * 1024L * 1024
        maxBackups = backups.coerceIn(1, 20)
    }

    fun d(msg: String) = write(Level.DEBUG, msg, null)
    fun i(msg: String) = write(Level.INFO, msg, null)
    fun w(msg: String, t: Throwable? = null) = write(Level.WARN, msg, t)
    fun e(msg: String, t: Throwable? = null) = write(Level.ERROR, msg, t)

    private fun write(l: Level, msg: String, t: Throwable?) {
        if (l < level) return
        val d = dir ?: return
        val line = buildString {
            append(Instant.now()).append(' ').append(l.name.padEnd(5)).append(' ').append(sensitive.replace(msg) { it.value.substringBefore('=') + "=…" })
            if (t != null) append(" | ").append(t.javaClass.simpleName).append(": ").append(t.message?.let { sensitive.replace(it, "…") })
            append('\n')
        }
        io.execute {
            runCatching {
                val f = File(d, "lanova.log")
                if (f.length() + line.length > maxBytes) rotate(d)
                f.appendText(line)
            }
        }
    }

    private fun rotate(d: File) {
        File(d, "lanova.log.$maxBackups").delete()
        for (n in maxBackups - 1 downTo 1) File(d, "lanova.log.$n").takeIf { it.exists() }?.renameTo(File(d, "lanova.log.${n + 1}"))
        File(d, "lanova.log").renameTo(File(d, "lanova.log.1"))
    }

    /** Removes rotated files older than [maxAgeDays] (maintenance worker). */
    fun prune(maxAgeDays: Int) {
        val d = dir ?: return
        val cutoff = System.currentTimeMillis() - maxAgeDays * 24L * 60 * 60 * 1000
        d.listFiles()?.filter { it.name.startsWith("lanova.log.") && it.lastModified() < cutoff }?.forEach { it.delete() }
    }

    /** Newest-last lines across the current and rotated files, at most [maxLines]. */
    fun tail(maxLines: Int = 500): List<String> {
        val d = dir ?: return emptyList()
        val files = (maxBackups downTo 1).map { File(d, "lanova.log.$it") } + File(d, "lanova.log")
        val out = ArrayDeque<String>()
        files.filter { it.exists() }.forEach { f -> f.forEachLine { out.addLast(it); if (out.size > maxLines) out.removeFirst() } }
        return out.toList()
    }

    /** All log files, oldest first (export). */
    fun files(): List<File> {
        val d = dir ?: return emptyList()
        return ((maxBackups downTo 1).map { File(d, "lanova.log.$it") } + File(d, "lanova.log")).filter { it.exists() }
    }

    fun flush() = runCatching { io.submit {}.get() }
}
