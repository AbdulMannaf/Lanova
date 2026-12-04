package com.lanova.host.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.Query
import androidx.room.Transaction

/** Bulk access for backup/restore of app data (users, roles, settings, history). */
@Dao
interface BackupDao {
    @Query("SELECT * FROM users") suspend fun users(): List<UserEntity>
    @Query("SELECT * FROM roles") suspend fun roles(): List<RoleEntity>
    @Query("SELECT * FROM role_permissions") suspend fun rolePermissions(): List<RolePermissionEntity>
    @Query("SELECT * FROM user_roles") suspend fun userRoles(): List<UserRoleEntity>
    @Query("SELECT * FROM user_scopes") suspend fun userScopes(): List<UserScopeEntity>
    @Query("SELECT * FROM permission_labels") suspend fun labels(): List<PermissionLabelEntity>
    @Query("SELECT * FROM stars") suspend fun stars(): List<StarEntity>
    @Query("SELECT * FROM activity ORDER BY id DESC LIMIT :limit") suspend fun activity(limit: Int): List<ActivityEntity>
    @Query("SELECT * FROM settings") suspend fun settings(): List<SettingEntity>

    @Insert suspend fun insertUsers(v: List<UserEntity>)
    @Insert suspend fun insertRoles(v: List<RoleEntity>)
    @Insert suspend fun insertRolePermissions(v: List<RolePermissionEntity>)
    @Insert suspend fun insertUserRoles(v: List<UserRoleEntity>)
    @Insert suspend fun insertUserScopes(v: List<UserScopeEntity>)
    @Insert suspend fun insertLabels(v: List<PermissionLabelEntity>)
    @Insert suspend fun insertStars(v: List<StarEntity>)
    @Insert suspend fun insertActivity(v: List<ActivityEntity>)
    @Insert(onConflict = androidx.room.OnConflictStrategy.REPLACE) suspend fun insertSettings(v: List<SettingEntity>)

    @Query("DELETE FROM sessions") suspend fun clearSessions()
    @Query("DELETE FROM login_attempts") suspend fun clearAttempts()
    @Query("DELETE FROM stars") suspend fun clearStars()
    @Query("DELETE FROM user_scopes") suspend fun clearScopes()
    @Query("DELETE FROM user_roles") suspend fun clearUserRoles()
    @Query("DELETE FROM role_permissions") suspend fun clearRolePermissions()
    @Query("DELETE FROM permission_labels") suspend fun clearLabels()
    @Query("DELETE FROM users") suspend fun clearUsers()
    @Query("DELETE FROM roles") suspend fun clearRoles()
    @Query("DELETE FROM activity") suspend fun clearActivity()

    /** Replaces users, roles, scopes, names, stars, history and settings; signs everyone out. */
    @Transaction
    suspend fun restore(b: BackupData) {
        clearSessions(); clearAttempts(); clearStars(); clearScopes(); clearUserRoles(); clearRolePermissions(); clearLabels()
        clearUsers(); clearRoles(); clearActivity()
        insertRoles(b.roles); insertRolePermissions(b.rolePermissions); insertUsers(b.users); insertUserRoles(b.userRoles)
        insertUserScopes(b.userScopes); insertLabels(b.permissionLabels); insertStars(b.stars); insertActivity(b.activity)
        insertSettings(b.settings)
    }
}

/** In-memory form of a backup file (see backup/Backup.kt for the JSON). */
data class BackupData(
    val users: List<UserEntity>,
    val roles: List<RoleEntity>,
    val rolePermissions: List<RolePermissionEntity>,
    val userRoles: List<UserRoleEntity>,
    val userScopes: List<UserScopeEntity>,
    val permissionLabels: List<PermissionLabelEntity>,
    val stars: List<StarEntity>,
    val activity: List<ActivityEntity>,
    val settings: List<SettingEntity>,
)
