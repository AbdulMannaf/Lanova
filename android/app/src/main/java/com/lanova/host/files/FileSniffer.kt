package com.lanova.host.files

import kotlinx.serialization.Serializable

/** Response of `GET /files/:id/type` (docs/API.md). */
@Serializable
data class TypeInfo(
    val mimeType: String,
    val detectedExtension: String?,
    val extensionMatches: Boolean,
    val editable: Boolean = false,
    val text: Boolean = false,
)

/**
 * Content-based type detection from a file's first [SNIFF_BYTES] bytes, never from its name.
 * The signature table and rules are identical to desktop/internal/files/sniff.go; change both together.
 */
object FileSniffer {
    const val SNIFF_BYTES = 4096
    const val MAX_EDIT_BYTES = 5L shl 20

    private class Sig(val mime: String, val exts: List<String>, val test: (ByteArray) -> Boolean)

    private fun bytesOf(s: String) = ByteArray(s.length) { s[it].code.toByte() } // ISO-8859-1 literal
    private fun ByteArray.hasAt(off: Int, p: String): Boolean {
        val q = bytesOf(p)
        return size >= off + q.size && q.indices.all { this[off + it] == q[it] }
    }
    private fun prefix(p: String): (ByteArray) -> Boolean = { it.hasAt(0, p) }
    private fun at(off: Int, p: String): (ByteArray) -> Boolean = { it.hasAt(off, p) }
    private fun riff(kind: String): (ByteArray) -> Boolean = { it.hasAt(0, "RIFF") && it.hasAt(8, kind) }
    private fun ftyp(match: (String) -> Boolean): (ByteArray) -> Boolean =
        { it.hasAt(4, "ftyp") && it.size >= 12 && match(String(it, 8, 4, Charsets.ISO_8859_1)) }

    private val signatures = listOf(
        Sig("image/png", listOf("png"), prefix("\u0089PNG\r\n\u001a\n")),
        Sig("image/jpeg", listOf("jpg", "jpeg", "jpe", "jfif"), prefix("ÿØÿ")),
        Sig("image/gif", listOf("gif")) { prefix("GIF87a")(it) || prefix("GIF89a")(it) },
        Sig("image/webp", listOf("webp"), riff("WEBP")),
        Sig("image/bmp", listOf("bmp"), prefix("BM")),
        Sig("image/x-icon", listOf("ico", "cur"), prefix("\u0000\u0000\u0001\u0000")),
        Sig("image/tiff", listOf("tif", "tiff", "dng", "cr2", "nef", "arw")) { prefix("II*\u0000")(it) || prefix("MM\u0000*")(it) },
        Sig("image/vnd.adobe.photoshop", listOf("psd"), prefix("8BPS")),
        Sig("image/heic", listOf("heic", "heif"), ftyp { it in setOf("heic", "heix", "mif1", "msf1", "hevc") }),
        Sig("image/avif", listOf("avif"), ftyp { it == "avif" || it == "avis" }),
        Sig("video/quicktime", listOf("mov", "qt"), ftyp { it == "qt  " }),
        Sig("audio/mp4", listOf("m4a", "m4b"), ftyp { it == "M4A " || it == "M4B " }),
        Sig("video/3gpp", listOf("3gp", "3g2"), ftyp { it.startsWith("3g") }),
        Sig("video/mp4", listOf("mp4", "m4v"), ftyp { true }),
        Sig("application/pdf", listOf("pdf"), prefix("%PDF-")),
        Sig(
            "application/zip",
            listOf("zip", "docx", "xlsx", "pptx", "odt", "ods", "odp", "epub", "jar", "apk", "aar", "xpi", "vsix", "kmz", "3mf"),
        ) { prefix("PK\u0003\u0004")(it) || prefix("PK\u0005\u0006")(it) },
        Sig("application/gzip", listOf("gz", "tgz"), prefix("\u001f\u008b")),
        Sig("application/x-7z-compressed", listOf("7z"), prefix("7z¼¯'\u001c")),
        Sig("application/vnd.rar", listOf("rar"), prefix("Rar!\u001a\u0007")),
        Sig("application/x-tar", listOf("tar"), at(257, "ustar")),
        Sig("application/x-bzip2", listOf("bz2", "tbz2"), prefix("BZh")),
        Sig("application/x-xz", listOf("xz", "txz"), prefix("ý7zXZ\u0000")),
        Sig("audio/flac", listOf("flac"), prefix("fLaC")),
        Sig("audio/ogg", listOf("ogg", "oga", "ogv", "opus"), prefix("OggS")),
        Sig("audio/wav", listOf("wav"), riff("WAVE")),
        Sig("video/x-msvideo", listOf("avi"), riff("AVI ")),
        Sig("video/x-matroska", listOf("mkv", "webm", "mka"), prefix("\u001aEß£")),
        Sig("audio/mpeg", listOf("mp3")) { b ->
            prefix("ID3")(b) || (b.size > 1 && b[0] == 0xff.toByte() && (b[1].toInt() and 0xe0) == 0xe0 && (b[1].toInt() and 0x06) != 0)
        },
        Sig("application/vnd.sqlite3", listOf("db", "sqlite", "sqlite3"), prefix("SQLite format 3\u0000")),
        Sig("application/x-elf", listOf("so", "bin", "elf", "o"), prefix("\u007fELF")),
        Sig("application/vnd.microsoft.portable-executable", listOf("exe", "dll", "sys", "scr", "msi", "efi"), prefix("MZ")),
        Sig("application/java-vm", listOf("class"), prefix("Êþº¾")),
        Sig("application/wasm", listOf("wasm"), prefix("\u0000asm")),
        Sig("font/woff", listOf("woff"), prefix("wOFF")),
        Sig("font/woff2", listOf("woff2"), prefix("wOF2")),
        Sig("font/ttf", listOf("ttf"), prefix("\u0000\u0001\u0000\u0000")),
        Sig("font/otf", listOf("otf"), prefix("OTTO")),
    )

