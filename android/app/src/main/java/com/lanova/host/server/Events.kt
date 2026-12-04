package com.lanova.host.server

import com.lanova.host.auth.User
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Location
import com.lanova.host.storage.Scopes
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Serializable

/** Server-sent events beyond hello/heartbeat/shutdown (docs/API.md "Events"). */
sealed class ServerEvent {
    /** [change] is one of `mounted`, `ejected`, `granted`, `revoked`; [volumeId] is the registry id (sent as "v" + id). */
    data class Storage(val change: String, val volumeId: String, val name: String) : ServerEvent()
    /** Folders whose direct contents changed (coalesced). */
    data class Files(val folders: List<Location>) : ServerEvent()

    companion object {
        const val MOUNTED = "mounted"
        const val EJECTED = "ejected"
        const val GRANTED = "granted"
        const val REVOKED = "revoked"
    }
}

@Serializable data class StorageEventJson(val change: String, val volumeId: String, val name: String)
@Serializable data class FilesEventJson(val folderIds: List<String>)

/**
 * The SSE `event` name and JSON `data` for [user], or null when the user may not see it
 * (folders outside the user's scopes are dropped, volumes the user cannot open are not reported).
 */
fun ServerEvent.encodeFor(user: User): Pair<String, String>? = when (this) {
    is ServerEvent.Storage -> {
        if (Scopes.rootsOn(user.allAccess, user.scopePaths, volumeId).isEmpty()) null
        else "storage" to ApiJson.encodeToString(StorageEventJson.serializer(), StorageEventJson(change, "v$volumeId", name))
    }
    is ServerEvent.Files -> {
        val ids = folders.filter { Scopes.allows(user.allAccess, user.scopePaths, it) }.map(ItemIds::encode).distinct()
        if (ids.isEmpty()) null else "files" to ApiJson.encodeToString(FilesEventJson.serializer(), FilesEventJson(ids))
    }
}

/** Process-wide event bus: the storage registry and the folder watcher publish, every `/api/events` stream listens. */
class EventHub {
    private val flow = MutableSharedFlow<ServerEvent>(extraBufferCapacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val events: SharedFlow<ServerEvent> = flow
    /** Number of open event streams. */
    val subscribers: StateFlow<Int> get() = flow.subscriptionCount
    fun emit(e: ServerEvent) { flow.tryEmit(e) }
}
