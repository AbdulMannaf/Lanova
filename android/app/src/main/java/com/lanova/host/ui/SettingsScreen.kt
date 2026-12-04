package com.lanova.host.ui

import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.lanova.host.BuildConfig
import com.lanova.host.R
import com.lanova.host.backup.Backup
import com.lanova.host.backup.InvalidBackupException
import com.lanova.host.config.HostConfig
import com.lanova.host.config.InvalidConfigException
import com.lanova.host.lanova
import com.lanova.host.log.AppLog
import com.lanova.host.server.NetworkRules
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Display name of a web interface theme; ids without a translation show as-is. */
@Composable
private fun webThemeName(id: String): String = when (id) {
    "indigo" -> stringResource(R.string.settings_appearance_webThemeName_indigo)
    "aurora" -> stringResource(R.string.settings_appearance_webThemeName_aurora)
    "meridian" -> stringResource(R.string.settings_appearance_webThemeName_meridian)
    "neon" -> stringResource(R.string.settings_appearance_webThemeName_neon)
    else -> id
}

@StringRes
private fun configError(key: String): Int = when (key) {
    "port" -> R.string.settings_errors_port
    "interfaces" -> R.string.settings_errors_interfaces
    "maxConcurrent" -> R.string.settings_errors_maxConcurrent
    "maxUpload" -> R.string.settings_errors_maxUpload
    "logLevel" -> R.string.settings_errors_logLevel
    "logAge" -> R.string.settings_errors_logAge
    "theme" -> R.string.settings_errors_theme
    "webTheme" -> R.string.settings_errors_webTheme
    "backupunreadable" -> R.string.settings_errors_backupunreadable
    "backupformat" -> R.string.settings_errors_backupformat
    "backupnewer" -> R.string.settings_errors_backupnewer
    "backupnoAdmin" -> R.string.settings_errors_backupnoAdmin
    "backupinconsistent" -> R.string.settings_errors_backupinconsistent
    else -> R.string.settings_errors_generic
}

