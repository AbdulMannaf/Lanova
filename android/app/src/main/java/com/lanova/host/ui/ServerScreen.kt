package com.lanova.host.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.lanova.host.R
import com.lanova.host.server.NetworkRules
import com.lanova.host.service.PORT_RANGE
import com.lanova.host.lanova
import com.lanova.host.service.NoStorageGate
import com.lanova.host.service.ServerController
import com.lanova.host.service.ServerError
import com.lanova.host.service.ServerState
import com.lanova.host.service.ServerStatus

/** Host controls only: status, port, start/stop/restart and addresses. No file management here. */
@Composable
fun ServerScreen() {
    val ctx = LocalContext.current
    val state by ServerController.state.collectAsState()
    var portText by rememberSaveable { mutableStateOf(ctx.lanova.settings.current.server.port.toString()) }
    val port = portText.toIntOrNull()?.takeIf { it in PORT_RANGE }
    var qrUrl by remember { mutableStateOf<String?>(null) }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { ServerController.refreshAddresses() }

    val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        port?.let { p -> NoStorageGate.start(ctx, p) } // The server works without the permission; only the notification is hidden.
    }
    fun start() {
        val p = port ?: return
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else NoStorageGate.start(ctx, p)
    }

    val running = state.status == ServerStatus.RUNNING
    val busy = state.status == ServerStatus.STARTING || state.status == ServerStatus.STOPPING
    val portLocked = running || busy

    Scaffold { inner ->
        Column(
            Modifier.fillMaxSize().padding(inner).verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(stringResource(R.string.server_title), style = MaterialTheme.typography.headlineMedium)
            Text(stringResource(R.string.server_description), style = MaterialTheme.typography.bodyMedium)

            StatusCard(state)

            OutlinedTextField(
                value = portText,
                onValueChange = { v -> portText = v.filter(Char::isDigit).take(5) },
                label = { Text(stringResource(R.string.server_port_label)) },
                singleLine = true,
                enabled = !portLocked,
                isError = port == null,
                supportingText = {
                    Text(
                        when {
                            port == null -> stringResource(R.string.server_port_invalid)
                            portLocked -> stringResource(R.string.server_port_lockedHint)
                            else -> stringResource(R.string.server_port_hint)
                        },
                    )
                },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.fillMaxWidth(),
            )

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!running) {
                    Button(onClick = ::start, enabled = port != null && !busy) { Text(stringResource(R.string.server_start)) }
                } else {
                    Button(onClick = { ServerController.stop(ctx) }) { Text(stringResource(R.string.server_stop)) }
                    OutlinedButton(onClick = { ServerController.restart(ctx, state.port) }) { Text(stringResource(R.string.server_restart)) }
                }
            }

            HorizontalDivider()
            Text(stringResource(R.string.server_addresses_title), style = MaterialTheme.typography.titleMedium)
            if (!running) {
                Text(stringResource(R.string.server_addresses_stoppedHint), style = MaterialTheme.typography.bodyMedium)
            } else {
                AddressRow(ctx, "http://localhost:${state.port}", stringResource(R.string.address_kind_local), null) { qrUrl = it }
                AddressRow(ctx, "http://127.0.0.1:${state.port}", stringResource(R.string.address_kind_local), null) { qrUrl = it }
                if (state.lan.isEmpty()) {
                    Text(stringResource(R.string.server_addresses_noNetwork), color = MaterialTheme.colorScheme.error)
                }
                state.lan.forEach { a ->
                    val iface = stringResource(ifaceLabel(NetworkRules.ifaceKind(a.iface)))
                    AddressRow(ctx, "http://${a.ip}:${state.port}", stringResource(R.string.address_kind_network, iface), true) { qrUrl = it }
                }
            }

            HorizontalDivider()
            Text(stringResource(R.string.nav_hint), style = MaterialTheme.typography.bodySmall)
        }
    }

    qrUrl?.let { url -> QrDialog(url) { qrUrl = null } }
}

