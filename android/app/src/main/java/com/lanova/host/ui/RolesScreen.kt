package com.lanova.host.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material3.AlertDialog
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
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.lanova.host.R
import com.lanova.host.auth.Perm
import com.lanova.host.auth.RoleInput
import com.lanova.host.lanova
import kotlinx.coroutines.launch

@Composable
fun RolesScreen(data: AdminData) {
    var editing by remember { mutableStateOf<Long?>(null) } // 0 = new role
    var deleting by remember { mutableStateOf<RoleRow?>(null) }
    var namesOpen by remember { mutableStateOf(false) }

    Scaffold(
        floatingActionButton = {
            ExtendedFloatingActionButton(onClick = { editing = 0 }, icon = { Icon(Icons.Filled.Add, null) }, text = { Text(stringResource(R.string.roles_add)) })
        },
    ) { inner ->
        LazyColumn(Modifier.fillMaxSize().padding(inner).padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item {
                Text(stringResource(R.string.roles_title), style = MaterialTheme.typography.headlineMedium, modifier = Modifier.padding(top = 16.dp))
                Text(stringResource(R.string.roles_description), style = MaterialTheme.typography.bodyMedium)
            }
            if (data.roles.isEmpty()) item { Text(stringResource(R.string.roles_empty)) }
            items(data.roles, key = { it.role.id }) { r ->
                Card(Modifier.fillMaxWidth().clickable { editing = r.role.id }) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(r.role.name, style = MaterialTheme.typography.titleMedium)
                        if (r.role.description.isNotBlank()) Text(r.role.description, style = MaterialTheme.typography.bodySmall)
                        val count = if (r.role.slug == "administrator" || r.permissions.size == Perm.ALL.size) stringResource(R.string.roles_allPermissions)
                        else pluralStringResource(R.plurals.roles_permissionCount, r.permissions.size, r.permissions.size)
                        val users = pluralStringResource(R.plurals.roles_userCount, r.userCount, r.userCount)
                        val builtin = if (r.role.builtin) " · " + stringResource(R.string.roles_builtin) else ""
                        Text("$count · $users$builtin", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Row {
                            TextButton(onClick = { editing = r.role.id }) { Text(stringResource(R.string.common_edit)) }
                            if (!r.role.builtin) TextButton(onClick = { deleting = r }) { Text(stringResource(R.string.common_delete)) }
                        }
                    }
                }
            }
            item {
                OutlinedButton(onClick = { namesOpen = true }, modifier = Modifier.padding(top = 8.dp)) { Text(stringResource(R.string.permissionNames_title)) }
                Spacer(Modifier.height(88.dp))
            }
        }
    }

    editing?.let { id -> RoleForm(data, data.roles.firstOrNull { it.role.id == id }) { editing = null } }
    deleting?.let { r -> DeleteRoleDialog(r) { deleting = null } }
    if (namesOpen) PermissionNamesDialog(data) { namesOpen = false }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RoleForm(data: AdminData, existing: RoleRow?, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val adminLocked = existing?.role?.slug == "administrator"
    var name by remember { mutableStateOf(existing?.role?.name ?: "") }
    var description by remember { mutableStateOf(existing?.role?.description ?: "") }
    var perms by remember { mutableStateOf(if (adminLocked) Perm.ALL.toSet() else existing?.permissions ?: emptySet()) }
    var error by remember { mutableStateOf<Int?>(null) }

    fun save() {
        if (name.isBlank()) { error = R.string.roles_form_nameRequired; return }
        scope.launch {
            try {
                ctx.lanova.auth.saveRole(existing?.role?.id ?: 0, RoleInput(name, description, Perm.ALL.filter { it in perms }))
                onClose()
            } catch (e: Exception) {
                error = authErrorRes(e)
            }
        }
    }

    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(if (existing == null) stringResource(R.string.roles_form_createTitle) else stringResource(R.string.roles_form_editTitle, existing.role.name)) },
                    navigationIcon = { TextButton(onClick = onClose) { Text(stringResource(R.string.common_cancel)) } },
                    actions = { Button(onClick = ::save) { Text(stringResource(if (existing == null) R.string.roles_form_create else R.string.common_save)) } },
                )
            },
        ) { inner ->
            Column(Modifier.fillMaxSize().padding(inner).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                OutlinedTextField(name, { name = it.take(60) }, label = { Text(stringResource(R.string.roles_form_name)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(description, { description = it.take(200) }, label = { Text(stringResource(R.string.roles_form_description)) }, modifier = Modifier.fillMaxWidth())
                HorizontalDivider()
                Text(stringResource(R.string.roles_form_permissions), style = MaterialTheme.typography.titleMedium)
                if (adminLocked) {
                    Text(stringResource(R.string.roles_form_adminLocked), style = MaterialTheme.typography.bodyMedium)
                } else {
                    Row {
                        TextButton(onClick = { perms = Perm.ALL.toSet() }) { Text(stringResource(R.string.roles_form_selectAll)) }
                        TextButton(onClick = { perms = emptySet() }) { Text(stringResource(R.string.roles_form_selectNone)) }
                    }
                }
                listOf(R.string.roles_groups_files to Perm.FILES, R.string.roles_groups_admin to Perm.ADMIN).forEach { (group, list) ->
                    Text(stringResource(group), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
                    list.forEach { p ->
                        Row(
                            Modifier.fillMaxWidth().clickable(enabled = !adminLocked) { perms = if (p in perms) perms - p else perms + p },
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(p in perms, null, enabled = !adminLocked)
                            Column(Modifier.padding(start = 8.dp)) {
                                Text(permissionName(p, data.labels))
                                Text(stringResource(permissionDescriptionRes(p)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DeleteRoleDialog(r: RoleRow, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.roles_deleteConfirm_title)) },
        text = {
            Text(
                if (r.userCount == 0) stringResource(R.string.roles_deleteConfirm_body, r.role.name)
                else pluralStringResource(R.plurals.roles_deleteConfirm_bodyUsers, r.userCount, r.role.name, r.userCount),
            )
        },
        confirmButton = {
            TextButton(onClick = { scope.launch { runCatching { ctx.lanova.auth.deleteRole(r.role.id) }; onClose() } }) {
                Text(stringResource(R.string.common_delete), color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.common_cancel)) } },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PermissionNamesDialog(data: AdminData, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val edits = remember { mutableStateOf(Perm.ALL.associateWith { data.labels[it] ?: "" }) }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(stringResource(R.string.permissionNames_title)) },
                    navigationIcon = { TextButton(onClick = onClose) { Text(stringResource(R.string.common_cancel)) } },
                    actions = {
                        Button(onClick = {
                            scope.launch {
                                edits.value.forEach { (p, n) -> if ((data.labels[p] ?: "") != n.trim()) ctx.lanova.auth.setPermissionLabel(p, n) }
                                onClose()
                            }
                        }) { Text(stringResource(R.string.common_save)) }
                    },
                )
            },
        ) { inner ->
            Column(Modifier.fillMaxSize().padding(inner).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.permissionNames_description), style = MaterialTheme.typography.bodyMedium)
                Perm.ALL.forEach { p ->
                    val default = stringResource(permissionNameRes(p))
                    OutlinedTextField(
                        value = edits.value[p] ?: "",
                        onValueChange = { v -> edits.value = edits.value + (p to v.take(60)) },
                        label = { Text(default) },
                        placeholder = { Text(default) },
                        supportingText = { Text(stringResource(R.string.permissionNames_reset, default)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}
