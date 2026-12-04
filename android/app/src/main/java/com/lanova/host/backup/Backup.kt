package com.lanova.host.backup

import androidx.room.withTransaction
import com.lanova.host.BuildConfig
import com.lanova.host.data.ActivityEntity
import com.lanova.host.data.BackupData
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.data.PermissionLabelEntity
import com.lanova.host.data.RoleEntity
import com.lanova.host.data.RolePermissionEntity
import com.lanova.host.data.SettingEntity
import com.lanova.host.data.StarEntity
import com.lanova.host.data.UserEntity
import com.lanova.host.data.UserRoleEntity
import com.lanova.host.data.UserScopeEntity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.InputStream
import java.io.OutputStream

/**
 * App-data backup (brief §11): users (with password hashes), roles, permissions, scopes, permission
 * names, stars, activity history and settings. Storage grants are device-specific and never included.
 * Sessions are not included; a restore signs everyone out.
 */
@Serializable
data class BackupFile(
    val format: String = FORMAT,
    val formatVersion: Int = 1,
    val appVersion: String,
    val schemaVersion: Int,
    val createdAt: Long,
    val users: List<UserEntity>,
    val roles: List<RoleEntity>,
    val rolePermissions: List<RolePermissionEntity>,
    val userRoles: List<UserRoleEntity>,
    val userScopes: List<UserScopeEntity>,
    val permissionLabels: List<PermissionLabelEntity>,
    val stars: List<StarEntity>,
    val activity: List<ActivityEntity>,
    val settings: List<SettingEntity>,
) {
    companion object { const val FORMAT = "lanova-android-backup" }
}

class InvalidBackupException(val reason: String) : IllegalArgumentException(reason)

object Backup {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true; prettyPrint = false }
    private const val ACTIVITY_LIMIT = 20_000

    suspend fun export(db: LanovaDatabase, out: OutputStream, clock: () -> Long = System::currentTimeMillis) = withContext(Dispatchers.IO) {
        val b = db.backup()
        val file = db.withTransaction {
            BackupFile(
                appVersion = BuildConfig.APP_VERSION, schemaVersion = db.openHelper.readableDatabase.version, createdAt = clock(),
                users = b.users(), roles = b.roles(), rolePermissions = b.rolePermissions(), userRoles = b.userRoles(),
                userScopes = b.userScopes(), permissionLabels = b.labels(), stars = b.stars(), activity = b.activity(ACTIVITY_LIMIT),
                settings = b.settings(),
            )
        }
        out.write(json.encodeToString(BackupFile.serializer(), file).toByteArray(Charsets.UTF_8))
        out.flush()
    }

    /** Validates first; nothing changes unless the whole backup is usable. */
    suspend fun restore(db: LanovaDatabase, input: InputStream): BackupFile = withContext(Dispatchers.IO) {
        val file = try {
            json.decodeFromString(BackupFile.serializer(), input.readBytes().toString(Charsets.UTF_8))
        } catch (_: Exception) {
            throw InvalidBackupException("unreadable")
        }
        if (file.format != BackupFile.FORMAT) throw InvalidBackupException("format")
        if (file.formatVersion > 1 || file.schemaVersion > db.openHelper.readableDatabase.version) throw InvalidBackupException("newer")
        if (file.users.none { it.isRoot }) throw InvalidBackupException("noAdmin")
        val userIds = file.users.map { it.id }.toSet()
        val roleIds = file.roles.map { it.id }.toSet()
        if (file.userRoles.any { it.userId !in userIds || it.roleId !in roleIds } || file.userScopes.any { it.userId !in userIds } ||
            file.rolePermissions.any { it.roleId !in roleIds } || file.stars.any { it.userId !in userIds }
        ) {
            throw InvalidBackupException("inconsistent")
        }
        db.backup().restore(
            BackupData(file.users, file.roles, file.rolePermissions, file.userRoles, file.userScopes, file.permissionLabels, file.stars, file.activity, file.settings),
        )
        file
    }
}
