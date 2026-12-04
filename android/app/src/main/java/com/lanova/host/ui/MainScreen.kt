package com.lanova.host.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.lanova.host.R
import com.lanova.host.auth.AuthService
import com.lanova.host.lanova

private enum class Tab { SERVER, STORAGE, USERS, ROLES, SETTINGS }

/** Host controls only. File management lives in the web interface (CONTRIBUTING.md, Conventions). */
@Composable
fun MainScreen() {
    val ctx = LocalContext.current
    val app = ctx.lanova
    var tab by rememberSaveable { mutableStateOf(Tab.SERVER) }
    var editUser by remember { mutableStateOf<Long?>(null) }
    val data = rememberAdminData(app.db)

    // Re-checked whenever users change (e.g. after the password is set).
    var defaultPassword by remember { mutableStateOf(false) }
    LaunchedEffect(data?.users) { app.auth.seed(); defaultPassword = app.auth.usesDefaultPassword() }
    val rootId = data?.users?.firstOrNull { it.user.isRoot }?.user?.id

    Scaffold(
        bottomBar = {
            NavigationBar {
                NavigationBarItem(tab == Tab.SERVER, { tab = Tab.SERVER }, { Icon(Icons.Filled.Home, null) }, label = { Text(stringResource(R.string.tabs_server)) })
                NavigationBarItem(tab == Tab.STORAGE, { tab = Tab.STORAGE }, { Icon(Icons.Filled.Settings, null) }, label = { Text(stringResource(R.string.tabs_storage)) })
                NavigationBarItem(tab == Tab.USERS, { tab = Tab.USERS }, { Icon(Icons.Filled.Person, null) }, label = { Text(stringResource(R.string.tabs_users)) })
                NavigationBarItem(tab == Tab.ROLES, { tab = Tab.ROLES }, { Icon(Icons.Filled.Lock, null) }, label = { Text(stringResource(R.string.tabs_roles)) })
                NavigationBarItem(tab == Tab.SETTINGS, { tab = Tab.SETTINGS }, { Icon(Icons.Filled.Build, null) }, label = { Text(stringResource(R.string.tabs_settings)) })
            }
        },
    ) { inner ->
        Column(Modifier.padding(inner)) {
            if (defaultPassword && rootId != null) {
                DefaultPasswordBanner { tab = Tab.USERS; editUser = rootId }
            }
            when (tab) {
                Tab.SERVER -> ServerScreen()
                Tab.STORAGE -> StorageScreen()
                Tab.USERS -> data?.let { UsersScreen(it, editUser) { editUser = null } }
                Tab.ROLES -> data?.let { RolesScreen(it) }
                Tab.SETTINGS -> SettingsScreen()
            }
        }
    }
}

@Composable
private fun DefaultPasswordBanner(onAction: () -> Unit) {
    Card(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer, contentColor = MaterialTheme.colorScheme.onErrorContainer),
    ) {
        Column(Modifier.padding(16.dp)) {
            Icon(Icons.Filled.Warning, null)
            Text(stringResource(R.string.defaultPassword_title), style = MaterialTheme.typography.titleSmall)
            Text(stringResource(R.string.defaultPassword_body), style = MaterialTheme.typography.bodySmall)
            // Shown only in this native app on the host itself; no HTTP route ever returns the password.
            Text(
                stringResource(R.string.defaultPassword_username, AuthService.DEFAULT_ROOT),
                Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace,
            )
            Text(stringResource(R.string.defaultPassword_password, AuthService.DEFAULT_ROOT), style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace)
            Text(stringResource(R.string.defaultPassword_hint), Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall)
            TextButton(onClick = onAction) { Text(stringResource(R.string.defaultPassword_action)) }
        }
    }
}
