package com.lanova.host.files

import com.lanova.host.server.EventHub
import com.lanova.host.server.ServerEvent
import com.lanova.host.storage.Entry
import com.lanova.host.storage.Location
import com.lanova.host.storage.StorageSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Change detection for `files` events (docs/API.md "Events"). Only folders a client listed in the last
 * [ttlMs] are watched (at most [maxFolders], least recently listed dropped first). Every [intervalMs] each
 * watched folder is listed and compared by a cheap signature (child count + names + newest modification
 * time); this works the same for File and SAF volumes. Changed folders are coalesced for [debounceMs]
 * and published as one event. Polling runs only between [start] and [stop] (while the server runs).
 */
class FolderWatcher(
    private val storage: StorageSource,
    private val events: EventHub,
    private val clock: () -> Long = System::currentTimeMillis,
    val ttlMs: Long = 10 * 60_000L,
    val maxFolders: Int = 256,
    private val intervalMs: Long = 3_000L,
    private val debounceMs: Long = 1_000L,
) {
    private class Watched(var lastListed: Long, var signature: String)

    /** Insertion order = listing order (re-listing re-inserts), so the eldest entry is the least recently listed. */
    private val watched = LinkedHashMap<Location, Watched>()
    private val pending = LinkedHashSet<Location>()
    private var job: Job? = null
    private var flushJob: Job? = null
    private var scope: CoroutineScope? = null

    /** Records that a client listed [loc] with these [children] (the baseline for the next comparison). */
    fun listed(loc: Location, children: List<Entry>) = synchronized(this) {
        val now = clock()
        val sig = signature(children)
        val old = watched.remove(loc)
        watched[loc] = Watched(now, sig)
        prune(now)
        // Changed since the last look (e.g. by this client's own request): other clients still need the event.
        if (old != null && old.signature != sig) queue(listOf(loc))
    }

    fun watchedFolders(): List<Location> = synchronized(this) { prune(clock()); watched.keys.toList() }

    /** Lists every watched folder once; returns the folders whose signature changed since the last look. */
    fun poll(): List<Location> {
        val snapshot = synchronized(this) { prune(clock()); watched.entries.map { it.key to it.value.signature } }
        val changed = mutableListOf<Location>()
        for ((loc, old) in snapshot) {
            val sig = runCatching { storage.provider(loc.volumeId)?.list(loc.rel)?.let(::signature) }.getOrNull() ?: GONE
            if (sig == old) continue
            synchronized(this) {
                val w = watched[loc] ?: return@synchronized
                if (w.signature == old) { w.signature = sig; changed += loc }
            }
        }
        return changed
    }

    fun start(parent: CoroutineScope) = synchronized(this) {
        if (job != null) return@synchronized
        scope = parent
        job = parent.launch(Dispatchers.IO) {
            while (isActive) {
                delay(intervalMs)
                val changed = poll()
                if (changed.isNotEmpty()) queue(changed)
            }
        }
    }

    /** Stops polling and forgets every watched folder. */
    fun stop() = synchronized(this) {
        job?.cancel(); job = null
        flushJob?.cancel(); flushJob = null
        scope = null
        watched.clear(); pending.clear()
    }

    /** Coalesces [folders] and publishes them after [debounceMs]. */
    fun queue(folders: Collection<Location>) = synchronized(this) {
        pending += folders
        val s = scope
        if (s == null) { flush(); return@synchronized }
        if (flushJob?.isActive == true) return@synchronized
        flushJob = s.launch { delay(debounceMs); withContext(Dispatchers.Default) { synchronized(this@FolderWatcher) { flush() } } }
    }

    private fun flush() {
        if (pending.isEmpty()) return
        events.emit(ServerEvent.Files(pending.toList()))
        pending.clear()
    }

    private fun prune(now: Long) {
        watched.entries.removeAll { now - it.value.lastListed > ttlMs }
        while (watched.size > maxFolders) watched.remove(watched.keys.first())
    }

    companion object {
        private const val GONE = "gone"

        /** Child count + names + newest modification time. Upload temp items are ignored. */
        fun signature(children: List<Entry>): String {
            val kids = children.filter { !it.name.startsWith(".lanova-part-") }
            val names = kids.map { it.name }.sorted().joinToString("/")
            return "${kids.size}|${names.length}|${names.hashCode()}|${kids.maxOfOrNull { it.modifiedAt } ?: 0}"
        }
    }
}
