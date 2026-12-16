package com.lanova.host.files

import com.lanova.host.storage.PathRules
import java.io.EOFException
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlinx.serialization.Serializable
import java.util.zip.GZIPInputStream
import java.util.zip.ZipException
import java.util.zip.ZipInputStream

/** Archive types `extract` reads (docs/API.md "Background tasks", Archives). */
enum class ArchiveFormat(private val suffixes: List<String>) {
    TGZ(listOf(".tar.gz", ".tgz")),
    TAR(listOf(".tar")),
    GZ(listOf(".gz")),
    ZIP(listOf(".zip")),
    ;

    /** The archive name without its archive extension ("a.tar.gz" → "a"), for the target folder. */
    fun stem(name: String): String {
        val s = suffixes.firstOrNull { name.endsWith(it, ignoreCase = true) } ?: return name
        return name.dropLast(s.length).trimEnd(' ', '.').ifEmpty { name }
    }

    companion object {
        /** Detected from the name (order matters: ".tar.gz" before ".gz"); null = not supported. */
        fun of(name: String): ArchiveFormat? = entries.firstOrNull { f -> f.suffixes.any { name.endsWith(it, ignoreCase = true) && name.length > it.length } }
    }
}

fun badArchive(msg: String = "The archive is damaged or contains unsafe entries.") = FileOpException(400, "bad_archive", msg)

/** A regular file or folder inside an archive; [path] is already cleaned (see [Archives.cleanName]). */
class ArchiveEntry(val path: String, val isDir: Boolean, val size: Long, val modifiedAt: Long)

/** Sequential reader; links and special entries are skipped by the implementations. */
interface ArchiveReader : AutoCloseable {
    /** The next file or folder, or null at the end. */
    fun next(): ArchiveEntry?
    /** The content of the entry [next] returned last (empty for folders). */
    val data: InputStream
}

object Archives {
    private val DRIVE = Regex("^[A-Za-z]:")
    private const val MAX_META = 1 shl 20

    /**
     * Cleans an entry name: `\` counts as a separator; absolute paths, drive letters, `..` and names the
     * host refuses are [badArchive]; "" and "." segments are dropped. Returns null for an entry without a name.
     */
    fun cleanName(raw: String): String? {
        val n = raw.replace('\\', '/')
        if (n.startsWith("/") || DRIVE.containsMatchIn(n)) throw badArchive("The archive contains an absolute path: $raw")
        val segs = n.split('/').filter { it.isNotEmpty() && it != "." }
        if (segs.any { it == ".." }) throw badArchive("The archive contains a path that leaves the folder: $raw")
        if (segs.isEmpty()) return null
        segs.firstOrNull { !PathRules.isValidName(it) }?.let { throw badArchive("The archive contains an invalid name: $raw") }
        return segs.joinToString("/")
    }

    /**
     * Opens [format] over streams from [open] (each call a fresh stream from the start; [size] = archive size).
     * ZIP needs a second stream to read the central directory (link detection).
     */
    fun open(format: ArchiveFormat, name: String, size: Long, open: () -> InputStream): ArchiveReader = when (format) {
        ArchiveFormat.ZIP -> ZipReader(open(), zipLinks(size, open))
        ArchiveFormat.TAR -> TarReader(open())
        ArchiveFormat.TGZ -> TarReader(gunzip(open()))
        ArchiveFormat.GZ -> GzReader(gunzip(open()), format.stem(name))
    }

    private fun gunzip(input: InputStream): InputStream = try {
        GZIPInputStream(input, 64 * 1024)
    } catch (e: IOException) {
        input.close()
        throw badArchive("The archive is not a valid gzip file.")
    }

    // ── ZIP ──

    private class ZipReader(input: InputStream, private val links: Set<String>) : ArchiveReader {
        private val zip = ZipInputStream(input.buffered(64 * 1024), Charsets.UTF_8)
        override val data: InputStream get() = zip

