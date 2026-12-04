package com.lanova.host.ui

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.lanova.host.R
import com.lanova.host.lanova
import com.lanova.host.storage.AccessMethod
import com.lanova.host.storage.RemovableMedia
import com.lanova.host.storage.VolumeInfo
import com.lanova.host.storage.VolumeKind
import kotlinx.coroutines.launch

/** Guided storage access: All files access (full flavor), picked folders (SAF) and removable media. Re-checks on resume. */
@Composable
fun StorageScreen() {
    val ctx = LocalContext.current
    val registry = ctx.lanova.volumes
    val snap by registry.state.collectAsState()
    val scope = rememberCoroutineScope()
    var grantingFor by remember { mutableStateOf<String?>(null) }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { registry.refreshAsync() }

    val pickFolder = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri: Uri? ->
        uri?.let { scope.launch { registry.addPickedTree(it) } }
    }
    val grantRemovable = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val id = grantingFor
        val uri = res.data?.data
        if (id != null && uri != null) scope.launch {
            // The whole drive (document id "<uuid>:") becomes the volume; any folder on it becomes a picked folder.
            if (android.provider.DocumentsContract.getTreeDocumentId(uri).endsWith(":")) registry.grantRemovable(id, uri)
            else registry.addPickedTree(uri)
        }
        grantingFor = null
    }
    val legacyPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { registry.refreshAsync() }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.storage_title), style = MaterialTheme.typography.headlineMedium)
        Text(stringResource(R.string.storage_description), style = MaterialTheme.typography.bodyMedium)

        // ── 1. All files access ──
        Section(stringResource(R.string.storage_allFiles_title), stringResource(R.string.storage_allFiles_body)) {
            if (!snap.allFilesFlavor) {
                Text(stringResource(R.string.storage_allFiles_playNote), style = MaterialTheme.typography.bodySmall)
            } else {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AssistChip(onClick = {}, label = { Text(stringResource(if (snap.allFilesGranted) R.string.storage_allFiles_granted else R.string.storage_allFiles_missing)) })
                    if (!snap.allFilesGranted) {
                        Button(onClick = {
                            if (Build.VERSION.SDK_INT >= 30) {
                                val i = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${ctx.packageName}"))
                                runCatching { ctx.startActivity(i) }.onFailure { ctx.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) }
                            } else {
                                @Suppress("DEPRECATION")
                                legacyPermission.launch(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                            }
                        }) { Text(stringResource(R.string.storage_allFiles_grant)) }
                    }
                }
                Text(stringResource(R.string.storage_allFiles_why), style = MaterialTheme.typography.bodySmall)
                snap.volumes.firstOrNull { it.id == "internal" }?.let { VolumeLine(it) }
            }
        }

        // ── 2. Picked folders (SAF) ──
        Section(stringResource(R.string.storage_picked_title), stringResource(R.string.storage_picked_body)) {
            val picked = snap.volumes.filter { it.kind == VolumeKind.PICKED }
            if (picked.isEmpty()) Text(stringResource(R.string.storage_picked_empty), style = MaterialTheme.typography.bodySmall)
            picked.forEach { v ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        VolumeLine(v)
                        if (!v.available) Text(stringResource(R.string.storage_picked_lost), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    }
                    TextButton(onClick = { scope.launch { registry.remove(v.id) } }) { Text(stringResource(R.string.storage_picked_remove)) }
                }
            }
            OutlinedButton(onClick = { pickFolder.launch(null) }) { Text(stringResource(R.string.storage_picked_add)) }
        }

        // ── 3. Removable media ──
        Section(stringResource(R.string.storage_removable_title), stringResource(R.string.storage_removable_body)) {
            if (snap.removable.isEmpty()) Text(stringResource(R.string.storage_removable_empty), style = MaterialTheme.typography.bodySmall)
            val folderOnly = Build.VERSION.SDK_INT >= 30 && !snap.allFilesGranted
            if (folderOnly && snap.removable.isNotEmpty()) {
                Text(stringResource(R.string.storage_removable_folderOnly), style = MaterialTheme.typography.bodySmall)
            }
            snap.removable.forEach { r ->
                RemovableRow(r, snap.volumes.firstOrNull { it.id == r.id }, folderOnly) {
                    grantingFor = r.id
                    val intent = if (Build.VERSION.SDK_INT >= 29) r.volume.createOpenDocumentTreeIntent() else Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                    grantRemovable.launch(intent)
                }
            }
        }
    }
}

@Composable
private fun Section(title: String, body: String, content: @Composable () -> Unit) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            Text(body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            HorizontalDivider()
            content()
        }
    }
}

@Composable
fun VolumeLine(v: VolumeInfo) {
    val ctx = LocalContext.current
    Column {
        Text(v.name, style = MaterialTheme.typography.bodyLarge)
        Text(v.mountPath, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (v.available && v.totalBytes > 0) {
            Text(
                stringResource(R.string.storage_space, Formatter.formatShortFileSize(ctx, v.freeBytes), Formatter.formatShortFileSize(ctx, v.totalBytes)),
                style = MaterialTheme.typography.bodySmall,
            )
        }
        if (v.readOnly) Text(stringResource(R.string.storage_removable_readOnly), style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun RemovableRow(r: RemovableMedia, v: VolumeInfo?, folderOnly: Boolean, onGrant: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            if (v != null) VolumeLine(v) else Text(r.description, style = MaterialTheme.typography.bodyLarge)
            Text(
                when {
                    !r.mounted -> stringResource(R.string.storage_removable_unmounted)
                    r.access == AccessMethod.FILE -> stringResource(R.string.storage_removable_viaAllFiles)
                    r.access == AccessMethod.SAF -> stringResource(R.string.storage_removable_granted)
                    else -> ""
                },
                style = MaterialTheme.typography.bodySmall,
            )
        }
        if (r.mounted && r.access == null) {
            Button(onClick = onGrant) {
                Text(stringResource(if (folderOnly) R.string.storage_removable_chooseFolder else R.string.storage_removable_grant))
            }
        }
    }
}
