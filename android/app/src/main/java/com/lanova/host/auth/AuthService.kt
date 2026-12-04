package com.lanova.host.auth

import androidx.room.withTransaction
import com.lanova.host.data.AuthDao
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.data.LoginAttemptEntity
import com.lanova.host.data.PermissionLabelEntity
import com.lanova.host.data.RoleEntity
import com.lanova.host.data.SessionEntity
import com.lanova.host.data.UserEntity
import com.lanova.host.data.UserScopeEntity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Location a user may access. kind "all" = every volume; "path" = a volume/folder location (stage 4). */
data class Scope(val kind: String, val path: String = "")

/** A user with effective roles, permissions and scopes (desktop auth.User). */
data class User(
    val id: Long,
    val username: String,
    val displayName: String,
    val enabled: Boolean,
    val isRoot: Boolean,
    val allPermissions: Boolean,
    val createdAt: Long,
    val roles: List<RoleEntity>,
    val scopes: List<Scope>,
    private val rolePerms: Set<String>,
) {
    fun can(p: String) = isRoot || allPermissions || p in rolePerms
    val permissions: List<String> get() = if (isRoot || allPermissions) Perm.ALL else Perm.ALL.filter { it in rolePerms }
    val allAccess: Boolean get() = isRoot || scopes.any { it.kind == "all" }
    val name: String get() = displayName.ifBlank { username }
    val accessLevel: String get() = when {
        !can(Perm.BROWSE) -> "none"
        Perm.WRITE.any(::can) -> "read-write"
        else -> "read-only"
    }
}

data class Session(val id: Long, val userId: Long, val csrfToken: String, val ip: String, val userAgent: String)

sealed class AuthException(message: String) : Exception(message) {
    class InvalidCredentials : AuthException("Wrong username or password.")
    class Unauthenticated : AuthException("Please sign in.")
    class Locked(val retryAfterMs: Long) : AuthException("Too many failed sign-in attempts; try again later.")
    class WrongPassword : AuthException("The current password is not correct.")
    class WeakPassword : AuthException("The new password cannot be empty.")
    /** [field] is a stable key for translation (username, password, name, displayName, permissions, scopes). */
    class Invalid(val field: String, message: String) : AuthException(message)
    class Exists : AuthException("A user with this username already exists.")
    class NotFound : AuthException("Not found.")
    class RootProtected : AuthException("The root account cannot be deleted, disabled or restricted.")
    class BuiltinRole : AuthException("Built-in roles cannot be deleted.")
}

data class UserInput(
    val username: String,
    val displayName: String,
    /** Required on create; empty keeps the current password on edit. */
    val password: String,
    val enabled: Boolean,
    val allPermissions: Boolean,
    val roleIds: List<Long>,
    val scopes: List<Scope>,
)

data class RoleInput(val name: String, val description: String, val permissions: List<String>)

/**
 * Users, roles, sessions and login throttling, with the desktop host's rules
 * (desktop/internal/auth). Every API request is authorized here.
 */
class AuthService(private val db: LanovaDatabase, private val clock: () -> Long = System::currentTimeMillis) {
    private val dao: AuthDao = db.auth()

    companion object {
        const val SESSION_TTL_MS = 7L * 24 * 60 * 60 * 1000
        private const val TOUCH_EVERY_MS = 5L * 60 * 1000
        const val MAX_FAILURES = 5
        const val LOCK_MS = 5L * 60 * 1000
        private const val FAILURE_WINDOW_MS = 15L * 60 * 1000
        const val DEFAULT_ROOT = "root"
    }

    // ── setup ──

    /** Creates missing built-in roles and, on a fresh database, root/root with every permission and volume. Idempotent. */
    suspend fun seed() = withContext(Dispatchers.IO) {
        db.withTransaction {
            for (r in BUILTIN_ROLES) {
                if (dao.roleBySlug(r.slug) != null) continue // keep the administrator's changes
                val id = dao.insertRole(RoleEntity(slug = r.slug, name = r.name, description = r.description, builtin = true, createdAt = clock()))
                dao.replaceRolePermissions(id, r.perms)
            }
            if (dao.userCount() == 0) {
                val now = clock()
                val uid = dao.insertUser(
                    UserEntity(
                        username = DEFAULT_ROOT, displayName = "Administrator", passwordHash = Passwords.hash(DEFAULT_ROOT),
                        isRoot = true, createdAt = now, updatedAt = now, passwordChangedAt = now,
                    ),
                )
                dao.replaceUserLinks(uid, listOfNotNull(dao.roleBySlug("administrator")?.id), listOf(UserScopeEntity(userId = uid, kind = "all", path = "")))
            }
        }
    }

    /** True while root still has the default password (the native app shows a warning). */
    suspend fun usesDefaultPassword(): Boolean = withContext(Dispatchers.Default) {
        val root = dao.rootUser() ?: return@withContext false
        root.username.equals(DEFAULT_ROOT, ignoreCase = true) && Passwords.verify(root.passwordHash, DEFAULT_ROOT)
    }

