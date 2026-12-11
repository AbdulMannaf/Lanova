package com.lanova.host.storage

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.ThumbnailUtils
import android.os.Build
import android.util.Size
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.FileTime

/** Volume backed by a real directory (shared storage with All files access, or a removable volume's directory). */
class FileStorageProvider(override val info: VolumeInfo, root: File) : StorageProvider {
    private val rootReal: Path = root.toPath().toRealPath()

    /**
     * Resolves [rel] and refuses anything whose real path leaves the volume. Symlinks are followed with
     * toRealPath (File.canonicalFile does not follow them on every platform); for a path that does not
     * exist yet, its nearest existing parent is resolved instead.
     */
    internal fun resolve(rel: String): File = resolvePath(rel).toFile()

    private fun resolvePath(rel: String): Path {
        val norm = PathRules.normalize(rel) ?: throw OutsideVolumeException(rel)
        val p = if (norm.isEmpty()) rootReal else rootReal.resolve(norm)
        var existing: Path = p
        val missing = ArrayDeque<String>()
        while (!Files.exists(existing, LinkOption.NOFOLLOW_LINKS) || (Files.isSymbolicLink(existing) && !Files.exists(existing))) {
            missing.addFirst(existing.fileName?.toString() ?: throw OutsideVolumeException(rel))
            existing = existing.parent ?: throw OutsideVolumeException(rel)
        }
        var real = existing.toRealPath()
        for (m in missing) real = real.resolve(m)
        if (!real.startsWith(rootReal)) throw OutsideVolumeException(rel)
        return real
    }

    /** The item itself, without following a final symlink (for rename/delete/move of the link itself). */
    private fun itemPath(rel: String): Path {
        val norm = PathRules.normalize(rel) ?: throw OutsideVolumeException(rel)
        if (norm.isEmpty()) return rootReal
        val parent = resolvePath(norm.substringBeforeLast('/', ""))
        return parent.resolve(norm.substringAfterLast('/'))
    }

    override fun stat(rel: String): Entry? = resolve(rel).takeIf { it.exists() }?.toEntry()

    override fun list(rel: String): List<Entry> {
        val dir = resolve(rel)
        if (!dir.isDirectory) throw FileNotFoundException(rel)
        return dir.listFiles().orEmpty().mapNotNull { child ->
            // Hide entries that point outside the volume and broken links.
            runCatching { resolve(joinRel(rel, child.name)) }.getOrNull()?.takeIf { it.exists() }?.toEntry()
        }
    }

    override fun openRead(rel: String): InputStream {
        val f = resolve(rel)
        if (f.isDirectory) throw FileNotFoundException(rel)
        return f.inputStream()
    }

    override fun scanList(rel: String, ref: String?): List<Entry> =
        Files.newDirectoryStream(resolvePath(rel)).use { s -> s.mapNotNull(::scanEntry) }

    override fun scanCount(rel: String, ref: String?): Int =
        Files.newDirectoryStream(resolvePath(rel)).use { s -> s.count() }

    override fun scanStat(rel: String): Entry? {
        val norm = PathRules.normalize(rel) ?: return null
        if (norm.isEmpty()) return scanEntry(rootReal)
        val p = rootReal.resolve(norm)
        // A folder on the way that became a link (or is gone) makes the item unreachable.
        if (runCatching { p.parent.toRealPath() }.getOrNull() != p.parent) return null
        return scanEntry(p)
    }

    /** Never follows links: they and special files are null. */
    private fun scanEntry(p: Path): Entry? {
        val a = runCatching { Files.readAttributes(p, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS) }.getOrNull() ?: return null
        if (a.isSymbolicLink || a.isOther) return null
        val name = p.fileName?.toString() ?: ""
        return Entry(
            name, a.isDirectory, if (a.isDirectory) 0 else a.size(), a.lastModifiedTime().toMillis(),
            if (a.isDirectory) null else mimeOf(name), a.creationTime().toMillis(),
        )
    }

    override fun fileKey(rel: String): Any? =
        runCatching { Files.readAttributes(resolvePath(rel), BasicFileAttributes::class.java).fileKey() }.getOrNull()

    override fun linkTarget(rel: String): String? {
        val p = itemPath(rel)
        if (!Files.isSymbolicLink(p)) return null
        val abs = p.parent.resolve(Files.readSymbolicLink(p)).normalize()
        val real = runCatching { abs.toRealPath() }.getOrNull() ?: abs
        if (!real.startsWith(rootReal)) throw OutsideVolumeException(rel)
        return canonicalRel(rootReal.relativize(real).toString().replace('\\', '/'))
    }

    override fun canonicalRel(rel: String): String {
        val real = resolvePath(rel)
        return rootReal.relativize(real).toString().replace('\\', '/')
    }

    override fun mkdir(parentRel: String, name: String) {
        val target = resolve(joinRel(parentRel, name))
        if (target.exists()) throw ExistsException(name)
        if (!target.mkdir()) throw IOException("Could not create \"$name\"")
    }

