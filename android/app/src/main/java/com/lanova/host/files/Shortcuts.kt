package com.lanova.host.files

import java.io.InputStream

/**
 * Shortcut files (docs/API.md "Shortcuts and links"): Windows shell links (`.lnk`, MS-SHLLINK), Internet
 * shortcuts (`.url`) and freedesktop `.desktop` files of `Type=Link`. Pure parsing, no storage access;
 * every read is bounds-checked so a crafted file can only produce [Parsed.NotLink].
 */
object Shortcuts {
    /** Shortcut files above this size are not shortcuts. */
    const val MAX_BYTES = 1L shl 20

    sealed interface Parsed {
        /** A path as written in the shortcut, `/`-separated (absolute, drive-qualified or relative). */
        data class Path(val kind: String, val path: String, val fallback: String? = null) : Parsed
        data class Url(val kind: String, val url: String) : Parsed
        data class Unsupported(val kind: String) : Parsed
        data object NotLink : Parsed
    }

    /** The shortcut kind for a file name, or null when the extension is not one. */
    fun kindOf(name: String): String? = when (name.substringAfterLast('.', "").lowercase()) {
        "lnk" -> "lnk"
        "url" -> "url"
        "desktop" -> "desktop"
        else -> null
    }

    /** Reads at most [MAX_BYTES]; null when the stream is longer. */
    fun readLimited(input: InputStream): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            if (out.size() > MAX_BYTES) return null
        }
        return out.toByteArray()
    }

    fun parse(kind: String, bytes: ByteArray): Parsed = when (kind) {
        "lnk" -> parseLnkPaths(bytes).let { if (it.isEmpty()) Parsed.NotLink else Parsed.Path("lnk", it[0], it.getOrNull(1)) }
        "url" -> iniValue(bytes, "internetshortcut", requireLink = false)?.let { classify("url", it) } ?: Parsed.NotLink
        "desktop" -> iniValue(bytes, "desktop entry", requireLink = true)?.let { classify("desktop", it) } ?: Parsed.NotLink
        else -> Parsed.NotLink
    }

    /** `http(s)` → url, `file:` → path, another scheme → unsupported, no scheme → path. */
    internal fun classify(kind: String, raw: String): Parsed {
        val v = raw.trim()
        if (v.isEmpty()) return Parsed.NotLink
        val scheme = Regex("^([A-Za-z][A-Za-z0-9+.-]*):").find(v)?.groupValues?.get(1)?.lowercase()
        // A single letter is a drive ("C:\..."), not a scheme.
        if (scheme == null || scheme.length == 1) return Parsed.Path(kind, v.replace('\\', '/'))
        return when (scheme) {
            "http", "https" -> Parsed.Url(kind, v)
            "file" -> fileUrlPath(v)?.let { Parsed.Path(kind, it) } ?: Parsed.NotLink
            else -> Parsed.Unsupported(kind)
        }
    }

    /** `file:///a/b` → `/a/b`; `file://localhost/a` → `/a`; another host → `//host/a` (a network path). */
    private fun fileUrlPath(v: String): String? {
        var rest = v.substring(5)
        if (rest.startsWith("//")) {
            rest = rest.substring(2)
            val slash = rest.indexOf('/')
            val host = if (slash < 0) rest else rest.substring(0, slash)
            val path = if (slash < 0) "/" else rest.substring(slash)
            rest = if (host.isEmpty() || host.equals("localhost", ignoreCase = true)) path else "//$host$path"
        }
        val decoded = runCatching { percentDecode(rest) }.getOrNull() ?: return null
        if ('\u0000' in decoded) return null
        // file:///C:/x → C:/x
        val p = decoded.replace('\\', '/')
        return if (Regex("^/[A-Za-z]:").containsMatchIn(p)) p.substring(1) else p
    }

    private fun percentDecode(s: String): String {
        val out = java.io.ByteArrayOutputStream()
        var i = 0
        while (i < s.length) {
            if (s[i] == '%') {
                require(i + 2 < s.length) { "bad escape" }
                out.write(s.substring(i + 1, i + 3).toInt(16))
                i += 3
            } else {
                val next = s.indexOf('%', i).let { if (it < 0) s.length else it }
                out.write(s.substring(i, next).toByteArray(Charsets.UTF_8))
                i = next
            }
        }
        return out.toString(Charsets.UTF_8.name())
    }

    /**
     * The `URL=` value of the section [section] (lower case) of an INI-style file. With [requireLink], the
     * section must also say `Type=Link` (a `.desktop` file of another type is not a shortcut).
     */
    private fun iniValue(bytes: ByteArray, section: String, requireLink: Boolean): String? {
        var text = String(bytes, Charsets.UTF_8)
        if (text.startsWith("\uFEFF")) text = text.substring(1)
        var inSection = false
        var url: String? = null
        var type: String? = null
        for (line0 in text.lineSequence()) {
            val line = line0.trim()
            if (line.isEmpty() || line.startsWith("#") || line.startsWith(";")) continue
            if (line.startsWith("[") && line.endsWith("]")) {
                if (inSection) break
                inSection = line.substring(1, line.length - 1).trim().lowercase() == section
                continue
            }
            if (!inSection) continue
            val eq = line.indexOf('=')
            if (eq <= 0) continue
            val key = line.substring(0, eq).trim()
            val value = line.substring(eq + 1).trim()
            when {
                key.equals("URL", ignoreCase = true) && url == null -> url = value
                key == "Type" && type == null -> type = value
            }
        }
        if (requireLink && type != "Link") return null
        return url?.takeIf { it.isNotEmpty() }
    }

    // ── MS-SHLLINK ──

    private val LINK_CLSID = byteArrayOf(
        0x01, 0x14, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xC0.toByte(), 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46,
    )
    private const val HAS_ID_LIST = 0x1
    private const val HAS_LINK_INFO = 0x2
    private const val HAS_NAME = 0x4
    private const val HAS_RELATIVE_PATH = 0x8
    private const val IS_UNICODE = 0x80
    private const val VOLUME_ID_AND_LOCAL_BASE_PATH = 0x1

    private class Bad : Exception()

    private class Reader(val b: ByteArray) {
        fun u16(at: Int): Int { need(at, 2); return (b[at].toInt() and 0xFF) or ((b[at + 1].toInt() and 0xFF) shl 8) }
        fun u32(at: Int): Long { need(at, 4); return u16(at).toLong() or (u16(at + 2).toLong() shl 16) }
        fun need(at: Int, n: Int) { if (at < 0 || n < 0 || at.toLong() + n > b.size) throw Bad() }

        /** NUL-terminated single-byte string at [at], not past [end]. */
        fun ansiz(at: Int, end: Int): String {
            need(at, 0)
            var i = at
            while (true) { if (i >= end || i >= b.size) throw Bad(); if (b[i].toInt() == 0) break; i++ }
            return String(b, at, i - at, Charsets.ISO_8859_1)
        }

        /** NUL-terminated UTF-16LE string at [at], not past [end]. */
        fun unicodez(at: Int, end: Int): String {
            need(at, 0)
            var i = at
            while (true) { if (i + 1 >= end || i + 1 >= b.size) throw Bad(); if (b[i].toInt() == 0 && b[i + 1].toInt() == 0) break; i += 2 }
            return String(b, at, i - at, Charsets.UTF_16LE)
        }
    }

    /** The target path of a shell link, or null when it is not one or names no local path. */
    internal fun parseLnk(bytes: ByteArray): String? = parseLnkPaths(bytes).firstOrNull()

    /** LocalBasePath + CommonPathSuffix first when present, then RELATIVE_PATH (the fallback). */
    internal fun parseLnkPaths(bytes: ByteArray): List<String> = try {
        lnk(Reader(bytes))
    } catch (_: Bad) {
        emptyList()
    }

    private fun lnk(r: Reader): List<String> {
        if (r.u32(0) != 0x4CL) return emptyList()
        r.need(4, 16)
        for (i in LINK_CLSID.indices) if (r.b[4 + i] != LINK_CLSID[i]) return emptyList()
        val flags = r.u32(0x14).toInt()
        var pos = 0x4C
        if (flags and HAS_ID_LIST != 0) pos += 2 + r.u16(pos)
        var local: String? = null
        if (flags and HAS_LINK_INFO != 0) {
            val size = r.u32(pos)
            if (size < 0x1C || pos + size > r.b.size) throw Bad()
            val end = pos + size.toInt()
            val headerSize = r.u32(pos + 4)
            val infoFlags = r.u32(pos + 8).toInt()
            if (infoFlags and VOLUME_ID_AND_LOCAL_BASE_PATH != 0) {
                val baseOff = r.u32(pos + 16).toInt()
                val suffixOff = r.u32(pos + 24).toInt()
                local = if (headerSize >= 0x24) {
                    val baseU = r.u32(pos + 28).toInt()
                    val suffixU = r.u32(pos + 32).toInt()
                    val base = if (baseU in 1 until size) r.unicodez(pos + baseU, end) else r.ansiz(pos + baseOff, end)
                    base + (if (suffixU in 1 until size) r.unicodez(pos + suffixU, end) else if (suffixOff in 1 until size) r.ansiz(pos + suffixOff, end) else "")
                } else {
                    if (baseOff !in 1 until size) throw Bad()
                    r.ansiz(pos + baseOff, end) + (if (suffixOff in 1 until size) r.ansiz(pos + suffixOff, end) else "")
                }
            }
            pos = end
        }
        val localPath = local?.let(::clean)
        if (flags and HAS_RELATIVE_PATH == 0) return listOfNotNull(localPath)
        val unicode = flags and IS_UNICODE != 0
        fun counted(at: Int): Pair<String, Int> {
            val n = r.u16(at)
            val len = if (unicode) n * 2 else n
            r.need(at + 2, len)
            val s = String(r.b, at + 2, len, if (unicode) Charsets.UTF_16LE else Charsets.ISO_8859_1)
            return s to at + 2 + len
        }
        // A broken StringData keeps a usable LinkInfo path.
        val relative = try {
            if (flags and HAS_NAME != 0) pos = counted(pos).second
            clean(counted(pos).first)
        } catch (_: Bad) {
            if (localPath == null) throw Bad()
            null
        }
        return listOfNotNull(localPath, relative).distinct()
    }

    private fun clean(p: String): String? = p.takeIf { it.isNotEmpty() && '\u0000' !in it }?.replace('\\', '/')
}
