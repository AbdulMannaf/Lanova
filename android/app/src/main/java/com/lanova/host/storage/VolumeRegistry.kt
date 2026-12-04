package com.lanova.host.storage

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.os.storage.StorageManager
import android.os.storage.StorageVolume
import android.provider.DocumentsContract
import androidx.core.content.ContextCompat
import com.lanova.host.BuildConfig
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.data.VolumeEntity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.security.SecureRandom

/** A removable volume the app can see but may not have access to yet (shown in the native Storage screen). */
data class RemovableMedia(val id: String, val description: String, val mounted: Boolean, val readOnly: Boolean, val volume: StorageVolume, val access: AccessMethod?)

data class StorageSnapshot(
    val volumes: List<VolumeInfo>,
    val removable: List<RemovableMedia>,
    val allFilesFlavor: Boolean,
    val allFilesGranted: Boolean,
)

/**
 * Discovers every accessible location and keeps the list current (resume, mount/unmount, grants, revocation).
 *  - `internal`: shared storage via All files access (full flavor only).
 *  - `sd-<uuid>`: SD card / USB drive — directory access with All files access, otherwise a SAF tree grant.
 *  - `saf-<id>`: folders the user picked with the Storage Access Framework (persisted in Room).
 * App-private storage is never a volume.
 */
class VolumeRegistry(private val ctx: Context, private val db: LanovaDatabase) : StorageSource {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val sm = ctx.getSystemService(StorageManager::class.java)
    private val _state = MutableStateFlow(StorageSnapshot(emptyList(), emptyList(), isFullFlavor, false))
    val state: StateFlow<StorageSnapshot> = _state
    @Volatile private var providers: Map<String, StorageProvider> = emptyMap()
    /** Called with every storage change between two scans (storage events, the access prompt). */
    @Volatile var onChange: ((StorageChange) -> Unit)? = null
    private val scanLock = kotlinx.coroutines.sync.Mutex()
    private var lastMedia: Map<String, MediaState>? = null
    /** Last known info of removable volumes, so an ejected card is still listed (as unavailable). */
    private val lastRemovable = java.util.concurrent.ConcurrentHashMap<String, VolumeInfo>()

    companion object {
        val isFullFlavor: Boolean get() = BuildConfig.FLAVOR == "full"
        private const val EXTERNAL_AUTHORITY = "com.android.externalstorage.documents"
    }

    override fun provider(volumeId: String): StorageProvider? = providers[volumeId]?.takeIf { it.info.available }
    override fun volumes(): List<VolumeInfo> = _state.value.volumes

    fun refreshAsync() = scope.launch { refresh() }

    /** Re-scans everything (cheap: no directory walks). */
    suspend fun refresh(): StorageSnapshot = withContext(Dispatchers.IO) { scanLock.withLock { scan() } }

