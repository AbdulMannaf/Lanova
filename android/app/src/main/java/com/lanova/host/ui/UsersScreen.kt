package com.lanova.host.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.lanova.host.R
import com.lanova.host.auth.Scope
import com.lanova.host.auth.UserInput
import com.lanova.host.lanova
import com.lanova.host.storage.Location
import kotlinx.coroutines.launch

/** Native user administration (ADR-10: never in the web UI). */
@Composable
fun UsersScreen(data: AdminData, editRequest: Long?, onEditRequestHandled: () -> Unit) {
    var editing by remember { mutableStateOf<Long?>(null) } // 0 = new user
    var deleting by remember { mutableStateOf<UserRow?>(null) }
    if (editRequest != null) { editing = editRequest; onEditRequestHandled() }

    Scaffold(
        floatingActionButton = {
            ExtendedFloatingActionButton(onClick = { editing = 0 }, icon = { Icon(Icons.Filled.Add, null) }, text = { Text(stringResource(R.string.users_add)) })
        },
    ) { inner ->
        LazyColumn(
            Modifier.fillMaxSize().padding(inner).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                Text(stringResource(R.string.users_title), style = MaterialTheme.typography.headlineMedium, modifier = Modifier.padding(top = 16.dp))
                Text(stringResource(R.string.users_description), style = MaterialTheme.typography.bodyMedium)
            }
            if (data.users.isEmpty()) item { Text(stringResource(R.string.users_empty)) }
            items(data.users, key = { it.user.id }) { row -> UserCard(row, onEdit = { editing = row.user.id }, onDelete = { deleting = row }) }
            item { Modifier.padding(bottom = 88.dp).let { androidx.compose.foundation.layout.Spacer(it) } }
        }
    }

    editing?.let { id -> UserForm(data, data.users.firstOrNull { it.user.id == id }) { editing = null } }
    deleting?.let { row -> DeleteUserDialog(row) { deleting = null } }
}

