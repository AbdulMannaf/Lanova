package com.lanova.host.server

import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Perm
import com.lanova.host.auth.User
import com.lanova.host.storage.AccessMethod
import com.lanova.host.storage.ItemIds
import com.lanova.host.storage.Scopes
import com.lanova.host.storage.StorageSource
import com.lanova.host.storage.VolumeInfo
import com.lanova.host.storage.VolumeKind
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.routing.Route
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class VolumeJson(
    val id: String,
    val name: String,
    val mountPath: String,
    val kind: String,
    val fileSystem: String,
    val totalBytes: Long,
    val usedBytes: Long,
    val rootFolderId: String?,
    val access: String,
    val note: String? = null,
)

@Serializable
data class StorageInfoJson(
    val totalBytes: Long,
    val usedBytes: Long,
    val freeBytes: Long,
    val rootLabel: String,
    val breakdown: List<String>,
    val volumes: List<VolumeJson>,
    val fileCount: Int,
    val folderCount: Int,
)

val User.scopePaths: List<String> get() = scopes.filter { it.kind == "path" }.map { it.path }

/** Volumes the user may open, as `StorageInfo` (docs/API.md; desktop api/host.go storage()). */
fun storageInfo(user: User, volumes: List<VolumeInfo>): StorageInfoJson {
    val out = mutableListOf<VolumeJson>()
    val counted = mutableSetOf<String>()
    var total = 0L
    var free = 0L
    for (v in volumes) {
        // A SAF volume or folder whose device is not connected is hidden until it is mounted again.
        if (!v.available && v.removable && v.method == AccessMethod.SAF) continue
        val roots = Scopes.rootsOn(user.allAccess, user.scopePaths, v.id)
        if (roots.isEmpty()) continue // volumes the user cannot access are not shown
        var access = user.accessLevel
        if (v.readOnly && access == "read-write") access = "read-only"
        val kind = when (v.kind) {
            VolumeKind.PICKED -> if (v.removable) "sdcard" else "internal"
            VolumeKind.INTERNAL -> "internal"
            VolumeKind.SDCARD -> "sdcard"
            VolumeKind.USB -> "removable"
        }
        val note = when {
            !v.available -> "Not available"
            v.kind == VolumeKind.PICKED -> "Selected folder"
            else -> null
        }
        out += VolumeJson(
            id = "v" + v.id, name = v.name, mountPath = v.mountPath, kind = kind, fileSystem = "",
            totalBytes = v.totalBytes, usedBytes = (v.totalBytes - v.freeBytes).coerceAtLeast(0),
            rootFolderId = if (v.available) ItemIds.encode(roots.first()) else null, access = access, note = note,
        )
        if (v.available && counted.add(v.deviceKey)) {
            total += v.totalBytes
            free += v.freeBytes
        }
    }
    return StorageInfoJson(
        totalBytes = total, usedBytes = (total - free).coerceAtLeast(0), freeBytes = free,
        rootLabel = if (out.size == 1) out[0].name else "${out.size} volumes",
        breakdown = emptyList(), volumes = out, fileCount = 0, folderCount = 0,
    )
}

/** `rootFolderId` is `string | null` in the contract: always sent, null included; an absent `note` is omitted. */
private val StorageJson = Json { explicitNulls = true; encodeDefaults = false }

fun Route.storageRoutes(auth: AuthService, storage: StorageSource) {
    authed(auth, "/storage", HttpMethod.Get) { c ->
        if (!need(c, Perm.BROWSE)) return@authed
        respondJson(HttpStatusCode.OK, StorageJson.encodeToString(StorageInfoJson.serializer(), storageInfo(c.user, storage.volumes())))
    }
}