/** Native host settings (brief §11). Changes save immediately and apply live where possible. */
@Composable
fun SettingsScreen() {
    val ctx = LocalContext.current
    val app = ctx.lanova
    val cfg by app.settings.state.collectAsState()
    val scope = rememberCoroutineScope()
    var message by remember { mutableStateOf<Int?>(null) }
    var errors by remember { mutableStateOf<List<String>>(emptyList()) }
    var showLogs by remember { mutableStateOf(false) }
    var restoreUri by remember { mutableStateOf<android.net.Uri?>(null) }
    var batteryOk by remember { mutableStateOf(isIgnoringBattery(ctx)) }
    val webThemes = remember { com.lanova.host.service.bundledWebThemes(ctx) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { batteryOk = isIgnoringBattery(ctx) }

    fun save(fn: (HostConfig) -> HostConfig) = scope.launch {
        try {
            val next = app.settings.update(fn)
            errors = emptyList()
            AppLog.configure(next.logging.level, next.logging.maxSizeMB, next.logging.maxBackups)
            app.applyUi(next.ui)
            app.host.log.record(com.lanova.host.files.Act.CONFIG, com.lanova.host.files.Actor(null, "host", "", ""), "Settings changed")
        } catch (e: InvalidConfigException) {
            errors = e.problems
        }
    }

    val exportLogs = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/plain")) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            AppLog.flush()
            withContext(Dispatchers.IO) {
                ctx.contentResolver.openOutputStream(uri)?.use { out -> AppLog.files().forEach { f -> f.inputStream().use { it.copyTo(out) } } }
            }
            message = R.string.settings_logs_exported
        }
    }
    val createBackup = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        uri ?: return@rememberLauncherForActivityResult
        scope.launch {
            runCatching { ctx.contentResolver.openOutputStream(uri)!!.use { Backup.export(app.db, it) } }
                .onSuccess { message = R.string.settings_backup_created; AppLog.i("Backup created") }
                .onFailure { message = R.string.settings_errors_generic; AppLog.e("Backup failed", it) }
        }
    }
    val pickBackup = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> restoreUri = uri }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.settings_title), style = MaterialTheme.typography.headlineMedium)
        message?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.primary) }
        errors.forEach { Text(stringResource(configError(it)), color = MaterialTheme.colorScheme.error) }

        // ── Server ──
        Section(stringResource(R.string.settings_server_title)) {
            Text(stringResource(R.string.settings_server_interfaces), style = MaterialTheme.typography.titleSmall)
            Text(stringResource(R.string.settings_server_interfacesHint), style = MaterialTheme.typography.bodySmall)
            val known = (NetworkRules.lanIpv4().map { it.iface } + cfg.server.bindInterfaces).distinct().sorted()
            CheckRow(stringResource(R.string.settings_server_interfacesAll), cfg.server.bindInterfaces.isEmpty()) {
                save { c -> c.copy(server = c.server.copy(bindInterfaces = emptyList())) }
            }
            known.forEach { name ->
                val selected = name in cfg.server.bindInterfaces
                CheckRow("$name · ${stringResource(ifaceLabelRes(NetworkRules.ifaceKind(name)))}", selected) {
                    save { c -> c.copy(server = c.server.copy(bindInterfaces = if (selected) c.server.bindInterfaces - name else c.server.bindInterfaces + name)) }
                }
            }
            SwitchRow(stringResource(R.string.settings_server_startOnLaunch), stringResource(R.string.settings_server_startOnLaunchHint), cfg.server.startOnLaunch) { v ->
                save { c -> c.copy(server = c.server.copy(startOnLaunch = v)) }
            }
            SwitchRow(stringResource(R.string.settings_server_startOnBoot), stringResource(R.string.settings_server_startOnBootHint), cfg.server.startOnBoot) { v ->
                save { c -> c.copy(server = c.server.copy(startOnBoot = v)) }
            }
            SwitchRow(stringResource(R.string.settings_server_openBrowser), stringResource(R.string.settings_server_openBrowserHint), cfg.server.autoOpenBrowser) { v ->
                save { c -> c.copy(server = c.server.copy(autoOpenBrowser = v)) }
            }
        }

        // ── Transfers & trash ──
        Section(stringResource(R.string.settings_transfers_title)) {
            NumberField(stringResource(R.string.settings_transfers_maxUpload), stringResource(R.string.settings_transfers_maxUploadHint), cfg.transfers.maxUploadSizeGB) { v ->
                save { c -> c.copy(transfers = c.transfers.copy(maxUploadSizeGB = v)) }
            }
            NumberField(stringResource(R.string.settings_transfers_maxConcurrent), stringResource(R.string.settings_transfers_maxConcurrentHint), cfg.tasks.maxConcurrent) { v ->
                save { c -> c.copy(tasks = c.tasks.copy(maxConcurrent = v)) }
            }
        }
        Section(stringResource(R.string.settings_trash_title)) {
            Text(stringResource(R.string.settings_trash_method), style = MaterialTheme.typography.bodyLarge)
            Text(stringResource(R.string.settings_trash_methodHint), style = MaterialTheme.typography.bodySmall)
        }

        // ── Appearance ──
        Section(stringResource(R.string.settings_appearance_title)) {
            Text(stringResource(R.string.settings_appearance_theme), style = MaterialTheme.typography.titleSmall)
            listOf("system" to R.string.settings_appearance_themeSystem, "light" to R.string.settings_appearance_themeLight, "dark" to R.string.settings_appearance_themeDark)
                .forEach { (v, label) -> RadioRow(stringResource(label), cfg.ui.theme == v) { save { c -> c.copy(ui = c.ui.copy(theme = v)) } } }
            Text(stringResource(R.string.settings_appearance_language), style = MaterialTheme.typography.titleSmall)
            RadioRow(stringResource(R.string.settings_appearance_languageSystem), cfg.ui.language == "system") { save { c -> c.copy(ui = c.ui.copy(language = "system")) } }
            BuildConfig.LANGUAGES.split('|').map { it.split(':') }.forEach { parts ->
                val code = parts[0]
                val native = parts.getOrElse(1) { code }
                val english = parts.getOrElse(2) { native }
                // "हिन्दी (Hindi)"; a language whose native name is its English name shows once ("English").
                val label = if (native == english) native else stringResource(R.string.settings_appearance_languageName, native, english)
                RadioRow(label, cfg.ui.language == code) { save { c -> c.copy(ui = c.ui.copy(language = code)) } }
            }
            // Web interface theme: which bundled web UI the server serves (resolved per request, no restart).
            Text(stringResource(R.string.settings_appearance_webTheme), style = MaterialTheme.typography.titleSmall)
            Text(stringResource(R.string.settings_appearance_webThemeHint), style = MaterialTheme.typography.bodySmall)
            val activeWebTheme = com.lanova.host.config.WebThemes.resolve(cfg.ui.webTheme, webThemes)
            webThemes.forEach { id ->
                RadioRow(webThemeName(id), activeWebTheme == id) { save { c -> c.copy(ui = c.ui.copy(webTheme = id)) } }
            }
        }

        // ── Battery ──
        Section(stringResource(R.string.settings_battery_title)) {
            Text(stringResource(if (batteryOk) R.string.settings_battery_ok else R.string.settings_battery_warn), color = if (batteryOk) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error)
            Text(stringResource(R.string.settings_battery_why), style = MaterialTheme.typography.bodySmall)
            OutlinedButton(onClick = { runCatching { ctx.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } }) {
                Text(stringResource(R.string.settings_battery_open))
            }
        }

        // ── Logs ──
        Section(stringResource(R.string.settings_logs_title)) {
            Text(stringResource(R.string.settings_logs_level), style = MaterialTheme.typography.titleSmall)
            Row { listOf("debug", "info", "warn", "error").forEach { l -> RadioRow(l, cfg.logging.level == l, Modifier.weight(1f)) { save { c -> c.copy(logging = c.logging.copy(level = l)) } } } }
            NumberField(stringResource(R.string.settings_logs_retention), null, cfg.logging.maxAgeDays) { v -> save { c -> c.copy(logging = c.logging.copy(maxAgeDays = v)) } }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { showLogs = true }) { Text(stringResource(R.string.settings_logs_view)) }
                OutlinedButton(onClick = { exportLogs.launch("lanova-logs.txt") }) { Text(stringResource(R.string.settings_logs_export)) }
            }
        }

        // ── Backup ──
        Section(stringResource(R.string.settings_backup_title)) {
            Text(stringResource(R.string.settings_backup_body), style = MaterialTheme.typography.bodySmall)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = { createBackup.launch("lanova-backup.json") }) { Text(stringResource(R.string.settings_backup_create)) }
                OutlinedButton(onClick = { pickBackup.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) }) { Text(stringResource(R.string.settings_backup_restore)) }
            }
        }

        // ── About ──
        Section(stringResource(R.string.settings_about_title)) {
            Text(stringResource(R.string.settings_about_version, BuildConfig.APP_VERSION))
            Text(stringResource(if (BuildConfig.FLAVOR == "play") R.string.settings_about_flavorPlay else R.string.settings_about_flavorFull), style = MaterialTheme.typography.bodySmall)
        }
    }

    if (showLogs) LogsDialog { showLogs = false }
    restoreUri?.let { uri ->
        AlertDialog(
            onDismissRequest = { restoreUri = null },
            title = { Text(stringResource(R.string.settings_backup_confirmTitle)) },
            text = { Text(stringResource(R.string.settings_backup_confirmBody)) },
            confirmButton = {
                TextButton(onClick = {
                    restoreUri = null
                    scope.launch {
                        try {
                            ctx.contentResolver.openInputStream(uri)!!.use { Backup.restore(app.db, it) }
                            app.settings.reload()
                            app.auth.seed()
                            AppLog.i("Backup restored")
                            message = R.string.settings_backup_restored
                            errors = emptyList()
                        } catch (e: InvalidBackupException) {
                            errors = listOf("backup" + e.reason)
                        } catch (e: Exception) {
                            AppLog.e("Restore failed", e)
                            errors = listOf("generic")
                        }
                    }
                }) { Text(stringResource(R.string.settings_backup_confirm), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { restoreUri = null }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

private fun isIgnoringBattery(ctx: Context) = ctx.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(ctx.packageName) == true

@StringRes
private fun ifaceLabelRes(k: NetworkRules.IfaceKind) = when (k) {
    NetworkRules.IfaceKind.WIFI -> R.string.address_iface_wifi
    NetworkRules.IfaceKind.HOTSPOT -> R.string.address_iface_hotspot
    NetworkRules.IfaceKind.USB -> R.string.address_iface_usb
    NetworkRules.IfaceKind.ETHERNET -> R.string.address_iface_ethernet
    NetworkRules.IfaceKind.OTHER -> R.string.address_iface_other
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            HorizontalDivider()
            content()
        }
    }
}

@Composable
private fun CheckRow(label: String, checked: Boolean, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick), verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked, null)
        Text(label, Modifier.padding(start = 8.dp))
    }
}

