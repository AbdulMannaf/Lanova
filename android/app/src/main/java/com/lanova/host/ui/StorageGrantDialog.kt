package com.lanova.host.ui

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import com.lanova.host.R
import com.lanova.host.lanova
import com.lanova.host.service.StoragePrompt
import kotlinx.coroutines.launch

/**
 * Shown while the app is open and a newly mounted SD card / USB drive has no access yet
 * ([StoragePrompt.pending]). "Allow access" opens the system picker for that volume; the grant is
 * persisted like in the Storage screen, and the registry then reports `storage` `granted`.
 */
@Composable
fun StorageGrantDialog() {
    val ctx = LocalContext.current
    val registry = ctx.lanova.volumes
    val pendingId by StoragePrompt.pending.collectAsState()
    val snap by registry.state.collectAsState()
    val scope = rememberCoroutineScope()
    var grantingFor by remember { mutableStateOf<String?>(null) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val id = grantingFor
        val uri: Uri? = res.data?.data
        grantingFor = null
        if (id != null && uri != null) scope.launch {
            // The whole drive (document id "<uuid>:") becomes the volume; a folder on it becomes a picked folder.
            if (DocumentsContract.getTreeDocumentId(uri).endsWith(":")) registry.grantRemovable(id, uri) else registry.addPickedTree(uri)
            StoragePrompt.clear(ctx, id)
        }
    }

    val id = pendingId ?: return
    val media = snap.removable.firstOrNull { it.id == id }
    // Gone, unmounted or already accessible: nothing to ask.
    if (media == null || !media.mounted || media.access != null) {
        val stale = media != null || snap.removable.isNotEmpty() // an empty list may just be the first scan
        androidx.compose.runtime.LaunchedEffect(id, stale) { if (stale) StoragePrompt.clear(ctx, id) }
        return
    }
    if (grantingFor != null) return
    AlertDialog(
        onDismissRequest = { StoragePrompt.clear(ctx, id) },
        title = { Text(stringResource(R.string.storagePrompt_title, media.description)) },
        text = { Text(stringResource(R.string.storagePrompt_body, media.description)) },
        confirmButton = {
            TextButton(onClick = {
                grantingFor = id
                val intent = if (Build.VERSION.SDK_INT >= 29) media.volume.createOpenDocumentTreeIntent() else Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                runCatching { picker.launch(intent) }.onFailure { grantingFor = null; StoragePrompt.clear(ctx, id) }
            }) { Text(stringResource(R.string.storagePrompt_allow)) }
        },
        dismissButton = { TextButton(onClick = { StoragePrompt.clear(ctx, id) }) { Text(stringResource(R.string.storagePrompt_later)) } },
    )
}
