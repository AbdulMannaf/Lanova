package com.lanova.host.files

import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.storage.StorageProvider
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.serialization.Serializable

/**
 * Saved size maps (docs/API.md "Folder sizes"): a finished measurement is kept in memory so
 * opening the folder again shows it at once. Entries expire after [TTL_MS], at most [MAX] are
 * kept (oldest dropped first), and every change made through the API clears them all; changes
 * made outside Lanova are caught by the client measuring again in the background.
 */
object FolderSizeCache {
    const val TTL_MS = 24L * 60 * 60 * 1000
    const val MAX = 50
    private class Entry(val sizes: FolderSizesJson, val at: Long)
    private val map = LinkedHashMap<String, Entry>()

    @Synchronized fun get(key: String, now: Long = System.currentTimeMillis()): Pair<FolderSizesJson, Long>? {
        val e = map[key] ?: return null
        if (now - e.at > TTL_MS) {
            map.remove(key)
            return null
        }
        return e.sizes to e.at
    }

    @Synchronized fun put(key: String, sizes: FolderSizesJson, at: Long) {
        map.remove(key)
        map[key] = Entry(sizes, at)
        while (map.size > MAX) map.remove(map.minByOrNull { it.value.at }!!.key)
    }

    @Synchronized fun clear() = map.clear()
}

/** One direct child of a folder with everything inside it (docs/API.md "Folder sizes"). */
@Serializable
data class SizeEntryJson(val id: String, val name: String, val type: String, val size: Long, val files: Long)

/** JSON `FolderSizes`: the folder's totals and its children, largest first. */
@Serializable
data class FolderSizesJson(
    val files: Long, val folders: Long, val size: Long, val skipped: Long, val partial: Boolean,
    val items: List<SizeEntryJson>, val otherSize: Long, val otherCount: Long,
    /** When the folder was measured (ISO-8601 UTC) and whether this is a saved measurement. */
    val measuredAt: String = "", val cached: Boolean = false,
)

/**
 * Walks a folder once, like [FolderSummary], and adds every file to the direct child it is in.
 * Same rules as the summary, but no time limit: it stops only when the client goes away
 * (the request's coroutine is cancelled). Same result as the desktop host (files/sizes.go).
 */
object FolderSizes {
    const val MAX_ENTRIES = 500
    private const val MAX_DEPTH = 128

    private class Acc(val name: String, val folder: Boolean, var size: Long = 0, var files: Long = 0)

    suspend fun walk(p: StorageProvider, dir: Location, ref: String?): FolderSizesJson {
        var files = 0L
        var folders = 0L
        var size = 0L
        var skipped = 0L
        var partial = false
        val seen = HashSet<Any>()
        p.fileKey(dir.rel)?.let(seen::add)
        val top = LinkedHashMap<String, Acc>()
        // (rel, ref, depth, name of the direct child it belongs to; null = the folder itself)
        data class Job(val rel: String, val ref: String?, val depth: Int, val owner: Acc?)
        val stack = ArrayDeque<Job>()
        stack.addLast(Job(dir.rel, ref, 0, null))
        while (stack.isNotEmpty()) {
            if (!currentCoroutineContext().isActive) {
                partial = true
                break
            }
            val job = stack.removeLast()
            val entries = try {
                p.scanList(job.rel, job.ref)
            } catch (e: Exception) {
                skipped++
                continue
            }
            for (e in entries) {
                val child = if (job.rel.isEmpty()) e.name else "${job.rel}/${e.name}"
                val owner = job.owner ?: top.getOrPut(e.name) { Acc(e.name, e.isDirectory) }
                if (e.isDirectory) {
                    folders++
                    val key = p.fileKey(child)
                    if (job.depth + 1 >= MAX_DEPTH || (key != null && !seen.add(key))) continue
                    stack.addLast(Job(child, e.ref, job.depth + 1, owner))
                } else {
                    files++
                    size += e.size
                    owner.size += e.size
                    owner.files++
                }
            }
        }
        val sorted = top.values.sortedWith(compareByDescending<Acc> { it.size }.thenBy { it.name.lowercase() })
        val shown = sorted.take(MAX_ENTRIES).map {
            SizeEntryJson(ItemIds.encode(dir.child(it.name)), it.name, if (it.folder) "folder" else "file", it.size, it.files)
        }
        val rest = sorted.drop(MAX_ENTRIES)
        return FolderSizesJson(files, folders, size, skipped, partial, shown, rest.sumOf { it.size }, rest.size.toLong())
    }
}
