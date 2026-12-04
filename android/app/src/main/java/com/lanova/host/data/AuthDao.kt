package com.lanova.host.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

@Dao
interface AuthDao {
    // ── users ──
    @Query("SELECT * FROM users ORDER BY isRoot DESC, username COLLATE NOCASE")
    fun observeUsers(): Flow<List<UserEntity>>

    @Query("SELECT * FROM users ORDER BY isRoot DESC, username COLLATE NOCASE")
    suspend fun users(): List<UserEntity>

    @Query("SELECT * FROM users WHERE id = :id")
    suspend fun user(id: Long): UserEntity?

    @Query("SELECT * FROM users WHERE username = :username COLLATE NOCASE")
    suspend fun userByName(username: String): UserEntity?

    @Query("SELECT * FROM users WHERE isRoot = 1 LIMIT 1")
    suspend fun rootUser(): UserEntity?

    @Query("SELECT count(*) FROM users")
    suspend fun userCount(): Int

    @Insert
    suspend fun insertUser(u: UserEntity): Long

    @Query("UPDATE users SET username = :username, displayName = :displayName, enabled = :enabled, allPermissions = :allPermissions, updatedAt = :now WHERE id = :id")
    suspend fun updateUser(id: Long, username: String, displayName: String, enabled: Boolean, allPermissions: Boolean, now: Long)

    @Query("UPDATE users SET passwordHash = :hash, passwordChangedAt = :now, updatedAt = :now WHERE id = :id")
    suspend fun setPassword(id: Long, hash: String, now: Long)

    @Query("UPDATE users SET displayName = :displayName, updatedAt = :now WHERE id = :id")
    suspend fun setDisplayName(id: Long, displayName: String, now: Long)

    @Query("DELETE FROM users WHERE id = :id AND isRoot = 0")
    suspend fun deleteUser(id: Long): Int

    // ── roles ──
    @Query("SELECT * FROM roles ORDER BY builtin DESC, id")
    fun observeRoles(): Flow<List<RoleEntity>>

    @Query("SELECT * FROM roles ORDER BY builtin DESC, id")
    suspend fun roles(): List<RoleEntity>

    @Query("SELECT * FROM roles WHERE id = :id")
    suspend fun role(id: Long): RoleEntity?

    @Query("SELECT * FROM roles WHERE slug = :slug")
    suspend fun roleBySlug(slug: String): RoleEntity?

    @Insert
    suspend fun insertRole(r: RoleEntity): Long

    @Query("UPDATE roles SET name = :name, description = :description WHERE id = :id")
    suspend fun updateRole(id: Long, name: String, description: String)

    @Query("DELETE FROM roles WHERE id = :id AND builtin = 0")
    suspend fun deleteRole(id: Long): Int

    @Query("SELECT permission FROM role_permissions WHERE roleId = :roleId")
    suspend fun rolePermissions(roleId: Long): List<String>

    @Query("SELECT * FROM role_permissions")
    fun observeRolePermissions(): Flow<List<RolePermissionEntity>>

    @Query("DELETE FROM role_permissions WHERE roleId = :roleId")
    suspend fun clearRolePermissions(roleId: Long)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertRolePermissions(p: List<RolePermissionEntity>)

    // ── user ↔ roles, scopes ──
    @Query("SELECT r.* FROM roles r JOIN user_roles ur ON ur.roleId = r.id WHERE ur.userId = :userId ORDER BY r.builtin DESC, r.id")
    suspend fun userRoles(userId: Long): List<RoleEntity>

    @Query("SELECT * FROM user_roles")
    fun observeUserRoles(): Flow<List<UserRoleEntity>>

    @Query("DELETE FROM user_roles WHERE userId = :userId")
    suspend fun clearUserRoles(userId: Long)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertUserRoles(r: List<UserRoleEntity>)

    @Query("SELECT * FROM user_scopes WHERE userId = :userId ORDER BY id")
    suspend fun userScopes(userId: Long): List<UserScopeEntity>

    @Query("SELECT * FROM user_scopes")
    fun observeUserScopes(): Flow<List<UserScopeEntity>>

    @Query("DELETE FROM user_scopes WHERE userId = :userId")
    suspend fun clearUserScopes(userId: Long)

    @Insert
    suspend fun insertUserScopes(s: List<UserScopeEntity>)

    // ── sessions ──
    @Insert
    suspend fun insertSession(s: SessionEntity): Long

    @Query("SELECT * FROM sessions WHERE tokenHash = :hash")
    suspend fun sessionByHash(hash: String): SessionEntity?

    @Query("UPDATE sessions SET lastSeenAt = :seen, expiresAt = :expires WHERE id = :id")
    suspend fun touchSession(id: Long, seen: Long, expires: Long)

    @Query("UPDATE sessions SET revokedAt = :now WHERE tokenHash = :hash AND revokedAt IS NULL")
    suspend fun revokeByHash(hash: String, now: Long)

    @Query("UPDATE sessions SET revokedAt = :now WHERE userId = :userId AND revokedAt IS NULL")
    suspend fun revokeUserSessions(userId: Long, now: Long)

    @Query("UPDATE sessions SET revokedAt = :now WHERE userId = :userId AND id <> :keep AND revokedAt IS NULL")
    suspend fun revokeOtherSessions(userId: Long, keep: Long, now: Long)

    @Query("DELETE FROM sessions WHERE expiresAt < :before OR revokedAt < :before")
    suspend fun purgeSessions(before: Long)

    // ── login throttling ──
    @Query("SELECT * FROM login_attempts WHERE `key` = :key")
    suspend fun attempt(key: String): LoginAttemptEntity?

    @Upsert
    suspend fun upsertAttempt(a: LoginAttemptEntity)

    @Query("DELETE FROM login_attempts WHERE `key` = :key")
    suspend fun clearAttempt(key: String)

    // ── permission labels ──
    @Query("SELECT * FROM permission_labels")
    fun observeLabels(): Flow<List<PermissionLabelEntity>>

    @Upsert
    suspend fun upsertLabel(l: PermissionLabelEntity)

    @Query("DELETE FROM permission_labels WHERE permission = :permission")
    suspend fun deleteLabel(permission: String)

    // ── composite writes ──
    @Transaction
    suspend fun replaceUserLinks(userId: Long, roleIds: List<Long>, scopes: List<UserScopeEntity>?) {
        clearUserRoles(userId)
        insertUserRoles(roleIds.distinct().map { UserRoleEntity(userId, it) })
        if (scopes != null) {
            clearUserScopes(userId)
            insertUserScopes(scopes.map { it.copy(id = 0, userId = userId) })
        }
    }

    @Transaction
    suspend fun replaceRolePermissions(roleId: Long, permissions: List<String>) {
        clearRolePermissions(roleId)
        insertRolePermissions(permissions.distinct().map { RolePermissionEntity(roleId, it) })
    }
}
