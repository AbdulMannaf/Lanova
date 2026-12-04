package com.lanova.host.storage

import java.util.Base64

/** A location inside a volume. [rel] is "" for the volume root, otherwise "a/b/c" (no leading or trailing slash). */
data class Location(val volumeId: String, val rel: String) {
    val name: String get() = rel.substringAfterLast('/')
    val parent: Location? get() = if (rel.isEmpty()) null else Location(volumeId, rel.substringBeforeLast('/', ""))
    fun child(name: String) = Location(volumeId, if (rel.isEmpty()) name else "$rel/$name")
    /** Scope string stored in user_scopes.path: "volumeId" or "volumeId:rel". */
    val scopeKey: String get() = if (rel.isEmpty()) volumeId else "$volumeId:$rel"

    companion object {
        fun parseScope(s: String): Location? {
            val vol = s.substringBefore(':')
            val rel = if (':' in s) s.substringAfter(':') else ""
            if (!PathRules.isValidVolumeId(vol)) return null
            return PathRules.normalize(rel)?.let { Location(vol, it) }
        }
    }
}

/**
 * Opaque item ids (ADR-11): `p` + base64url("volumeId:rel"). Like the desktop host's `p<base64url(path)>`,
 * an id encodes volume + path, may change on rename/move, and is only ever decoded here.
 */
object ItemIds {
    const val ROOT = "root"
    private val enc = Base64.getUrlEncoder().withoutPadding()
    private val dec = Base64.getUrlDecoder()

    fun encode(l: Location): String = "p" + enc.encodeToString("${l.volumeId}:${l.rel}".toByteArray(Charsets.UTF_8))

    /** Null for anything malformed (bad base64, unknown shape, "..", NUL, …). */
    fun decode(id: String): Location? {
        if (!id.startsWith("p") || id.length < 2) return null
        val s = runCatching { String(dec.decode(id.substring(1)), Charsets.UTF_8) }.getOrNull() ?: return null
        val vol = s.substringBefore(':', missingDelimiterValue = "")
        if (!PathRules.isValidVolumeId(vol) || ':' !in s) return null
        val rel = PathRules.normalize(s.substringAfter(':')) ?: return null
        if (rel != s.substringAfter(':')) return null // only canonical ids are accepted
        return Location(vol, rel)
    }
}

object PathRules {
    private val volumeId = Regex("^[a-z]+(-[A-Za-z0-9]+)?$")
    fun isValidVolumeId(v: String) = volumeId.matches(v)

    /** Canonical relative path, or null when it tries to escape or contains forbidden characters. */
    fun normalize(rel: String): String? {
        if ('\u0000' in rel || '\\' in rel) return null
        val parts = rel.split('/').filter { it.isNotEmpty() }
        if (parts.any { it == "." || it == ".." }) return null
        return parts.joinToString("/")
    }

    /**
     * A single file or folder name created through the API. Same rule as the desktop host (fsx.ValidName):
     * no `\ / : * ? " < > |`, control characters, or trailing spaces/dots — which FAT32/exFAT SD cards refuse too.
     */
    fun isValidName(n: String): Boolean =
        n.isNotBlank() && n != "." && n != ".." && n.toByteArray(Charsets.UTF_8).size <= 255 &&
            n.trimEnd(' ', '.') == n && n.none { it in "\\/:*?\"<>|" || it < ' ' }

    /** Other apps' private data and Lanova's own trash are never listed, read or written (brief §5, §12). */
    fun isForbidden(rel: String): Boolean {
        val r = rel.lowercase()
        return r == "android/data" || r.startsWith("android/data/") || r == "android/obb" || r.startsWith("android/obb/") ||
            r.split('/').any { it == TRASH_DIR }
    }

    const val TRASH_DIR = ".lanova-trash"
}

/** Per-user location rules: all volumes, selected volumes, or folders inside volumes. */
object Scopes {
    /** True when a user with these scopes may open [l] (the location or anything below a scope root). */
    fun allows(allAccess: Boolean, scopePaths: List<String>, l: Location): Boolean {
        if (allAccess) return true
        return scopePaths.mapNotNull(Location::parseScope).any { s ->
            s.volumeId == l.volumeId && (s.rel.isEmpty() || l.rel == s.rel || l.rel.startsWith(s.rel + "/"))
        }
    }

    /** The user's top-level locations on a volume (the volume root, or the scope folders on it). */
    fun rootsOn(allAccess: Boolean, scopePaths: List<String>, volumeId: String): List<Location> {
        if (allAccess) return listOf(Location(volumeId, ""))
        val mine = scopePaths.mapNotNull(Location::parseScope).filter { it.volumeId == volumeId }
        if (mine.any { it.rel.isEmpty() }) return listOf(Location(volumeId, ""))
        // Drop folders nested inside another scope folder.
        return mine.filter { a -> mine.none { b -> b != a && a.rel.startsWith(b.rel + "/") } }.distinct()
    }
}