@Composable
private fun RadioRow(label: String, selected: Boolean, modifier: Modifier = Modifier.fillMaxWidth(), onClick: () -> Unit) {
    Row(modifier.clickable(onClick = onClick), verticalAlignment = Alignment.CenterVertically) {
        RadioButton(selected, null)
        Text(label, Modifier.padding(start = 4.dp))
    }
}

@Composable
private fun NumberField(label: String, hint: String?, value: Int, onSave: (Int) -> Unit) {
    var text by remember(value) { mutableStateOf(value.toString()) }
    OutlinedTextField(
        text, { text = it.filter(Char::isDigit).take(5) }, label = { Text(label) }, singleLine = true,
        supportingText = hint?.let { { Text(it) } }, modifier = Modifier.fillMaxWidth(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        trailingIcon = {
            if (text != value.toString()) TextButton(onClick = { text.toIntOrNull()?.let(onSave) }) { Text(stringResource(R.string.common_save)) }
        },
    )
}

/** Log viewer: the tail of the app log plus recent activity history. */
@Composable
private fun LogsDialog(onClose: () -> Unit) {
    val ctx = LocalContext.current
    var lines by remember { mutableStateOf<List<String>>(emptyList()) }
    var history by remember { mutableStateOf<List<String>>(emptyList()) }
    androidx.compose.runtime.LaunchedEffect(Unit) {
        AppLog.flush()
        lines = withContext(Dispatchers.IO) { AppLog.tail(300) }
        history = ctx.lanova.db.history().allEvents(100).map { e ->
            "${com.lanova.host.files.FilesService.iso(e.at)}  ${e.type}  ${e.actor}  ${e.message.ifEmpty { e.itemPath.substringAfter(':') }}"
        }
    }
    AlertDialog(
        onDismissRequest = onClose,
        confirmButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.common_close)) } },
        title = { Text(stringResource(R.string.settings_logs_viewTitle)) },
        text = {
            Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState())) {
                if (lines.isEmpty()) Text(stringResource(R.string.settings_logs_empty))
                lines.forEach { Text(it, fontFamily = FontFamily.Monospace, fontSize = 11.sp) }
                Text(stringResource(R.string.settings_logs_historyTitle), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 12.dp))
                history.forEach { Text(it, fontFamily = FontFamily.Monospace, fontSize = 11.sp) }
            }
        },
    )
}