        override fun next(): ArchiveEntry? {
            while (true) {
                val e = try {
                    zip.nextEntry ?: return null
                } catch (x: IllegalArgumentException) {
                    throw badArchive("The archive contains a name that is not valid UTF-8.")
                } catch (x: ZipException) {
                    throw badArchive()
                }
                if (e.name in links) continue
                val path = cleanName(e.name) ?: continue
                return ArchiveEntry(path, e.isDirectory, e.size.coerceAtLeast(0), e.time.coerceAtLeast(0))
            }
        }

        override fun close() = zip.close()
    }

    /**
     * Names of symbolic links (Unix mode S_IFLNK in the external attributes) from the central directory,
     * which a streaming reader does not see. Unreadable or ZIP64 directories give an empty set.
     */
    internal fun zipLinks(size: Long, open: () -> InputStream): Set<String> = runCatching {
        if (size < 22) return@runCatching emptySet()
        val tailLen = minOf(size, 65_557L).toInt()
        val tail = open().use { s -> skipFully(s, size - tailLen); readFully(s, tailLen) }
        var eocd = -1
        for (i in tail.size - 22 downTo 0) {
            if (le32(tail, i) == 0x06054b50L) { eocd = i; break }
        }
        if (eocd < 0) return@runCatching emptySet()
        val count = le16(tail, eocd + 10)
        val cdSize = le32(tail, eocd + 12)
        val cdOffset = le32(tail, eocd + 16)
        if (cdSize == 0xFFFFFFFFL || cdOffset == 0xFFFFFFFFL || cdSize > 64L * 1024 * 1024 || cdOffset + cdSize > size) return@runCatching emptySet()
        val cd = open().use { s -> skipFully(s, cdOffset); readFully(s, cdSize.toInt()) }
        val out = HashSet<String>()
        var p = 0
        repeat(count) {
            if (p + 46 > cd.size || le32(cd, p) != 0x02014b50L) return@runCatching out
            val madeBy = le16(cd, p + 4) shr 8
            val flags = le16(cd, p + 8)
            val nameLen = le16(cd, p + 28)
            val extraLen = le16(cd, p + 30)
            val commentLen = le16(cd, p + 32)
            val attrs = le32(cd, p + 38)
            val name = String(cd, p + 46, nameLen, if (flags and 0x800 != 0) Charsets.UTF_8 else Charsets.UTF_8)
            if (madeBy == 3 && ((attrs shr 16) and 0xF000L) == 0xA000L) out += name
            p += 46 + nameLen + extraLen + commentLen
        }
        out
    }.getOrDefault(emptySet())

    private fun le16(b: ByteArray, i: Int) = (b[i].toInt() and 0xff) or ((b[i + 1].toInt() and 0xff) shl 8)
    private fun le32(b: ByteArray, i: Int) = le16(b, i).toLong() or (le16(b, i + 2).toLong() shl 16)

    private fun skipFully(s: InputStream, n: Long) {
        var left = n
        while (left > 0) {
            val k = s.skip(left)
            if (k > 0) { left -= k; continue }
            if (s.read() < 0) throw EOFException()
            left--
        }
    }

    private fun readFully(s: InputStream, n: Int): ByteArray {
        val b = ByteArray(n)
        var off = 0
        while (off < n) {
            val k = s.read(b, off, n - off)
            if (k < 0) throw EOFException()
            off += k
        }
        return b
    }

    // ── single-file gzip ──

    private class GzReader(private val input: InputStream, private val name: String) : ArchiveReader {
        private var done = false
        override val data: InputStream get() = input
        override fun next(): ArchiveEntry? {
            if (done) return null
            done = true
            return ArchiveEntry(cleanName(name) ?: throw badArchive(), false, 0, 0)
        }
        override fun close() = input.close()
    }

    // ── TAR (POSIX ustar, pax and GNU long names) ──

