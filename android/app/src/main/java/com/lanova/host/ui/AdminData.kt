package com.lanova.host.ui

import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.res.stringResource
import com.lanova.host.R
import com.lanova.host.auth.AuthException
import com.lanova.host.auth.Perm
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.data.RoleEntity
import com.lanova.host.data.UserEntity
import com.lanova.host.data.UserScopeEntity
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine

data class UserRow(val user: UserEntity, val roles: List<RoleEntity>, val scopes: List<UserScopeEntity>)
data class RoleRow(val role: RoleEntity, val permissions: Set<String>, val userCount: Int)
data class AdminData(val users: List<UserRow>, val roles: List<RoleRow>, val labels: Map<String, String>)

/** Live view of users, roles and permission names straight from Room (native admin only). */
fun adminData(db: LanovaDatabase): Flow<AdminData> {
    val d = db.auth()
    val base = combine(d.observeUsers(), d.observeRoles(), d.observeUserRoles(), d.observeUserScopes()) { u, r, ur, us -> listOf(u, r, ur, us) }
    return combine(base, d.observeRolePermissions(), d.observeLabels()) { b, rp, labels ->
        @Suppress("UNCHECKED_CAST") val users = b[0] as List<UserEntity>
        @Suppress("UNCHECKED_CAST") val roles = b[1] as List<RoleEntity>
        @Suppress("UNCHECKED_CAST") val userRoles = b[2] as List<com.lanova.host.data.UserRoleEntity>
        @Suppress("UNCHECKED_CAST") val scopes = b[3] as List<UserScopeEntity>
        val roleById = roles.associateBy { it.id }
        AdminData(
            users = users.map { u ->
                UserRow(u, userRoles.filter { it.userId == u.id }.mapNotNull { roleById[it.roleId] }, scopes.filter { it.userId == u.id })
            },
            roles = roles.map { r ->
                RoleRow(r, rp.filter { it.roleId == r.id }.map { it.permission }.toSet(), userRoles.count { it.roleId == r.id })
            },
            labels = labels.associate { it.permission to it.name },
        )
    }
}

@Composable
fun rememberAdminData(db: LanovaDatabase): AdminData? {
    val flow = remember(db) { adminData(db) }
    val v by flow.collectAsState(initial = null)
    return v
}

@StringRes
fun permissionNameRes(p: String): Int = when (p) {
    Perm.BROWSE -> R.string.permissions_files_browse_name
    Perm.READ -> R.string.permissions_files_read_name
    Perm.DOWNLOAD -> R.string.permissions_files_download_name
    Perm.UPLOAD -> R.string.permissions_files_upload_name
    Perm.CREATE -> R.string.permissions_files_create_name
    Perm.RENAME -> R.string.permissions_files_rename_name
    Perm.COPY -> R.string.permissions_files_copy_name
    Perm.MOVE -> R.string.permissions_files_move_name
    Perm.TRASH -> R.string.permissions_files_trash_name
    Perm.DELETE_PERMANENT -> R.string.permissions_files_deletePermanent_name
    Perm.RESTORE -> R.string.permissions_files_restore_name
    Perm.ARCHIVE -> R.string.permissions_files_archive_name
    Perm.EXTRACT -> R.string.permissions_files_extract_name
    Perm.STAR -> R.string.permissions_files_star_name
    Perm.DEVICES_MANAGE -> R.string.permissions_devices_manage_name
    Perm.ACTIVITY_VIEW_ALL -> R.string.permissions_activity_viewAll_name
    else -> R.string.errors_generic
}

@StringRes
fun permissionDescriptionRes(p: String): Int = when (p) {
    Perm.BROWSE -> R.string.permissions_files_browse_description
    Perm.READ -> R.string.permissions_files_read_description
    Perm.DOWNLOAD -> R.string.permissions_files_download_description
    Perm.UPLOAD -> R.string.permissions_files_upload_description
    Perm.CREATE -> R.string.permissions_files_create_description
    Perm.RENAME -> R.string.permissions_files_rename_description
    Perm.COPY -> R.string.permissions_files_copy_description
    Perm.MOVE -> R.string.permissions_files_move_description
    Perm.TRASH -> R.string.permissions_files_trash_description
    Perm.DELETE_PERMANENT -> R.string.permissions_files_deletePermanent_description
    Perm.RESTORE -> R.string.permissions_files_restore_description
    Perm.ARCHIVE -> R.string.permissions_files_archive_description
    Perm.EXTRACT -> R.string.permissions_files_extract_description
    Perm.STAR -> R.string.permissions_files_star_description
    Perm.DEVICES_MANAGE -> R.string.permissions_devices_manage_description
    Perm.ACTIVITY_VIEW_ALL -> R.string.permissions_activity_viewAll_description
    else -> R.string.errors_generic
}

/** Administrator-defined name, or the translated default. Never the id. */
@Composable
fun permissionName(p: String, labels: Map<String, String>): String = labels[p] ?: stringResource(permissionNameRes(p))

@StringRes
fun authErrorRes(e: Throwable): Int = when (e) {
    is AuthException.Exists -> R.string.errors_exists
    is AuthException.Invalid -> when (e.field) {
        "username" -> R.string.errors_username
        "displayName" -> R.string.errors_displayName
        "name" -> R.string.errors_roleName
        "password" -> R.string.users_form_passwordRequired
        else -> R.string.errors_generic
    }
    else -> R.string.errors_generic
}