@Composable
private fun UserCard(row: UserRow, onEdit: () -> Unit, onDelete: () -> Unit) {
    val u = row.user
    Card(Modifier.fillMaxWidth().clickable(onClick = onEdit)) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(u.displayName.ifBlank { u.username }, style = MaterialTheme.typography.titleMedium)
            Text(u.username, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            val roles = when {
                u.isRoot -> stringResource(R.string.users_builtinAdmin)
                u.allPermissions -> stringResource(R.string.users_allPermissions)
                row.roles.isEmpty() -> stringResource(R.string.users_noRoles)
                else -> row.roles.joinToString(", ") { it.name }
            }
            Text(roles, style = MaterialTheme.typography.bodySmall)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                AssistChip(onClick = onEdit, label = { Text(stringResource(if (u.enabled) R.string.users_enabled else R.string.users_disabled)) })
                TextButton(onClick = onEdit) { Text(stringResource(R.string.common_edit)) }
                if (!u.isRoot) TextButton(onClick = onDelete) { Text(stringResource(R.string.common_delete)) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun UserForm(data: AdminData, existing: UserRow?, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val u = existing?.user
    val isRoot = u?.isRoot == true
    var username by remember { mutableStateOf(u?.username ?: "") }
    var displayName by remember { mutableStateOf(u?.displayName ?: "") }
    var password by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf("") }
    var enabled by remember { mutableStateOf(u?.enabled ?: true) }
    var allPerms by remember { mutableStateOf(u?.allPermissions ?: false) }
    var roleIds by remember { mutableStateOf(existing?.roles?.map { it.id }?.toSet() ?: emptySet()) }
    var allVolumes by remember { mutableStateOf(existing?.scopes?.any { it.kind == "all" } ?: true) }
    /** Scope paths: "volumeId" (whole volume) or "volumeId:folder". */
    var paths by remember { mutableStateOf(existing?.scopes?.filter { it.kind == "path" }?.map { it.path }.orEmpty()) }
    var error by remember { mutableStateOf<Int?>(null) }
    var saving by remember { mutableStateOf(false) }

    fun save() {
        error = when {
            username.isBlank() -> R.string.users_form_usernameRequired
            u == null && password.isEmpty() -> R.string.users_form_passwordRequired
            password != confirm -> R.string.users_form_passwordMismatch
            else -> null
        }
        if (error != null) return
        saving = true
        scope.launch {
            try {
                val scopes = if (allVolumes) listOf(Scope("all")) else paths.map { Scope("path", it) }
                ctx.lanova.auth.saveUser(u?.id ?: 0, UserInput(username, displayName, password, enabled, allPerms, roleIds.toList(), scopes))
                onClose()
            } catch (e: Exception) {
                error = authErrorRes(e)
            } finally {
                saving = false
            }
        }
    }

    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(if (u == null) stringResource(R.string.users_form_createTitle) else stringResource(R.string.users_form_editTitle, u.displayName.ifBlank { u.username })) },
                    navigationIcon = { TextButton(onClick = onClose) { Text(stringResource(R.string.common_cancel)) } },
                    actions = { Button(onClick = ::save, enabled = !saving) { Text(stringResource(if (u == null) R.string.users_form_create else R.string.common_save)) } },
                )
            },
        ) { inner ->
            Column(
                Modifier.fillMaxSize().padding(inner).verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (isRoot) Text(stringResource(R.string.users_form_rootNote), style = MaterialTheme.typography.bodyMedium)
                error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                OutlinedTextField(username, { username = it.trim() }, label = { Text(stringResource(R.string.users_form_username)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(
                    displayName, { displayName = it.take(80) }, label = { Text(stringResource(R.string.users_form_displayName)) },
                    supportingText = { Text(stringResource(R.string.users_form_displayNameHint)) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    password, { password = it }, label = { Text(stringResource(R.string.users_form_password)) },
                    supportingText = { if (u != null) Text(stringResource(R.string.users_form_passwordKeep)) },
                    visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    singleLine = true, modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    confirm, { confirm = it }, label = { Text(stringResource(R.string.users_form_confirm)) },
                    visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    singleLine = true, modifier = Modifier.fillMaxWidth(),
                )
                if (!isRoot) {
                    SwitchRow(stringResource(R.string.users_form_enabled), stringResource(R.string.users_form_enabledHint), enabled) { enabled = it }
                }

                HorizontalDivider()
                Text(stringResource(R.string.users_form_permissions), style = MaterialTheme.typography.titleMedium)
                if (!isRoot) {
                    SwitchRow(stringResource(R.string.users_form_allPermissions), stringResource(R.string.users_form_allPermissionsHint), allPerms) { allPerms = it }
                }
                Text(stringResource(R.string.users_form_roles), style = MaterialTheme.typography.titleSmall)
                if (allPerms) Text(stringResource(R.string.users_form_rolesRedundant), style = MaterialTheme.typography.bodySmall)
                data.roles.forEach { r ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable {
                        roleIds = if (r.role.id in roleIds) roleIds - r.role.id else roleIds + r.role.id
                    }) {
                        Checkbox(r.role.id in roleIds, null)
                        Column(Modifier.padding(start = 8.dp)) {
                            Text(r.role.name)
                            if (r.role.description.isNotBlank()) Text(r.role.description, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }

                HorizontalDivider()
                Text(stringResource(R.string.users_locations_title), style = MaterialTheme.typography.titleMedium)
                if (isRoot) {
                    Text(stringResource(R.string.scopes_rootFixed), style = MaterialTheme.typography.bodyMedium)
                } else {
                    SwitchRow(stringResource(R.string.scopes_all), stringResource(R.string.scopes_allHint), allVolumes) { allVolumes = it }
                    if (!allVolumes) {
                        ScopePicker(paths, onChange = { paths = it })
                        if (paths.isEmpty()) Text(stringResource(R.string.scopes_none), color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
    }
}

@Composable
fun SwitchRow(title: String, hint: String?, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { onChange(!checked) }, verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title)
            hint?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        Switch(checked, onChange)
    }
}

@Composable
private fun DeleteUserDialog(row: UserRow, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.users_deleteConfirm_title)) },
        text = { Text(stringResource(R.string.users_deleteConfirm_body, row.user.displayName.ifBlank { row.user.username })) },
        confirmButton = {
            TextButton(onClick = { scope.launch { runCatching { ctx.lanova.auth.deleteUser(row.user.id) }; onClose() } }) {
                Text(stringResource(R.string.common_delete), color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.common_cancel)) } },
    )
}

/** Volume checkboxes plus folders picked with the system picker and mapped onto a known volume. */
@Composable
private fun ScopePicker(paths: List<String>, onChange: (List<String>) -> Unit) {
    val ctx = LocalContext.current
    val registry = ctx.lanova.volumes
    val snap by registry.state.collectAsState()
    var outside by remember { mutableStateOf(false) }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        val loc = registry.locationFor(uri)
        outside = loc == null
        if (loc != null && loc.scopeKey !in paths) onChange(paths + loc.scopeKey)
    }
    val names = snap.volumes.associate { it.id to it.name }

    Text(stringResource(R.string.scopes_volumes), style = MaterialTheme.typography.titleSmall)
    if (snap.volumes.isEmpty()) Text(stringResource(R.string.scopes_noVolumes), style = MaterialTheme.typography.bodySmall)
    snap.volumes.forEach { v ->
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable {
            onChange(if (v.id in paths) paths - v.id else paths + v.id)
        }) {
            Checkbox(v.id in paths, null)
            Column(Modifier.padding(start = 8.dp)) {
                Text(v.name)
                Text(if (v.available) v.mountPath else stringResource(R.string.scopes_unavailable), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    Text(stringResource(R.string.scopes_folders), style = MaterialTheme.typography.titleSmall)
    paths.mapNotNull { p -> Location.parseScope(p)?.takeIf { it.rel.isNotEmpty() }?.let { p to it } }.forEach { (p, loc) ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${names[loc.volumeId] ?: stringResource(R.string.scopes_unavailable)} › ${loc.rel}", modifier = Modifier.weight(1f))
            TextButton(onClick = { onChange(paths - p) }) { Text(stringResource(R.string.common_delete)) }
        }
    }
    if (outside) Text(stringResource(R.string.scopes_folderOutside), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
    OutlinedButton(onClick = { pick.launch(null) }, enabled = snap.volumes.isNotEmpty()) { Text(stringResource(R.string.scopes_addFolder)) }
}
