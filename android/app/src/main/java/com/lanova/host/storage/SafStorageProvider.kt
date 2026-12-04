package com.lanova.host.storage

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.Point
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/**
 * Volume backed by a Storage Access Framework tree the user granted (picked folder, SD card, USB drive).
 * Paths are resolved by walking child *names* from the granted tree root; client input never becomes a
 * URI or document id, so SAF URI tricks cannot reach documents outside the grant.
 */
class SafStorageProvider(override val info: VolumeInfo, private val resolver: ContentResolver, val treeUri: Uri) : StorageProvider {
    private val rootDocId: String = DocumentsContract.getTreeDocumentId(treeUri)

    private data class Doc(val id: String, val entry: Entry, val flags: Int)

    private val projection = arrayOf(
        Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
        Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS,
    )

    private fun uriOf(docId: String) = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)

    private fun children(docId: String): List<Doc> {
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId)
        val out = mutableListOf<Doc>()
        resolver.query(uri, projection, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                val mime = c.getString(2)
                val dir = mime == Document.MIME_TYPE_DIR
                out += Doc(
                    c.getString(0),
                    Entry(
                        name = c.getString(1) ?: continue,
                        isDirectory = dir,
                        size = if (dir || c.isNull(3)) 0 else c.getLong(3),
                        modifiedAt = if (c.isNull(4)) 0 else c.getLong(4),
                        mimeType = if (dir) null else mime,
                        ref = c.getString(0),
                    ),
                    if (c.isNull(5)) 0 else c.getInt(5),
                )
            }
        } ?: throw FileNotFoundException(info.id)
        return out
    }

    private fun rootDoc(): Doc {
        resolver.query(uriOf(rootDocId), projection, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                return Doc(rootDocId, Entry(c.getString(1) ?: info.name, true, 0, if (c.isNull(4)) 0 else c.getLong(4), null), if (c.isNull(5)) 0 else c.getInt(5))
            }
        }
        throw FileNotFoundException(info.id)
    }

    /** Walks [rel] name by name from the tree root. */
    private fun find(rel: String): Doc? {
        val norm = PathRules.normalize(rel) ?: throw OutsideVolumeException(rel)
        var cur = rootDoc()
        if (norm.isEmpty()) return cur
        for (part in norm.split('/')) {
            if (!cur.entry.isDirectory) return null
            cur = children(cur.id).firstOrNull { it.entry.name == part } ?: return null
        }
        return cur
    }

    private fun need(rel: String) = find(rel) ?: throw FileNotFoundException(rel)
    private fun needDir(rel: String) = find(rel)?.takeIf { it.entry.isDirectory } ?: throw FileNotFoundException(rel)

    override fun stat(rel: String): Entry? = find(rel)?.entry

    override fun list(rel: String): List<Entry> = children(needDir(rel).id).map { it.entry }

    /** [ref] is a document id this provider listed below its own tree, so no path walk is needed per file. */
    override fun scanList(rel: String, ref: String?): List<Entry> = if (ref == null) list(rel) else children(ref).map { it.entry }

    override fun scanOpen(rel: String, ref: String?): InputStream =
        if (ref == null) openRead(rel) else resolver.openInputStream(uriOf(ref)) ?: throw FileNotFoundException(rel)

    override fun openRead(rel: String): InputStream {
        val d = need(rel).takeIf { !it.entry.isDirectory } ?: throw FileNotFoundException(rel)
        return resolver.openInputStream(uriOf(d.id)) ?: throw FileNotFoundException(rel)
    }

    /** createDocument may silently pick another name ("a (1)"); refuse that instead of guessing. */
    private fun create(parent: Doc, mime: String, name: String): Uri {
        if (children(parent.id).any { it.entry.name == name }) throw ExistsException(name)
        val uri = DocumentsContract.createDocument(resolver, uriOf(parent.id), mime, name) ?: throw IOException("Could not create \"$name\"")
        val created = resolver.query(uri, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        if (created != name) {
            runCatching { DocumentsContract.deleteDocument(resolver, uri) }
            throw ExistsException(name)
        }
        return uri
    }

    override fun mkdir(parentRel: String, name: String) {
        create(needDir(parentRel), Document.MIME_TYPE_DIR, name)
    }

    override fun rename(rel: String, newName: String) {
        if (rel.isEmpty()) throw SecurityException("The volume root cannot be renamed")
        val d = need(rel)
        val parent = needDir(rel.substringBeforeLast('/', ""))
        if (children(parent.id).any { it.entry.name == newName && it.id != d.id }) throw ExistsException(newName)
        DocumentsContract.renameDocument(resolver, uriOf(d.id), newName) ?: throw IOException("Could not rename")
    }

    override fun delete(rel: String) {
        if (rel.isEmpty()) throw SecurityException("The volume root cannot be deleted")
        // Document providers delete folders recursively.
        if (!DocumentsContract.deleteDocument(resolver, uriOf(need(rel).id))) throw IOException("Could not delete")
    }

    override fun moveWithin(rel: String, destParentRel: String, name: String): Boolean {
        val d = need(rel)
        if (d.flags and Document.FLAG_SUPPORTS_MOVE == 0) return false
        val srcParent = needDir(rel.substringBeforeLast('/', ""))
        val dest = needDir(destParentRel)
        if (children(dest.id).any { it.entry.name == name }) throw ExistsException(name)
        if (d.entry.name != name && children(dest.id).any { it.entry.name == d.entry.name }) return false
        val moved = DocumentsContract.moveDocument(resolver, uriOf(d.id), uriOf(srcParent.id), uriOf(dest.id)) ?: return false
        if (d.entry.name != name) DocumentsContract.renameDocument(resolver, moved, name)
        return true
    }

    override fun writeNew(parentRel: String, name: String, modifiedAt: Long?, body: (OutputStream) -> Unit) {
        val parent = needDir(parentRel)
        if (children(parent.id).any { it.entry.name == name }) throw ExistsException(name)
        val tmpName = ".lanova-part-" + System.nanoTime().toString(36)
        val tmp = create(parent, "application/octet-stream", tmpName)
        var done = false
        try {
            (resolver.openOutputStream(tmp, "w") ?: throw IOException("Could not write")).use(body)
            if (children(parent.id).any { it.entry.name == name }) throw ExistsException(name)
            DocumentsContract.renameDocument(resolver, tmp, name) ?: throw IOException("Could not finish writing")
            done = true
        } finally {
            if (!done) runCatching { DocumentsContract.deleteDocument(resolver, tmp) }
        }
    }

    override fun replaceContent(rel: String, body: (OutputStream) -> Unit) {
        val d = need(rel)
        if (d.entry.isDirectory) throw FileNotFoundException(rel)
        // Document providers have no atomic replace; "wt" truncates and rewrites in place.
        (resolver.openOutputStream(uriOf(d.id), "wt") ?: throw IOException("Could not write")).use(body)
    }

    override fun thumbnail(rel: String, sizePx: Int): Bitmap? = runCatching {
        val d = find(rel) ?: return null
        DocumentsContract.getDocumentThumbnail(resolver, uriOf(d.id), Point(sizePx, sizePx), null)
    }.getOrNull()
}