    private class TarReader(input: InputStream) : ArchiveReader {
        private val src = input.buffered(64 * 1024)
        private var left = 0L // unread data bytes of the current entry
        private var pad = 0L
        private val bounded = object : FilterInputStream(src) {
            override fun read(): Int {
                if (left <= 0) return -1
                val c = src.read()
                if (c < 0) throw badArchive("The archive ends unexpectedly.")
                left--
                return c
            }
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (left <= 0) return -1
                val n = src.read(b, off, minOf(len.toLong(), left).toInt())
                if (n < 0) throw badArchive("The archive ends unexpectedly.")
                left -= n
                return n
            }
            override fun skip(n: Long): Long {
                val k = src.skip(minOf(n, left))
                left -= k
                return k
            }
            override fun available() = minOf(src.available().toLong(), left).toInt()
            override fun close() {}
        }
        override val data: InputStream get() = bounded

        private fun skipRest() {
            try {
                skipFully(src, left + pad)
            } catch (_: EOFException) {
                throw badArchive("The archive ends unexpectedly.")
            }
            left = 0
            pad = 0
        }

        /** One 512-byte header, or null at the end (EOF or a zero block). */
        private fun header(): ByteArray? {
            val b = ByteArray(512)
            var off = 0
            while (off < 512) {
                val k = src.read(b, off, 512 - off)
                if (k < 0) {
                    if (off == 0) return null
                    throw badArchive("The archive ends unexpectedly.")
                }
                off += k
            }
            if (b.all { it.toInt() == 0 }) return null
            var sum = 0L
            for (i in 0 until 512) sum += if (i in 148 until 156) 32 else (b[i].toInt() and 0xff)
            if (number(b, 148, 8) != sum) throw badArchive("The file is not a valid TAR archive.")
            return b
        }

        private fun text(b: ByteArray, off: Int, len: Int): String {
            var end = off
            while (end < off + len && b[end].toInt() != 0) end++
            return String(b, off, end - off, Charsets.UTF_8)
        }

        /** Octal, or GNU base-256 when the high bit of the first byte is set. */
        private fun number(b: ByteArray, off: Int, len: Int): Long {
            if (b[off].toInt() and 0x80 != 0) {
                var v = (b[off].toLong() and 0x7f)
                for (i in off + 1 until off + len) v = (v shl 8) or (b[i].toLong() and 0xff)
                return v
            }
            val s = text(b, off, len).trim(' ', '\u0000')
            if (s.isEmpty()) return 0
            return s.toLongOrNull(8) ?: throw badArchive("The file is not a valid TAR archive.")
        }

        private fun meta(size: Long): ByteArray {
            if (size > MAX_META) throw badArchive()
            left = size
            pad = (512 - size % 512) % 512
            val bytes = bounded.readBytes()
            skipRest()
            return bytes
        }

        override fun next(): ArchiveEntry? {
            skipRest()
            var longName: String? = null
            var paxPath: String? = null
            var paxSize: Long? = null
            var paxTime: Long? = null
            while (true) {
                val h = header() ?: return null
                val type = h[156].toInt().toChar()
                val size = number(h, 124, 12)
                if (size < 0) throw badArchive()
                when (type) {
                    'L' -> { longName = String(meta(size), Charsets.UTF_8).trimEnd('\u0000'); continue }
                    'x' -> {
                        val pax = parsePax(meta(size))
                        pax["path"]?.let { paxPath = it }
                        pax["size"]?.toLongOrNull()?.let { paxSize = it }
                        pax["mtime"]?.substringBefore('.')?.toLongOrNull()?.let { paxTime = it * 1000 }
                        continue
                    }
                    'g', 'K' -> { meta(size); continue }
                }
                val dataSize = paxSize ?: size
                left = dataSize
                pad = (512 - dataSize % 512) % 512
                val ustar = text(h, 257, 6).startsWith("ustar")
                val raw = longName ?: paxPath ?: run {
                    val prefix = if (ustar) text(h, 345, 155) else ""
                    val n = text(h, 0, 100)
                    if (prefix.isEmpty()) n else "$prefix/$n"
                }
                val mtime = paxTime ?: (number(h, 136, 12) * 1000)
                val isDir = type == '5'
                val isFile = type == '0' || type == '\u0000' || type == '7'
                if (!isDir && !isFile) { // links, devices, FIFOs…: skipped
                    // The name is still checked so a malicious archive is refused, not half extracted.
                    cleanName(raw)
                    skipRest()
                    longName = null; paxPath = null; paxSize = null; paxTime = null
                    continue
                }
                val path = cleanName(raw)
                if (path == null) {
                    skipRest()
                    longName = null; paxPath = null; paxSize = null; paxTime = null
                    continue
                }
                if (isDir) { skipRest() }
                return ArchiveEntry(path, isDir, if (isDir) 0 else dataSize, mtime.coerceAtLeast(0))
            }
        }