    // ── blocked addresses (Devices page) ──

    suspend fun isBlocked(ip: String): Boolean = db.history().isBlocked(ip) > 0

    // ── sessions ──

    private fun lockKey(username: String, ip: String) = username.trim().lowercase().take(120) + "|" + ip

    /** Verifies credentials with throttling and creates a session; returns the raw token (never stored). */
    suspend fun login(username: String, password: String, ip: String, userAgent: String): Triple<User, Session, String> =
        withContext(Dispatchers.Default) {
            val key = lockKey(username, ip)
            lockedFor(key).takeIf { it > 0 }?.let { throw AuthException.Locked(it) }
            val u = dao.userByName(username.trim())
            if (u == null) {
                Passwords.verify(Passwords.dummyHash, password) // equalise timing
                recordFailure(key)
                throw AuthException.InvalidCredentials()
            }
            if (!Passwords.verify(u.passwordHash, password) || !u.enabled) {
                recordFailure(key)
                throw AuthException.InvalidCredentials()
            }
            dao.clearAttempt(key)
            val token = Tokens.random(32)
            val now = clock()
            val s = SessionEntity(
                tokenHash = Tokens.sha256Hex(token), csrfToken = Tokens.random(24), userId = u.id, ip = ip,
                userAgent = userAgent.take(300), createdAt = now, lastSeenAt = now, expiresAt = now + SESSION_TTL_MS,
            )
            val id = dao.insertSession(s)
            Triple(user(u.id)!!, Session(id, u.id, s.csrfToken, ip, s.userAgent), token)
        }

    suspend fun lockedFor(key: String): Long {
        val until = dao.attempt(key)?.lockedUntil ?: return 0
        return (until - clock()).coerceAtLeast(0)
    }

    suspend fun lockedForUser(username: String, ip: String) = lockedFor(lockKey(username, ip))

    suspend fun recordFailure(key: String) {
        val now = clock()
        val prev = dao.attempt(key)
        var failures = if (prev == null || now - prev.lastFailure > FAILURE_WINDOW_MS) 0 else prev.failures
        failures++
        var locked: Long? = null
        if (failures >= MAX_FAILURES) {
            locked = now + LOCK_MS
            failures = 0
        }
        dao.upsertAttempt(LoginAttemptEntity(key, failures, now, locked))
    }

    /** Session and user for a raw token (sliding expiry); revoked, expired or disabled → [AuthException.Unauthenticated]. */
    suspend fun resolve(token: String?): Pair<Session, User> {
        if (token.isNullOrEmpty()) throw AuthException.Unauthenticated()
        val s = dao.sessionByHash(Tokens.sha256Hex(token)) ?: throw AuthException.Unauthenticated()
        val now = clock()
        if (s.revokedAt != null || now > s.expiresAt) throw AuthException.Unauthenticated()
        val u = user(s.userId)?.takeIf { it.enabled } ?: throw AuthException.Unauthenticated()
        if (now - s.lastSeenAt > TOUCH_EVERY_MS) dao.touchSession(s.id, now, now + SESSION_TTL_MS)
        return Session(s.id, s.userId, s.csrfToken, s.ip, s.userAgent) to u
    }

    suspend fun logout(token: String) = dao.revokeByHash(Tokens.sha256Hex(token), clock())

    suspend fun revokeUserSessions(userId: Long) = dao.revokeUserSessions(userId, clock())

    /** Deletes sessions that ended more than a day ago (maintenance). */
    suspend fun purgeSessions() = dao.purgeSessions(clock() - 24L * 60 * 60 * 1000)

    // ── users ──

    suspend fun user(id: Long): User? {
        val u = dao.user(id) ?: return null
        val roles = dao.userRoles(id)
        val perms = roles.flatMap { dao.rolePermissions(it.id) }.toSet()
        val scopes = dao.userScopes(id).map { Scope(it.kind, it.path) }
        return User(u.id, u.username, u.displayName, u.enabled, u.isRoot, u.allPermissions, u.createdAt, roles, scopes, perms)
    }

    suspend fun users(): List<User> = dao.users().mapNotNull { user(it.id) }

