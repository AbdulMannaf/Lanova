package com.lanova.host.storage

import android.graphics.Bitmap
import java.io.InputStream
import java.io.OutputStream

enum class VolumeKind { INTERNAL, SDCARD, USB, PICKED }
enum class AccessMethod { FILE, SAF }

/**
 * Everything the API and (later) the task engine need to know about a volume, independent of how it
 * is accessed. Capabilities let the web UI disable what is impossible (brief Â§5).
 */
data class VolumeInfo(
    val id: String,
    val name: String,
    val kind: VolumeKind,
    val method: AccessMethod,
    /** Shown as Volume.mountPath: a filesystem path, or the document tree for SAF volumes. */
    val mountPath: String,
    val available: Boolean,
    val readOnly: Boolean,
    val removable: Boolean,
    val totalBytes: Long,
    val freeBytes: Long,
    /** Rename and move within the volume without copying (File: always; SAF: provider-dependent). */
    val nativeRenameMove: Boolean,
    /** App-managed trash possible on this volume (stage 6). */
    val supportsTrash: Boolean,
    /** Physical storage the volume lives on ("primary", a volume uuid, a provider); totals count each once. */
    val deviceKey: String = id,
)

/** Read access to the current volumes, for the HTTP layer (faked in tests). */
interface StorageSource {
    fun volumes(): List<VolumeInfo>
    fun provider(volumeId: String): StorageProvider?
}

data class Entry(
    val name: String,
    val isDirectory: Boolean,
    val size: Long,
    val modifiedAt: Long,
    val mimeType: String?,
    /** Creation time when the provider knows it (File: yes; SAF: no), else null. */
    val createdAt: Long? = null,
    /** Provider-private handle (SAF document id) that avoids walking the path again; never sent to or taken from clients. */
    val ref: String? = null,
)

/**
 * Access to one volume. The API and task engine only use this interface, never java.io.File or
 * DocumentsContract directly, so they do not care which method backs a volume (brief Â§5).
 * Every `rel` is a canonical relative path ([PathRules.normalize]); implementations re-check that the
 * target stays inside the volume (symlinks for File, the granted tree for SAF).
 * Writes never replace an existing item: they throw [ExistsException] instead.
 */
interface StorageProvider {
    val info: VolumeInfo
    fun stat(rel: String): Entry?
    fun list(rel: String): List<Entry>
    fun openRead(rel: String): InputStream

    // Bulk reading for duplicate scans. [ref] is the [Entry.ref] of the same item from an earlier listing, or null.

    /** Children of a folder without symbolic links and special files. */
    fun scanList(rel: String, ref: String?): List<Entry> = list(rel)
    /** Number of children of a folder including the links and special files [scanList] leaves out. */
    fun scanCount(rel: String, ref: String?): Int = scanList(rel, ref).size
    /** The item as [scanList] would report it, or null when it is gone or reached through a link. */
    fun scanStat(rel: String): Entry? = stat(rel)
    fun scanOpen(rel: String, ref: String?): InputStream = openRead(rel)
    /** Identity of the file on disk (equal for hard links), or null when unknown. */
    fun fileKey(rel: String): Any? = null

    // Shortcuts (docs/API.md "Shortcuts and links").

    /**
     * For a symbolic link: the volume-relative path of what it finally points to (it may not exist), or null
     * when [rel] is not a link. Throws [OutsideVolumeException] when the target leaves the volume.
     * Only providers that expose links implement it (SAF has none).
     */
    fun linkTarget(rel: String): String? = null
    /** [rel] after following every link on the way (throws [OutsideVolumeException] when that leaves the volume). */
    fun canonicalRel(rel: String): String = rel

    fun mkdir(parentRel: String, name: String)
    fun rename(rel: String, newName: String)
    /** Deletes a file or a folder with everything in it (symbolic links are removed, never followed). */
    fun delete(rel: String)
    /** Moves within this volume without copying; false when the provider cannot (caller copies instead). */
    fun moveWithin(rel: String, destParentRel: String, name: String): Boolean

    /**
     * Writes a new file through a temporary item next to the target and renames it into place, so no
     * partial file is ever visible under the final name. The temporary item is removed on failure.
     */
    fun writeNew(parentRel: String, name: String, modifiedAt: Long? = null, body: (OutputStream) -> Unit)

    /**
     * Replaces the content of the existing file [rel] (the only write that overwrites; used by the editor).
     * File: temporary file in the same folder, then an atomic rename over the target. SAF: truncating write.
     */
    fun replaceContent(rel: String, body: (OutputStream) -> Unit)

    /** A small preview for images/videos, or null when the provider cannot make one cheaply. */
    fun thumbnail(rel: String, sizePx: Int): Bitmap?
}

class OutsideVolumeException(rel: String) : SecurityException("Path escapes its volume: $rel")
class ExistsException(val name: String) : java.io.IOException("\"$name\" already exists")
class VolumeUnavailableException(id: String) : java.io.IOException("Volume not available: $id")

/** Placeholder for a known volume that is ejected, unmounted or lost its grant. */
class UnavailableProvider(override val info: VolumeInfo) : StorageProvider {
    private fun gone(): Nothing = throw VolumeUnavailableException(info.id)
    override fun stat(rel: String): Entry? = gone()
    override fun list(rel: String): List<Entry> = gone()
    override fun openRead(rel: String): InputStream = gone()
    override fun mkdir(parentRel: String, name: String) = gone()
    override fun rename(rel: String, newName: String) = gone()
    override fun delete(rel: String) = gone()
    override fun moveWithin(rel: String, destParentRel: String, name: String): Boolean = gone()
    override fun writeNew(parentRel: String, name: String, modifiedAt: Long?, body: (OutputStream) -> Unit) = gone()
    override fun replaceContent(rel: String, body: (OutputStream) -> Unit) = gone()
    override fun thumbnail(rel: String, sizePx: Int): Bitmap? = gone()
}

internal fun joinRel(parent: String, name: String) = if (parent.isEmpty()) name else "$parent/$name"