        /** "len key=value\n" records. */
        private fun parsePax(b: ByteArray): Map<String, String> {
            val out = HashMap<String, String>()
            var p = 0
            while (p < b.size) {
                var sp = p
                while (sp < b.size && b[sp] != ' '.code.toByte()) sp++
                val len = String(b, p, sp - p, Charsets.US_ASCII).toIntOrNull() ?: break
                if (len <= 0 || p + len > b.size) break
                val rec = String(b, sp + 1, p + len - sp - 1, Charsets.UTF_8).removeSuffix("\n")
                val eq = rec.indexOf('=')
                if (eq > 0) out[rec.substring(0, eq)] = rec.substring(eq + 1)
                p += len
            }
            return out
        }

        override fun close() = src.close()
    }
}

/** JSON of `GET /files/{id}/archive` (docs/API.md "Archive contents"). */
@Serializable data class ArchiveEntryJson(val path: String, val type: String, val size: Long, val modifiedAt: String? = null)

@Serializable
data class ArchiveListingJson(
    val format: String,
    val entries: List<ArchiveEntryJson>,
    val files: Int,
    val folders: Int,
    val size: Long,
    val truncated: Boolean,
)

/** Formats `compress` can write; [ext] is added to the name. */
enum class CompressFormat(val id: String, val ext: String) {
    ZIP("zip", ".zip"),
    TAR("tar", ".tar"),
    TGZ("tgz", ".tar.gz"),
    ;

    companion object {
        fun of(id: String?): CompressFormat? = if (id.isNullOrEmpty()) ZIP else entries.firstOrNull { it.id == id }
    }
}

/** Compression level of ZIP and TAR.GZ (TAR is never compressed); same names as the desktop host. */
enum class CompressLevel(val id: String, val deflate: Int) {
    STORE("store", java.util.zip.Deflater.NO_COMPRESSION),
    FAST("fast", java.util.zip.Deflater.BEST_SPEED),
    NORMAL("normal", java.util.zip.Deflater.DEFAULT_COMPRESSION),
    MAX("max", java.util.zip.Deflater.BEST_COMPRESSION),
    ;

    companion object {
        fun of(id: String?): CompressLevel? = if (id.isNullOrEmpty()) NORMAL else entries.firstOrNull { it.id == id }
    }
}

/** Lists an archive without extracting it: at most [limit] entries; unsafe names make it a [badArchive]. */
object ArchiveListing {
    fun list(format: ArchiveFormat, name: String, size: Long, limit: Int, open: () -> InputStream): ArchiveListingJson {
        val out = ArrayList<ArchiveEntryJson>()
        var files = 0
        var folders = 0
        var bytes = 0L
        var truncated = false
        fun iso(ms: Long) = if (ms > 0) java.time.Instant.ofEpochMilli(ms).truncatedTo(java.time.temporal.ChronoUnit.SECONDS).toString() else null
        fun add(path: String, isDir: Boolean, entrySize: Long, mod: Long): Boolean {
            if (out.size >= limit) { truncated = true; return false }
            if (isDir) folders++ else { files++; if (entrySize > 0) bytes += entrySize }
            out += ArchiveEntryJson(path, if (isDir) "folder" else "file", if (isDir) 0 else entrySize, iso(mod))
            return true
        }
        val central = if (format == ArchiveFormat.ZIP) zipCentral(size, open) else null
        when {
            central != null -> for (e in central) {
                if (e.link) continue
                val path = Archives.cleanName(e.name) ?: continue
                if (!add(path, e.name.endsWith("/"), e.size, e.time)) break
            }
            format == ArchiveFormat.GZ -> {
                // One compressed file; gzip keeps its size (mod 4 GiB) in the last 4 bytes.
                val isize = if (size >= 18) runCatching { open().use { s -> skip(s, size - 4); val b = read(s, 4); (b[0].toLong() and 0xff) or ((b[1].toLong() and 0xff) shl 8) or ((b[2].toLong() and 0xff) shl 16) or ((b[3].toLong() and 0xff) shl 24) } }.getOrDefault(-1L) else -1L
                add(format.stem(name), false, isize, 0)
            }
            else -> Archives.open(format, name, size, open).use { r ->
                while (true) {
                    val e = r.next() ?: break
                    if (!add(e.path, e.isDir, e.size, e.modifiedAt)) break
                }
            }
        }
        val id = when (format) { ArchiveFormat.ZIP -> "zip"; ArchiveFormat.TAR -> "tar"; ArchiveFormat.TGZ -> "tgz"; ArchiveFormat.GZ -> "gz" }
        return ArchiveListingJson(id, out, files, folders, bytes, truncated)
    }

