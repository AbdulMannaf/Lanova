package com.lanova.host.storage

import com.lanova.host.server.ServerEvent

/**
 * What the registry knows about one removable volume or SAF folder between two scans.
 * [picked] = a folder the user picked (exists only while granted); otherwise a physical removable volume. */
data class MediaState(val name: String, val mounted: Boolean, val access: Boolean, val removable: Boolean, val picked: Boolean = false)

/** One `storage` event plus what the host app needs to decide on a permission prompt. */
data class StorageChange(val change: String, val volumeId: String, val name: String, val access: Boolean, val removable: Boolean) {
    fun toEvent() = ServerEvent.Storage(change, volumeId, name)
}

object StorageChanges {
    /**
     * Changes between two scans: a volume that appears or becomes mounted is `mounted`, one that disappears
     * or unmounts is `ejected`; while it stays mounted, gaining access is `granted` and losing it `revoked`.
     */
    fun diff(prev: Map<String, MediaState>, next: Map<String, MediaState>): List<StorageChange> = buildList {
        for ((id, n) in next) {
            val p = prev[id]
            when {
                p == null && n.picked -> add(StorageChange(ServerEvent.GRANTED, id, n.name, n.access, n.removable))
                n.mounted && (p == null || !p.mounted) -> add(StorageChange(ServerEvent.MOUNTED, id, n.name, n.access, n.removable))
                !n.mounted && p != null && p.mounted -> add(StorageChange(ServerEvent.EJECTED, id, n.name, n.access, n.removable))
                n.mounted && p != null && p.access != n.access ->
                    add(StorageChange(if (n.access) ServerEvent.GRANTED else ServerEvent.REVOKED, id, n.name, n.access, n.removable))
                // A grant added for a volume that is not mounted (rare) is reported when it mounts.
            }
        }
        for ((id, p) in prev) {
            if (id in next) continue
            if (p.picked) add(StorageChange(ServerEvent.REVOKED, id, p.name, false, p.removable))
            else if (p.mounted) add(StorageChange(ServerEvent.EJECTED, id, p.name, false, p.removable))
        }
    }
}
