package com.lanova.host.files

import com.lanova.host.storage.StorageProvider
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.serialization.Serializable

/** JSON `FolderSummary` (docs/API.md "Folder summary"). */
@Serializable
data class FolderSummaryJson(val files: Long, val folders: Long, val size: Long, val skipped: Long, val partial: Boolean)

/**
 * Counts everything inside a folder, recursively, on request only (it can be slow). Unreadable
 * folders count as skipped; the walk stops when the request goes away or after [LIMIT_MS] and then
 * reports `partial`. Same result shape and rules as the desktop host (files/summary.go).
 */
object FolderSummary {
    const val LIMIT_MS = 2 * 60 * 1000L
    private const val MAX_DEPTH = 128

    suspend fun walk(p: StorageProvider, rel: String, ref: String?, now: () -> Long = System::currentTimeMillis): FolderSummaryJson {
        val deadline = now() + LIMIT_MS
        var files = 0L
        var folders = 0L
        var size = 0L
        var skipped = 0L
        var partial = false
        val seen = HashSet<Any>()
        // Iterative depth-first walk: (rel, ref, depth).
        val stack = ArrayDeque<Triple<String, String?, Int>>()
        stack.addLast(Triple(rel, ref, 0))
        p.fileKey(rel)?.let(seen::add)
        while (stack.isNotEmpty()) {
            if (!currentCoroutineContext().isActive || now() > deadline) {
                partial = true
                break
            }
            val (dir, dirRef, depth) = stack.removeLast()
            val entries = try {
                p.scanList(dir, dirRef)
            } catch (e: Exception) {
                skipped++
                continue
            }
            for (e in entries) {
                val child = if (dir.isEmpty()) e.name else "$dir/${e.name}"
                if (e.isDirectory) {
                    folders++
                    // Links back into a parent would loop forever.
                    val key = p.fileKey(child)
                    if (depth + 1 >= MAX_DEPTH || (key != null && !seen.add(key))) continue
                    stack.addLast(Triple(child, e.ref, depth + 1))
                } else {
                    files++
                    size += e.size
                }
            }
        }
        return FolderSummaryJson(files, folders, size, skipped, partial)
    }
}