    private class Central(val name: String, val size: Long, val time: Long, val link: Boolean)

    /** Entries from the ZIP central directory (sizes are known there), or null when it cannot be read (e.g. ZIP64). */
    private fun zipCentral(size: Long, open: () -> InputStream): List<Central>? = runCatching {
        if (size < 22) return@runCatching null
        val tailLen = minOf(size, 65_557L).toInt()
        val tail = open().use { s -> skip(s, size - tailLen); read(s, tailLen) }
        var eocd = -1
        for (i in tail.size - 22 downTo 0) if (le32(tail, i) == 0x06054b50L) { eocd = i; break }
        if (eocd < 0) return@runCatching null
        val count = le16(tail, eocd + 10)
        val cdSize = le32(tail, eocd + 12)
        val cdOffset = le32(tail, eocd + 16)
        if (count == 0xFFFF || cdSize == 0xFFFFFFFFL || cdOffset == 0xFFFFFFFFL || cdSize > 64L * 1024 * 1024 || cdOffset + cdSize > size) return@runCatching null
        val cd = open().use { s -> skip(s, cdOffset); read(s, cdSize.toInt()) }
        val out = ArrayList<Central>(count)
        var p = 0
        repeat(count) {
            if (p + 46 > cd.size || le32(cd, p) != 0x02014b50L) return@runCatching null
            val madeBy = le16(cd, p + 4) shr 8
            val dosTime = le16(cd, p + 12)
            val dosDate = le16(cd, p + 14)
            val usize = le32(cd, p + 24)
            val nameLen = le16(cd, p + 28)
            val extraLen = le16(cd, p + 30)
            val commentLen = le16(cd, p + 32)
            val attrs = le32(cd, p + 38)
            val name = String(cd, p + 46, nameLen, Charsets.UTF_8)
            val time = runCatching {
                java.time.LocalDateTime.of(((dosDate shr 9) and 0x7f) + 1980, ((dosDate shr 5) and 0xf).coerceIn(1, 12), (dosDate and 0x1f).coerceIn(1, 31),
                    (dosTime shr 11) and 0x1f, (dosTime shr 5) and 0x3f, ((dosTime and 0x1f) * 2).coerceAtMost(59))
                    .atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
            }.getOrDefault(0L)
            out += Central(name, usize, time, madeBy == 3 && ((attrs shr 16) and 0xF000L) == 0xA000L)
            p += 46 + nameLen + extraLen + commentLen
        }
        out
    }.getOrNull()

    private fun le16(b: ByteArray, i: Int) = (b[i].toInt() and 0xff) or ((b[i + 1].toInt() and 0xff) shl 8)
    private fun le32(b: ByteArray, i: Int) = le16(b, i).toLong() or (le16(b, i + 2).toLong() shl 16)

    private fun skip(s: InputStream, n: Long) {
        var left = n
        while (left > 0) {
            val k = s.skip(left)
            if (k > 0) left -= k else if (s.read() < 0) throw EOFException() else left--
        }
    }

    private fun read(s: InputStream, n: Int): ByteArray {
        val b = ByteArray(n)
        var off = 0
        while (off < n) {
            val k = s.read(b, off, n - off)
            if (k < 0) throw EOFException()
            off += k
        }
        return b
    }
}