    private suspend fun scan(): StorageSnapshot {
        val full = isFullFlavor && hasAllFilesAccess()
        val persisted = ctx.contentResolver.persistedUriPermissions.associateBy { it.uri }
        val saved = db.storage().volumes()
        val map = LinkedHashMap<String, StorageProvider>()
        val media = LinkedHashMap<String, MediaState>()

        if (full) {
            val root = Environment.getExternalStorageDirectory()
            val primary = sm.primaryStorageVolume
            map["internal"] = FileStorageProvider(fileInfo("internal", primary.getDescription(ctx), VolumeKind.INTERNAL, root, removable = false, readOnly = false).copy(deviceKey = "primary"), root)
        }

        val removable = sm.storageVolumes.filter { it.isRemovable && it.uuid != null }.map { v ->
            val id = "sd-" + v.uuid!!.replace(Regex("[^A-Za-z0-9]"), "")
            val state = v.state
            val mounted = state == Environment.MEDIA_MOUNTED || state == Environment.MEDIA_MOUNTED_READ_ONLY
            val ro = state == Environment.MEDIA_MOUNTED_READ_ONLY
            val kind = if (v.getDescription(ctx).contains("USB", ignoreCase = true)) VolumeKind.USB else VolumeKind.SDCARD
            val dir = if (Build.VERSION.SDK_INT >= 30) v.directory else null
            var method: AccessMethod? = null
            if (full && dir != null && mounted && dir.canRead()) {
                map[id] = FileStorageProvider(fileInfo(id, v.getDescription(ctx), kind, dir, removable = true, readOnly = ro || !dir.canWrite()).copy(deviceKey = v.uuid!!), dir)
                method = AccessMethod.FILE
            } else {
                saved.firstOrNull { it.id == id }?.let { e ->
                    val uri = Uri.parse(e.treeUri)
                    val grant = persisted[uri]
                    if (grant != null) {
                        map[id] = SafStorageProvider(safInfo(id, v.getDescription(ctx), kind, uri, available = mounted, readOnly = ro || !grant.isWritePermission, removable = true), ctx.contentResolver, uri)
                        method = AccessMethod.SAF
                    }
                }
            }
            RemovableMedia(id, v.getDescription(ctx), mounted, ro, v, method)
        }

        // Removable volumes that were open and are now ejected/unmounted stay listed as unavailable
        // (the web UI shows them without an "open" action) instead of silently disappearing.
        map.values.filter { it.info.removable && it.info.kind != VolumeKind.PICKED }.forEach { lastRemovable[it.info.id] = it.info }
        val grantedRemovable = saved.filter { it.kind == "removable" }.map { it.id }.toSet()
        for ((id, info) in lastRemovable.toMap()) {
            if (id in map) continue
            if (info.method == AccessMethod.FILE && !full) { lastRemovable.remove(id); continue }
            if (info.method == AccessMethod.SAF && id !in grantedRemovable) { lastRemovable.remove(id); continue }
            map[id] = UnavailableProvider(info.copy(available = false, totalBytes = 0, freeBytes = 0))
        }
        for (e in saved.filter { it.kind == "removable" && it.id !in map }) {
            map[e.id] = UnavailableProvider(
                VolumeInfo(e.id, e.name, VolumeKind.SDCARD, AccessMethod.SAF, e.id, false, false, true, 0, 0, false, false),
            )
        }

        for (e in saved.filter { it.kind == "picked" }) {
            val uri = Uri.parse(e.treeUri)
            val grant = persisted[uri]
            val onRemovable = removable.firstOrNull { r -> treeVolumeUuid(uri)?.let { u -> r.id == "sd-" + u.replace(Regex("[^A-Za-z0-9]"), "") } == true }
            val available = grant != null && (onRemovable?.mounted ?: true)
            map[e.id] = SafStorageProvider(
                safInfo(e.id, e.name, VolumeKind.PICKED, uri, available = available, readOnly = grant?.isWritePermission != true, removable = onRemovable != null),
                ctx.contentResolver, uri,
            )
            media[e.id] = MediaState(e.name, mounted = onRemovable?.mounted ?: true, access = grant != null, removable = onRemovable != null, picked = true)
        }
        removable.forEach { r -> media[r.id] = MediaState(r.description, r.mounted, r.access != null, removable = true) }

        providers = map
        val snap = StorageSnapshot(map.values.map { it.info }, removable, isFullFlavor, full)
        _state.value = snap
        // The first scan only sets the baseline.
        lastMedia?.let { prev -> StorageChanges.diff(prev, media).forEach { ch -> runCatching { onChange?.invoke(ch) } } }
        lastMedia = media
        return snap
    }

    // ── grants ──

    /** Persists a folder the user picked (ACTION_OPEN_DOCUMENT_TREE). Returns the new volume id. */
    suspend fun addPickedTree(uri: Uri): String = withContext(Dispatchers.IO) {
        takePersistable(uri)
        val existing = db.storage().volumes().firstOrNull { it.treeUri == uri.toString() }
        val id = existing?.id ?: ("saf-" + randomId())
        if (existing == null) db.storage().insert(VolumeEntity(id, "picked", treeName(uri), uri.toString(), System.currentTimeMillis()))
        refresh()
        id
    }