    /** Extensions of the binary formats above; generic names used for text too never count. */
    private val binaryExts: Set<String> = signatures.flatMap { it.exts }.toSet() - setOf("bin", "o", "db")

    /** Lowercase extension without the dot; "" when there is none. */
    fun extensionOf(name: String): String = name.substringAfterLast('.', "").lowercase()

    /** Valid UTF-8 (BOM allowed) without NUL, or UTF-16 with a BOM; a character cut off at the end is fine. */
    fun isText(head: ByteArray): Boolean {
        if (head.hasAt(0, "ÿþ") || head.hasAt(0, "þÿ")) return true
        val start = if (head.hasAt(0, "ï»¿")) 3 else 0
        var i = start
        while (i < head.size) {
            val b = head[i].toInt() and 0xff
            if (b == 0) return false
            val n = when {
                b < 0x80 -> 1
                b in 0xc2..0xdf -> 2
                b in 0xe0..0xef -> 3
                b in 0xf0..0xf4 -> 4
                else -> return false
            }
            if (i + n > head.size) {
                // Truncated at the end of the sample: fine if the bytes present are a valid start.
                for (k in i + 1 until head.size) if (!validCont(head, i, k)) return false
                return true
            }
            for (k in i + 1 until i + n) if (!validCont(head, i, k)) return false
            i += n
        }
        return true
    }

    /** Continuation byte k of the sequence at i (incl. the overlong/surrogate/range rules of utf8.DecodeRune). */
    private fun validCont(h: ByteArray, i: Int, k: Int): Boolean {
        val c = h[k].toInt() and 0xff
        if (k == i + 1) {
            val lead = h[i].toInt() and 0xff
            val (lo, hi) = when (lead) {
                0xe0 -> 0xa0 to 0xbf
                0xed -> 0x80 to 0x9f
                0xf0 -> 0x90 to 0xbf
                0xf4 -> 0x80 to 0x8f
                else -> 0x80 to 0xbf
            }
            return c in lo..hi
        }
        return c in 0x80..0xbf
    }

    /** Classifies [head] and compares it with [ext] (lowercase, no dot, "" = none). `editable` is left false. */
    fun detect(head: ByteArray, ext: String): TypeInfo {
        val e = ext.lowercase()
        // UTF-16 with a BOM is text; FF FE would otherwise match the MP3 frame sync.
        val utf16 = head.hasAt(0, "\u00ff\u00fe") || head.hasAt(0, "\u00fe\u00ff")
        if (!utf16) signatures.firstOrNull { it.test(head) }?.let { s ->
            val ok = e in s.exts
            return TypeInfo(s.mime, if (ok) null else s.exts[0], ok)
        }
        if (isText(head)) {
            val ok = e !in binaryExts
            val lower = String(head, 0, minOf(head.size, 512), Charsets.ISO_8859_1).lowercase()
            val trimmed = lower.removePrefix("ï»¿").trim()
            val (mime, detected) = when {
                "<svg" in lower -> "image/svg+xml" to "svg"
                trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html") -> "text/html" to "html"
                else -> "text/plain" to "txt"
            }
            return TypeInfo(mime, if (ok) null else detected, ok, text = true)
        }
        // Unknown binary data: nothing to compare the extension with.
        return TypeInfo("application/octet-stream", null, true)
    }
}