/** Writes a POSIX (ustar + PAX) tar stream; long or non-ASCII names and sizes of 8 GiB and more use PAX records. */
class TarWriter(private val out: OutputStream) {
    private companion object {
        /** Largest size an 11-digit octal header field holds (8 GiB - 1). */
        const val MAX_OCTAL_SIZE = 8_589_934_591L
    }

    fun dir(path: String, modifiedAt: Long) = header("$path/", 0, modifiedAt, '5', 0b111_101_101)

    /** Writes the header, then [body] must write exactly [size] bytes. */
    fun file(path: String, size: Long, modifiedAt: Long, body: (OutputStream) -> Unit) {
        header(path, size, modifiedAt, '0', 0b110_100_100)
        var written = 0L
        val counting = object : OutputStream() {
            override fun write(b: Int) { check(++written <= size) { "The file grew while it was archived." }; out.write(b) }
            override fun write(b: ByteArray, off: Int, len: Int) {
                check(written + len <= size) { "The file grew while it was archived." }
                written += len
                out.write(b, off, len)
            }
        }
        body(counting)
        if (written != size) throw IOException("The file changed while it was archived.")
        pad(size)
    }

    /** Two empty blocks end the archive. */
    fun finish() {
        out.write(ByteArray(1024))
        out.flush()
    }

    private fun pad(n: Long) {
        val r = (n % 512).toInt()
        if (r != 0) out.write(ByteArray(512 - r))
    }

    private fun header(path: String, size: Long, modifiedAt: Long, type: Char, mode: Int) {
        val nameBytes = path.toByteArray(Charsets.UTF_8)
        val ascii = nameBytes.all { it in 32..126 }
        val pax = StringBuilder()
        if (nameBytes.size > 100 || !ascii) pax.append(record("path", path))
        if (size > MAX_OCTAL_SIZE) pax.append(record("size", size.toString()))
        if (pax.isNotEmpty()) {
            val data = pax.toString().toByteArray(Charsets.UTF_8)
            out.write(block("PaxHeaders/" + path.takeLast(80).filter { it.code in 32..126 }, data.size.toLong(), modifiedAt, 'x', 0b110_100_100))
            out.write(data)
            pad(data.size.toLong())
        }
        val shortName = if (nameBytes.size > 100 || !ascii) path.filter { it.code in 32..126 }.takeLast(99) else path
        out.write(block(shortName, if (size > MAX_OCTAL_SIZE) 0 else size, modifiedAt, type, mode))
    }

    /** A PAX record "<len> key=value\n", where <len> counts the whole record. */
    private fun record(key: String, value: String): String {
        val body = " $key=$value\n"
        val bodyLen = body.toByteArray(Charsets.UTF_8).size
        var len = bodyLen + 1
        while (len.toString().length + bodyLen != len) len = len.toString().length + bodyLen
        return "$len$body"
    }

    private fun block(name: String, size: Long, modifiedAt: Long, type: Char, mode: Int): ByteArray {
        val b = ByteArray(512)
        fun put(off: Int, len: Int, v: ByteArray) = System.arraycopy(v, 0, b, off, minOf(len, v.size))
        fun octal(off: Int, len: Int, v: Long) = put(off, len, (v.toString(8).padStart(len - 1, '0') + "\u0000").toByteArray(Charsets.US_ASCII))
        put(0, 100, name.toByteArray(Charsets.UTF_8))
        octal(100, 8, mode.toLong())
        octal(108, 8, 0)
        octal(116, 8, 0)
        octal(124, 12, size)
        octal(136, 12, maxOf(0L, modifiedAt / 1000))
        for (i in 148 until 156) b[i] = ' '.code.toByte()
        b[156] = type.code.toByte()
        put(257, 8, "ustar\u000000".toByteArray(Charsets.US_ASCII))
        val sum = b.sumOf { it.toInt() and 0xff }
        put(148, 8, (sum.toString(8).padStart(6, '0') + "\u0000 ").toByteArray(Charsets.US_ASCII))
        return b
    }
}