@Composable
private fun StatusCard(s: ServerState) {
    val (label, color) = when (s.status) {
        ServerStatus.RUNNING -> R.string.server_state_running to MaterialTheme.colorScheme.primary
        ServerStatus.STARTING -> R.string.server_state_starting to MaterialTheme.colorScheme.tertiary
        ServerStatus.STOPPING -> R.string.server_state_stopping to MaterialTheme.colorScheme.tertiary
        ServerStatus.ERROR -> R.string.server_state_error to MaterialTheme.colorScheme.error
        ServerStatus.STOPPED -> R.string.server_state_stopped to MaterialTheme.colorScheme.outline
    }
    Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Spacer(Modifier.size(10.dp).background(color, MaterialTheme.shapes.small))
                Spacer(Modifier.width(10.dp))
                Text(stringResource(label), style = MaterialTheme.typography.titleMedium)
            }
            when (s.error) {
                ServerError.PORT_IN_USE -> Text(stringResource(R.string.server_error_portInUse, s.port.toString()), color = MaterialTheme.colorScheme.error)
                ServerError.FAILED -> Text(stringResource(R.string.server_error_failed), color = MaterialTheme.colorScheme.error)
                null -> {}
            }
        }
    }
}

/** Actions wrap onto more lines on narrow screens, long labels (Hindi) and large font scales; the URL wraps too. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AddressRow(ctx: Context, url: String, label: String, network: Boolean?, onQr: (String) -> Unit) {
    val copied = stringResource(R.string.address_copied)
    val shareTitle = stringResource(R.string.address_shareTitle)
    val noBrowser = stringResource(R.string.address_noBrowser)
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.fillMaxWidth().clickable { copy(ctx, url, copied) }.padding(horizontal = 16.dp, vertical = 10.dp)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(url, style = MaterialTheme.typography.bodyLarge, fontFamily = FontFamily.Monospace, softWrap = true, modifier = Modifier.fillMaxWidth())
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                AddressAction(AddressIcons.Copy, stringResource(R.string.address_copy)) { copy(ctx, url, copied) }
                if (network == true) {
                    AddressAction(AddressIcons.Qr, stringResource(R.string.address_qr)) { onQr(url) }
                    AddressAction(Icons.Filled.Share, stringResource(R.string.address_share)) {
                        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url)
                        ctx.startActivity(Intent.createChooser(send, shareTitle))
                    }
                }
                AddressAction(AddressIcons.OpenInBrowser, stringResource(R.string.address_openBrowser)) { openInBrowser(ctx, url, noBrowser) }
            }
        }
    }
}

/** An icon button (48 dp touch target) whose label is its content description and a long-press/hover tooltip. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AddressAction(icon: ImageVector, label: String, onClick: () -> Unit) {
    TooltipBox(
        positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
        tooltip = { PlainTooltip { Text(label) } },
        state = rememberTooltipState(),
    ) {
        IconButton(onClick = onClick, modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)) {
            Icon(icon, contentDescription = label)
        }
    }
}

/** Opens [url] in the default browser; a device without one gets a short message instead of a crash. */
private fun openInBrowser(ctx: Context, url: String, noBrowser: String) {
    try {
        ctx.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
    } catch (_: android.content.ActivityNotFoundException) {
        Toast.makeText(ctx, noBrowser, Toast.LENGTH_SHORT).show()
    }
}

private fun copy(ctx: Context, url: String, toast: String) {
    ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Lanova", url))
    if (Build.VERSION.SDK_INT < 33) Toast.makeText(ctx, toast, Toast.LENGTH_SHORT).show() // 13+ shows its own confirmation.
}

private fun ifaceLabel(k: NetworkRules.IfaceKind) = when (k) {
    NetworkRules.IfaceKind.WIFI -> R.string.address_iface_wifi
    NetworkRules.IfaceKind.HOTSPOT -> R.string.address_iface_hotspot
    NetworkRules.IfaceKind.USB -> R.string.address_iface_usb
    NetworkRules.IfaceKind.ETHERNET -> R.string.address_iface_ethernet
    NetworkRules.IfaceKind.OTHER -> R.string.address_iface_other
}

@Composable
private fun QrDialog(url: String, onDismiss: () -> Unit) {
    val bitmap = remember(url) { qrBitmap(url) }
    AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_close)) } },
        title = { Text(url, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.titleSmall) },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                Image(bitmap, url, Modifier.size(240.dp).background(Color.White).padding(8.dp), filterQuality = FilterQuality.None)
                Spacer(Modifier.size(12.dp))
                Text(stringResource(R.string.address_qrHint), style = MaterialTheme.typography.bodySmall)
            }
        },
    )
}

private fun qrBitmap(text: String): ImageBitmap {
    val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 512, 512, mapOf(EncodeHintType.MARGIN to 1))
    val px = IntArray(m.width * m.height) { i -> if (m[i % m.width, i / m.width]) 0xFF000000.toInt() else -1 }
    return Bitmap.createBitmap(px, m.width, m.height, Bitmap.Config.ARGB_8888).asImageBitmap()
}
