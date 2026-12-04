package com.lanova.host.data

import androidx.room.ColumnInfo
import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey

// Same tables and meaning as the desktop host (desktop/internal/db/migrations), adapted to Room.
// Timestamps are epoch milliseconds (UTC).

@kotlinx.serialization.Serializable
@Entity(tableName = "users", indices = [Index(value = ["username"], unique = true)])
data class UserEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    @ColumnInfo(collate = ColumnInfo.NOCASE) val username: String,
    val displayName: String,
    val passwordHash: String,
    val enabled: Boolean = true,
    val isRoot: Boolean = false,
    /** Every permission, current and future, regardless of roles. */
    val allPermissions: Boolean = false,
    val createdAt: Long,
    val updatedAt: Long,
    val passwordChangedAt: Long,
)

@kotlinx.serialization.Serializable
@Entity(tableName = "roles", indices = [Index(value = ["slug"], unique = true)])
data class RoleEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    /** Stable internal id, never shown (e.g. "administrator", "role-1a2b3c4d"). */
    val slug: String,
    val name: String,
    val description: String,
    val builtin: Boolean,
    val createdAt: Long,
)

@kotlinx.serialization.Serializable
@Entity(
    tableName = "role_permissions",
    primaryKeys = ["roleId", "permission"],
    foreignKeys = [ForeignKey(entity = RoleEntity::class, parentColumns = ["id"], childColumns = ["roleId"], onDelete = ForeignKey.CASCADE)],
)
data class RolePermissionEntity(val roleId: Long, val permission: String)

@kotlinx.serialization.Serializable
@Entity(
    tableName = "user_roles",
    primaryKeys = ["userId", "roleId"],
    indices = [Index("roleId")],
    foreignKeys = [
        ForeignKey(entity = UserEntity::class, parentColumns = ["id"], childColumns = ["userId"], onDelete = ForeignKey.CASCADE),
        ForeignKey(entity = RoleEntity::class, parentColumns = ["id"], childColumns = ["roleId"], onDelete = ForeignKey.CASCADE),
    ],
)
data class UserRoleEntity(val userId: Long, val roleId: Long)

/** kind "all" = every volume (also ones added later); "path" = a volume or folder location (stage 4). */
@kotlinx.serialization.Serializable
@Entity(
    tableName = "user_scopes",
    indices = [Index("userId")],
    foreignKeys = [ForeignKey(entity = UserEntity::class, parentColumns = ["id"], childColumns = ["userId"], onDelete = ForeignKey.CASCADE)],
)
data class UserScopeEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val userId: Long,
    val kind: String,
    val path: String,
)

@Entity(
    tableName = "sessions",
    indices = [Index(value = ["tokenHash"], unique = true), Index("userId")],
    foreignKeys = [ForeignKey(entity = UserEntity::class, parentColumns = ["id"], childColumns = ["userId"], onDelete = ForeignKey.CASCADE)],
)
data class SessionEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    /** SHA-256 hex of the raw token; the raw token is never stored. */
    val tokenHash: String,
    val csrfToken: String,
    val userId: Long,
    val ip: String,
    val userAgent: String,
    val createdAt: Long,
    val lastSeenAt: Long,
    val expiresAt: Long,
    val revokedAt: Long? = null,
)

@Entity(tableName = "login_attempts")
data class LoginAttemptEntity(
    /** "lower(username)|ip" */
    @PrimaryKey val key: String,
    val failures: Int,
    val lastFailure: Long,
    val lockedUntil: Long?,
)

/** Administrator-defined permission display names (absent = translated default). */
@kotlinx.serialization.Serializable
@Entity(tableName = "permission_labels")
data class PermissionLabelEntity(@PrimaryKey val permission: String, val name: String)

/** A Storage Access Framework grant: a picked folder ("picked") or a removable volume's tree ("removable"). */
@Entity(tableName = "volumes")
data class VolumeEntity(
    /** "saf-<random>" for picked folders, "sd-<uuid>" for removable volumes. */
    @PrimaryKey val id: String,
    val kind: String,
    val name: String,
    val treeUri: String,
    val addedAt: Long,
)

/** A starred item: [path] is the item's location key ("volumeId:rel"), kept in sync on rename/move. */
@kotlinx.serialization.Serializable
@Entity(
    tableName = "stars",
    primaryKeys = ["userId", "path"],
    foreignKeys = [ForeignKey(entity = UserEntity::class, parentColumns = ["id"], childColumns = ["userId"], onDelete = ForeignKey.CASCADE)],
)
data class StarEntity(val userId: Long, val path: String)

/** App-managed trash entry: the item now lives at [trashRel] (".lanova-trash/<slot>") on its own volume. */
@Entity(tableName = "trash", indices = [Index("userId")])
data class TrashEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    /** Who deleted it (null = unknown/system). Not a foreign key: entries outlive deleted users. */
    val userId: Long?,
    val volumeId: String,
    val originalRel: String,
    val trashRel: String,
    val name: String,
    val isDir: Boolean,
    val size: Long,
    val deletedAt: Long,
)

/** Activity history (desktop `activity` table): file operations, sign-ins, device changes. Never secrets. */
@kotlinx.serialization.Serializable
@Entity(tableName = "activity", indices = [Index("userId"), Index("type")])
data class ActivityEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val at: Long,
    /** "file.upload", "file.rename", "auth.login", … (same ids as the desktop host). */
    val type: String,
    val userId: Long?,
    val actor: String,
    val message: String,
    /** JSON object (from, to, fromPath, trashId, undoOf, undone, device, …). */
    val details: String,
    /** Item location key "volumeId:rel", or "" for non-file events. */
    val itemPath: String,
    val itemIsDir: Boolean,
    val ip: String,
)

/** Addresses blocked from the Devices page; their sessions are revoked and new sign-ins refused. */
@Entity(tableName = "blocked_ips")
data class BlockedIpEntity(@PrimaryKey val ip: String, val blockedAt: Long)

/** Key/value app settings; key "config" holds the HostConfig JSON document. */
@kotlinx.serialization.Serializable
@Entity(tableName = "settings")
data class SettingEntity(@PrimaryKey val key: String, val value: String)