    /** Stores the SAF grant for a removable volume (createOpenDocumentTreeIntent on API 29+). */
    suspend fun grantRemovable(id: String, uri: Uri) = withContext(Dispatchers.IO) {
        takePersistable(uri)
        db.storage().delete(id)
        db.storage().insert(VolumeEntity(id, "removable", id, uri.toString(), System.currentTimeMillis()))
        refresh()
    }

    /** Forgets a SAF volume: releases the grant and removes user scopes that pointed at it. */
    suspend fun remove(id: String) = withContext(Dispatchers.IO) {
        db.storage().volumes().firstOrNull { it.id == id }?.let { e ->
            runCatching {
                ctx.contentResolver.releasePersistableUriPermission(Uri.parse(e.treeUri), Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            }
        }
        db.storage().delete(id)
        db.storage().deleteScopesFor(id, "$id:%")
        refresh()
    }

    /**
     * Maps a folder picked with the system picker (scope picker in the user form) to a location on a
     * volume Lanova already opens, or null when it is outside every volume. The picker's grant is not kept.
     */
    fun locationFor(uri: Uri): Location? {
        if (uri.authority != EXTERNAL_AUTHORITY) {
            return providers.values.firstOrNull { (it as? SafStorageProvider)?.treeUri == uri }?.let { Location(it.info.id, "") }
        }
        val docId = DocumentsContract.getTreeDocumentId(uri)
        val vol = docId.substringBefore(':')
        val path = PathRules.normalize(docId.substringAfter(':', "")) ?: return null
        val candidates = providers.values.mapNotNull { p ->
            val prefix: String? = when {
                p is SafStorageProvider && p.treeUri.authority == EXTERNAL_AUTHORITY -> DocumentsContract.getTreeDocumentId(p.treeUri)
                p is FileStorageProvider && p.info.id == "internal" -> "primary:"
                p is FileStorageProvider -> p.info.deviceKey + ":"
                else -> null
            }
            prefix ?: return@mapNotNull null
            val pVol = prefix.substringBefore(':')
            val pPath = PathRules.normalize(prefix.substringAfter(':', "")) ?: return@mapNotNull null
            if (pVol != vol) return@mapNotNull null
            val rel = when {
                pPath.isEmpty() -> path
                path == pPath -> ""
                path.startsWith("$pPath/") -> path.removePrefix("$pPath/")
                else -> return@mapNotNull null
            }
            Location(p.info.id, rel)
        }
        // Prefer the volume that gives the shortest path (the closest root).
        return candidates.minByOrNull { it.rel.length }
    }

    /** Registers mount/unmount/eject receivers; call from the long-lived server service. */
    fun watch(): () -> Unit {
        val r = object : BroadcastReceiver() {
            override fun onReceive(c: Context, i: Intent) { refreshAsync() }
        }
        val f = IntentFilter().apply {
            addAction(Intent.ACTION_MEDIA_MOUNTED); addAction(Intent.ACTION_MEDIA_UNMOUNTED); addAction(Intent.ACTION_MEDIA_EJECT)
            addAction(Intent.ACTION_MEDIA_REMOVED); addAction(Intent.ACTION_MEDIA_BAD_REMOVAL)
            addDataScheme("file")
        }
        ContextCompat.registerReceiver(ctx, r, f, ContextCompat.RECEIVER_EXPORTED) // system broadcasts
        var cb: StorageManager.StorageVolumeCallback? = null
        if (Build.VERSION.SDK_INT >= 30) {
            cb = object : StorageManager.StorageVolumeCallback() {
                override fun onStateChanged(volume: StorageVolume) { refreshAsync() }
            }
            sm.registerStorageVolumeCallback(ctx.mainExecutor, cb)
        }
        refreshAsync()
        return {
            runCatching { ctx.unregisterReceiver(r) }
            if (Build.VERSION.SDK_INT >= 30) cb?.let { sm.unregisterStorageVolumeCallback(it) }
        }
    }

    fun hasAllFilesAccess(): Boolean = when {
        !isFullFlavor -> false
        Build.VERSION.SDK_INT >= 30 -> Environment.isExternalStorageManager()
        else -> ContextCompat.checkSelfPermission(ctx, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
    }

    // ── helpers ──

    private fun takePersistable(uri: Uri) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        runCatching { ctx.contentResolver.takePersistableUriPermission(uri, flags) }
            .onFailure { ctx.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }

    private fun randomId(): String {
        val chars = "abcdefghijklmnopqrstuvwxyz0123456789"
        val rng = SecureRandom()
        return (1..8).map { chars[rng.nextInt(chars.length)] }.joinToString("")
    }

    private fun treeVolumeUuid(uri: Uri): String? {
        if (uri.authority != EXTERNAL_AUTHORITY) return null
        val vol = DocumentsContract.getTreeDocumentId(uri).substringBefore(':')
        return vol.takeIf { it != "primary" && it.isNotEmpty() }
    }

    private fun treeName(uri: Uri): String {
        val docId = DocumentsContract.getTreeDocumentId(uri)
        val path = docId.substringAfter(':', "")
        return path.substringAfterLast('/').ifEmpty {
            runCatching {
                ctx.contentResolver.query(DocumentsContract.buildDocumentUriUsingTree(uri, docId), arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)
                    ?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
            }.getOrNull() ?: docId
        }
    }

    /** "/storage/emulated/0/Download" for externalstorage trees, otherwise the provider + document id. */
    private fun displayPath(uri: Uri): String {
        val docId = DocumentsContract.getTreeDocumentId(uri)
        if (uri.authority == EXTERNAL_AUTHORITY) {
            val vol = docId.substringBefore(':')
            val rest = docId.substringAfter(':', "")
            val base = if (vol == "primary") Environment.getExternalStorageDirectory().path else "/storage/$vol"
            return if (rest.isEmpty()) base else "$base/$rest"
        }
        return "${uri.authority}/$docId"
    }

    private fun fileInfo(id: String, name: String, kind: VolumeKind, root: File, removable: Boolean, readOnly: Boolean): VolumeInfo {
        val (total, free) = runCatching { StatFs(root.path).let { it.totalBytes to it.availableBytes } }.getOrDefault(0L to 0L)
        return VolumeInfo(id, name, kind, AccessMethod.FILE, root.path, true, readOnly, removable, total, free, nativeRenameMove = true, supportsTrash = !readOnly)
    }

    private fun safInfo(id: String, name: String, kind: VolumeKind, uri: Uri, available: Boolean, readOnly: Boolean, removable: Boolean): VolumeInfo {
        val (total, free) = if (available) safSpace(uri) else 0L to 0L
        return VolumeInfo(
            id, name, kind, AccessMethod.SAF, displayPath(uri), available, readOnly, removable, total, free,
            // App-managed trash needs a native move (never a silent copy); other providers delete permanently only.
            nativeRenameMove = uri.authority == EXTERNAL_AUTHORITY, supportsTrash = !readOnly && uri.authority == EXTERNAL_AUTHORITY,
            deviceKey = if (uri.authority == EXTERNAL_AUTHORITY) DocumentsContract.getTreeDocumentId(uri).substringBefore(':') else "${uri.authority}/$id",
        )
    }

    /**
     * Capacity/free space of the storage holding the tree. Querying DocumentsContract roots needs a system-only
     * permission, so shared-storage trees use statfs on the volume path (allowed without file access).
     */
    private fun safSpace(uri: Uri): Pair<Long, Long> = runCatching {
        if (uri.authority != EXTERNAL_AUTHORITY) return@runCatching 0L to 0L
        val vol = DocumentsContract.getTreeDocumentId(uri).substringBefore(':')
        val path = if (vol == "primary") Environment.getExternalStorageDirectory().path else "/storage/$vol"
        StatFs(path).let { it.totalBytes to it.availableBytes }
    }.getOrDefault(0L to 0L)
}
