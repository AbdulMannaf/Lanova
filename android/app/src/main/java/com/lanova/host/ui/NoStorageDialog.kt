package com.lanova.host.ui

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.lanova.host.R
import com.lanova.host.lanova
import com.lanova.host.service.NoStorageGate
import com.lanova.host.service.ServerController
import kotlinx.coroutines.launch

/**
 * Shown when the server is started from the app while Lanova can open no storage ([NoStorageGate.pending]).
 * Offers the existing grant flows (All files access on the full flavor, the system folder picker for internal
 * storage and each SD card / USB drive without access) or "Start anyway". After a grant the server starts.
 */
@Composable
fun NoStorageDialog() {
    val ctx = LocalContext.current
    val registry = ctx.lanova.volumes
    val pending by NoStorageGate.pending.collectAsState()
    val snap by registry.state.collectAsState()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var grantingFor by remember { mutableStateOf<String?>(null) }

    fun finish() {
        val port = NoStorageGate.pending.value?.port
        NoStorageGate.clear(ctx)
        busy = false
        if (port != null) runCatching { ServerController.start(ctx, port) }
    }

    // All files access: Settings returns no result; whatever the user chose, refresh and continue.
    val allFiles = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        scope.launch { registry.refresh(); finish() }
    }
    @Suppress("DEPRECATION")
    val legacy = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        scope.launch { registry.refresh(); finish() }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val id = grantingFor
        grantingFor = null
        val uri: Uri? = res.data?.data
        if (uri == null) { busy = false; return@rememberLauncherForActivityResult } // cancelled: ask again
        scope.launch {
            runCatching {
                // Like the Storage screen: a whole removable drive becomes its volume, any other folder a picked folder.
                if (id != null && DocumentsContract.getTreeDocumentId(uri).endsWith(":")) registry.grantRemovable(id, uri) else registry.addPickedTree(uri)
            }
            finish()
        }
    }

    val p = pending ?: return
    if (busy) return
    val cards = snap.removable.filter { it.mounted && it.access == null }
    AlertDialog(
        onDismissRequest = { NoStorageGate.clear(ctx) },
        title = { Text(stringResource(R.string.noStorage_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.noStorage_body))
                if (snap.allFilesFlavor) {
                    OutlinedButton(onClick = {
                        busy = true
                        if (Build.VERSION.SDK_INT >= 30) {
                            val i = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${ctx.packageName}"))
                            runCatching { allFiles.launch(i) }.recoverCatching { allFiles.launch(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) }
                                .onFailure { busy = false }
                        } else {
                            legacy.launch(android.Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        }
                    }) { Text(stringResource(R.string.noStorage_allFiles)) }
                }
                OutlinedButton(onClick = {
                    busy = true
                    grantingFor = null
                    val sm = ctx.getSystemService(StorageManager::class.java)
                    val intent = if (Build.VERSION.SDK_INT >= 29 && sm != null) sm.primaryStorageVolume.createOpenDocumentTreeIntent() else Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                    runCatching { picker.launch(intent) }.onFailure { busy = false }
                }) { Text(stringResource(R.string.noStorage_internal)) }
                cards.forEach { media ->
                    OutlinedButton(onClick = {
                        busy = true
                        grantingFor = media.id
                        val intent = if (Build.VERSION.SDK_INT >= 29) media.volume.createOpenDocumentTreeIntent() else Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                        runCatching { picker.launch(intent) }.onFailure { busy = false; grantingFor = null }
                    }) { Text(stringResource(R.string.noStorage_card, media.description)) }
                }
            }
        },
        confirmButton = {
            if (p.port != null) TextButton(onClick = ::finish) { Text(stringResource(R.string.noStorage_startAnyway)) }
            else TextButton(onClick = { NoStorageGate.clear(ctx) }) { Text(stringResource(R.string.noStorage_close)) }
        },
        dismissButton = {
            if (p.port != null) TextButton(onClick = { NoStorageGate.clear(ctx) }) { Text(stringResource(R.string.noStorage_cancel)) }
        },
    )
}
