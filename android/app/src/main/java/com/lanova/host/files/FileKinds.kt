package com.lanova.host.files

/** File kinds, mirroring web/indigo/src/utils/files.ts and the desktop host (files/kind.go). */
object FileKinds {
    private val byExt = HashMap<String, String>().apply {
        fun reg(kind: String, exts: String) = exts.split(' ').forEach { put(it, kind) }
        reg("pdf", "pdf")
        reg("image", "jpg jpeg png gif webp svg heic bmp avif tiff ico")
        reg("video", "mp4 mov mkv webm avi m4v 3gp")
        reg("audio", "mp3 flac wav m4a ogg aac opus amr")
        reg("text", "txt md log rtf ini cfg conf")
        reg("document", "doc docx odt pages")
        reg("spreadsheet", "xls xlsx ods csv numbers")
        reg("presentation", "ppt pptx odp key")
        reg("archive", "zip rar 7z gz tar bz2 xz iso img tgz apk")
        reg("code", "ts tsx js jsx json css scss html htm py go kt java c cpp h rs sh ps1 bat yml yaml sql xml php rb swift toml")
    }

    /** Lower-case extension without the dot, "" if none (".bashrc" has none). */
    fun extension(name: String): String {
        val i = name.lastIndexOf('.')
        if (i <= 0 || i == name.length - 1) return ""
        return name.substring(i + 1).lowercase()
    }

    fun kind(name: String, isDir: Boolean): String = if (isDir) "folder" else byExt[extension(name)] ?: "other"

    /** MIME type by extension with sensible fallbacks for types Android's table lacks. */
    fun mime(name: String, providerMime: String?): String {
        val ext = extension(name)
        KNOWN[ext]?.let { return it }
        if (!providerMime.isNullOrBlank() && providerMime != "application/octet-stream") return providerMime
        return com.lanova.host.storage.mimeOf(name) ?: "application/octet-stream"
    }

    /** Common types, independent of the device's MIME table (which differs between Android versions). */
    private val KNOWN = mapOf(
        "txt" to "text/plain", "md" to "text/markdown", "log" to "text/plain", "csv" to "text/csv", "ini" to "text/plain",
        "ts" to "text/plain", "tsx" to "text/plain", "kt" to "text/plain", "go" to "text/plain", "rs" to "text/plain",
        "yml" to "text/plain", "yaml" to "text/plain", "toml" to "text/plain", "py" to "text/plain", "sh" to "text/plain",
        "html" to "text/html", "htm" to "text/html", "css" to "text/css", "js" to "text/javascript", "json" to "application/json",
        "xml" to "application/xml", "svg" to "image/svg+xml", "pdf" to "application/pdf", "zip" to "application/zip",
        "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "png" to "image/png", "gif" to "image/gif", "webp" to "image/webp",
        "bmp" to "image/bmp", "heic" to "image/heic", "avif" to "image/avif", "ico" to "image/x-icon",
        "mp4" to "video/mp4", "m4v" to "video/mp4", "mov" to "video/quicktime", "mkv" to "video/x-matroska", "webm" to "video/webm",
        "3gp" to "video/3gpp", "mp3" to "audio/mpeg", "m4a" to "audio/mp4", "aac" to "audio/aac", "flac" to "audio/flac",
        "wav" to "audio/wav", "ogg" to "audio/ogg", "opus" to "audio/opus", "apk" to "application/vnd.android.package-archive",
    )

    /** Types that could run script if rendered inline from Lanova's origin. */
    fun isActiveContent(mime: String): Boolean {
        val m = mime.lowercase()
        return listOf("html", "svg", "xml", "javascript").any { it in m }
    }
}