    override fun rename(rel: String, newName: String) {
        val src = itemPath(rel)
        val dst = resolvePath(joinRel(rel.substringBeforeLast('/', ""), newName))
        if (Files.exists(dst, LinkOption.NOFOLLOW_LINKS) && !src.toString().equals(dst.toString(), ignoreCase = true)) throw ExistsException(newName)
        try {
            Files.move(src, dst)
        } catch (_: FileAlreadyExistsException) {
            throw ExistsException(newName)
        }
    }

    override fun delete(rel: String) {
        val p = itemPath(rel)
        if (p == rootReal) throw SecurityException("The volume root cannot be deleted")
        if (!Files.exists(p, LinkOption.NOFOLLOW_LINKS)) throw FileNotFoundException(rel)
        // walkFileTree without FOLLOW_LINKS removes links instead of descending into their targets.
        Files.walkFileTree(p, object : SimpleFileVisitor<Path>() {
            override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult { Files.delete(file); return FileVisitResult.CONTINUE }
            override fun postVisitDirectory(dir: Path, exc: IOException?): FileVisitResult {
                if (exc != null) throw exc
                Files.delete(dir)
                return FileVisitResult.CONTINUE
            }
        })
    }

    override fun moveWithin(rel: String, destParentRel: String, name: String): Boolean {
        val src = itemPath(rel)
        val dst = resolvePath(joinRel(destParentRel, name))
        if (Files.exists(dst, LinkOption.NOFOLLOW_LINKS)) throw ExistsException(name)
        return try {
            Files.move(src, dst)
            true
        } catch (_: FileAlreadyExistsException) {
            throw ExistsException(name)
        }
    }

    override fun writeNew(parentRel: String, name: String, modifiedAt: Long?, body: (OutputStream) -> Unit) {
        val target = resolvePath(joinRel(parentRel, name))
        if (Files.exists(target, LinkOption.NOFOLLOW_LINKS)) throw ExistsException(name)
        val tmp = Files.createTempFile(target.parent, ".lanova-part-", "")
        try {
            Files.newOutputStream(tmp).use(body)
            modifiedAt?.let { Files.setLastModifiedTime(tmp, FileTime.fromMillis(it)) }
            try {
                Files.move(tmp, target) // no REPLACE_EXISTING: never overwrites
            } catch (_: FileAlreadyExistsException) {
                throw ExistsException(name)
            }
        } finally {
            Files.deleteIfExists(tmp)
        }
    }

    override fun replaceContent(rel: String, body: (OutputStream) -> Unit) {
        val target = resolvePath(rel)
        if (!Files.isRegularFile(target)) throw FileNotFoundException(rel)
        val tmp = Files.createTempFile(target.parent, ".lanova-part-", "")
        try {
            Files.newOutputStream(tmp).use(body)
            try {
                Files.move(tmp, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE)
            } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
                Files.move(tmp, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
            }
        } finally {
            Files.deleteIfExists(tmp)
        }
    }

    override fun thumbnail(rel: String, sizePx: Int): Bitmap? = runCatching {
        val f = resolve(rel)
        val mime = mimeOf(f.name) ?: return null
        val box = Size(sizePx, sizePx)
        when {
            Build.VERSION.SDK_INT >= 29 && mime.startsWith("image/") -> ThumbnailUtils.createImageThumbnail(f, box, null)
            Build.VERSION.SDK_INT >= 29 && mime.startsWith("video/") -> ThumbnailUtils.createVideoThumbnail(f, box, null)
            Build.VERSION.SDK_INT >= 29 && mime.startsWith("audio/") -> ThumbnailUtils.createAudioThumbnail(f, box, null)
            mime.startsWith("image/") -> decodeSampled(f, sizePx)
            mime.startsWith("video/") || mime.startsWith("audio/") -> MediaThumbs.frameOrCover(f.path, sizePx)
            mime == "application/pdf" -> MediaThumbs.pdfFirstPage(f, sizePx)
            else -> null
        }
    }.getOrNull()

    private fun decodeSampled(f: File, size: Int): Bitmap? {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(f.path, o)
        var sample = 1
        while (o.outWidth / (sample * 2) >= size && o.outHeight / (sample * 2) >= size) sample *= 2
        return BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inSampleSize = sample })
    }

    private fun File.toEntry(): Entry {
        val created = runCatching { Files.readAttributes(toPath(), BasicFileAttributes::class.java).creationTime().toMillis() }.getOrNull()
        return Entry(
            name = name,
            isDirectory = isDirectory,
            size = if (isDirectory) 0 else length(),
            modifiedAt = lastModified(),
            mimeType = if (isDirectory) null else mimeOf(name),
            createdAt = created,
        )
    }
}

internal fun mimeOf(name: String): String? {
    val ext = name.substringAfterLast('.', "").lowercase()
    if (ext.isEmpty()) return null
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
}