    /** Creates (id 0) or updates a user with roles and scopes in one transaction. */
    suspend fun saveUser(id: Long, input: UserInput): Long = withContext(Dispatchers.Default) {
        val username = input.username.trim()
        validateUsername(username)
        val displayName = input.displayName.trim()
        if (displayName.length > 80) throw AuthException.Invalid("displayName", "Display name must be at most 80 characters.")
        val scopes = cleanScopes(input.scopes)
        val existing = if (id > 0) dao.user(id) ?: throw AuthException.NotFound() else null
        if (existing == null && input.password.isEmpty()) throw AuthException.Invalid("password", "A password is required.")
        dao.userByName(username)?.let { if (it.id != id) throw AuthException.Exists() }
        val isRoot = existing?.isRoot == true
        val enabled = isRoot || input.enabled // the built-in administrator always keeps access
        val hash = input.password.takeIf { it.isNotEmpty() }?.let(Passwords::hash)
        val roleIds = input.roleIds.filter { rid -> dao.role(rid) != null }
        val now = clock()
        val uid = db.withTransaction {
            val uid = if (existing == null) {
                dao.insertUser(
                    UserEntity(
                        username = username, displayName = displayName, passwordHash = hash!!, enabled = enabled,
                        allPermissions = input.allPermissions, createdAt = now, updatedAt = now, passwordChangedAt = now,
                    ),
                )
            } else {
                dao.updateUser(id, username, displayName, enabled, input.allPermissions, now)
                hash?.let { dao.setPassword(id, it, now) }
                id
            }
            dao.replaceUserLinks(uid, roleIds, if (isRoot) null else scopes.map { UserScopeEntity(userId = uid, kind = it.kind, path = it.path) })
            uid
        }
        if (existing != null && (!enabled || hash != null)) dao.revokeUserSessions(uid, now) // disabled or reset: sign out everywhere
        uid
    }

    suspend fun deleteUser(id: Long) {
        val u = dao.user(id) ?: throw AuthException.NotFound()
        if (u.isRoot) throw AuthException.RootProtected()
        dao.deleteUser(id)
    }

    /** Self-service: caller's display name (web profile page). */
    suspend fun updateProfile(id: Long, displayName: String) {
        val d = displayName.trim()
        if (d.length > 80) throw AuthException.Invalid("displayName", "Display name must be at most 80 characters.")
        dao.setDisplayName(id, d, clock())
    }

    /** Self-service: verifies the current password, sets the new one, signs out every other session. */
    suspend fun changeOwnPassword(id: Long, current: String, next: String, keepSession: Long) = withContext(Dispatchers.Default) {
        if (next.isEmpty()) throw AuthException.WeakPassword()
        val u = dao.user(id) ?: throw AuthException.NotFound()
        if (!Passwords.verify(u.passwordHash, current)) throw AuthException.WrongPassword()
        val now = clock()
        dao.setPassword(id, Passwords.hash(next), now)
        dao.revokeOtherSessions(id, keepSession, now)
    }

    // ── roles ──

    suspend fun saveRole(id: Long, input: RoleInput): Long {
        val name = input.name.trim()
        if (name.isEmpty() || name.length > 60) throw AuthException.Invalid("name", "Role name must be 1–60 characters.")
        input.permissions.firstOrNull { !Perm.isKnown(it) }?.let { throw AuthException.Invalid("permissions", "Unknown permission $it") }
        return db.withTransaction {
            val rid: Long
            val slug: String
            if (id == 0L) {
                slug = "role-" + Tokens.random(6).lowercase().filter { it.isLetterOrDigit() }.take(8)
                rid = dao.insertRole(RoleEntity(slug = slug, name = name, description = input.description.trim(), builtin = false, createdAt = clock()))
            } else {
                val r = dao.role(id) ?: throw AuthException.NotFound()
                slug = r.slug
                rid = id
                dao.updateRole(id, name, input.description.trim())
            }
            dao.replaceRolePermissions(rid, if (slug == "administrator") Perm.ALL else input.permissions)
            rid
        }
    }

    suspend fun deleteRole(id: Long) {
        val r = dao.role(id) ?: throw AuthException.NotFound()
        if (r.builtin) throw AuthException.BuiltinRole()
        dao.deleteRole(id)
    }

    // ── permission display names ──

    suspend fun setPermissionLabel(permission: String, name: String) {
        if (!Perm.isKnown(permission)) throw AuthException.Invalid("permission", "Unknown permission.")
        val n = name.trim()
        if (n.isEmpty()) dao.deleteLabel(permission) else dao.upsertLabel(PermissionLabelEntity(permission, n.take(60)))
    }

    private fun validateUsername(u: String) {
        if (u.isEmpty() || u.length > 64) throw AuthException.Invalid("username", "Username must be 1–64 characters.")
        if (u.any { it.isWhitespace() || it in "/\\:*?\"<>|" || it < ' ' }) {
            throw AuthException.Invalid("username", "Username cannot contain spaces or / \\ : * ? \" < > |")
        }
    }

    private fun cleanScopes(input: List<Scope>): List<Scope> {
        val out = LinkedHashMap<String, Scope>()
        for (s in input) {
            val c = when (s.kind) {
                "all" -> Scope("all")
                "path" -> if (s.path.isBlank()) throw AuthException.Invalid("scopes", "Location is empty.") else Scope("path", s.path.trim())
                else -> throw AuthException.Invalid("scopes", "Unknown location type.")
            }
            out.putIfAbsent(c.kind + "|" + c.path.lowercase(), c)
        }
        return out.values.toList()
    }
}

/** Up to two initials from the display name (desktop api.initials). */
fun initials(name: String): String {
    val out = name.split(Regex("\\s+")).mapNotNull { w -> w.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar() }.take(2)
    return if (out.isEmpty()) "?" else out.joinToString("")
}
