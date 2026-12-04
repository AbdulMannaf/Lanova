package com.lanova.host.auth

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.data.LanovaDatabase
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class PasswordsTest {
    @Test fun hashFormatAndVerify() {
        val h = Passwords.hash("päss wörd")
        assertTrue(h, h.startsWith("\$argon2id\$v=19\$m=19456,t=2,p=1\$"))
        assertTrue(Passwords.verify(h, "päss wörd"))
        assertFalse(Passwords.verify(h, "pass word"))
        assertFalse(Passwords.verify("garbage", "x"))
    }

    @Test fun initialsLikeDesktop() {
        assertEquals("AL", initials("Ada Lovelace"))
        assertEquals("A", initials("administrator"))
        assertEquals("?", initials("  "))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class AuthServiceTest {
    private lateinit var db: LanovaDatabase
    private var now = 1_000_000_000_000L
    private lateinit var auth: AuthService

    @Before fun setUp() {
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java).allowMainThreadQueries().build()
        auth = AuthService(db) { now }
        runBlocking { auth.seed(); auth.seed() } // idempotent
    }

    @After fun tearDown() = db.close()

    private fun viewerRole() = runBlocking { db.auth().roleBySlug("viewer")!!.id }

    @Test fun seedCreatesRootAndBuiltinRoles() = runBlocking {
        assertEquals(listOf("administrator", "editor", "viewer"), db.auth().roles().map { it.slug })
        val root = auth.users().single()
        assertTrue(root.isRoot && root.allAccess && root.can(Perm.DEVICES_MANAGE))
        assertTrue(auth.usesDefaultPassword())
    }

    @Test fun viewerIsReadOnlyAndScoped() = runBlocking {
        val id = auth.saveUser(0, UserInput("Bob", "", "pw", true, false, listOf(viewerRole()), emptyList()))
        val u = auth.user(id)!!
        assertEquals("read-only", u.accessLevel)
        assertFalse(u.can(Perm.UPLOAD))
        assertFalse(u.allAccess)
        assertEquals(listOf(Perm.BROWSE, Perm.READ, Perm.DOWNLOAD, Perm.STAR), u.permissions)
    }

    @Test fun validation() = runBlocking {
        fun fails(block: suspend () -> Unit): AuthException = try { runBlocking { block() }; error("no exception") } catch (e: AuthException) { e }
        assertTrue(fails { auth.saveUser(0, UserInput("has space", "", "pw", true, false, emptyList(), emptyList())) } is AuthException.Invalid)
        assertTrue(fails { auth.saveUser(0, UserInput("bob", "", "", true, false, emptyList(), emptyList())) } is AuthException.Invalid)
        assertTrue(fails { auth.saveUser(0, UserInput("ROOT", "", "pw", true, false, emptyList(), emptyList())) } is AuthException.Exists)
        val rootId = auth.users().first { it.isRoot }.id
        assertTrue(fails { auth.deleteUser(rootId) } is AuthException.RootProtected)
        assertTrue(fails { auth.deleteRole(viewerRole()) } is AuthException.BuiltinRole)
        assertTrue(fails { auth.saveRole(0, RoleInput("x", "", listOf("files.fly"))) } is AuthException.Invalid)
    }

    @Test fun rootStaysEnabledWithAllScopes() = runBlocking {
        val root = auth.users().first { it.isRoot }
        auth.saveUser(root.id, UserInput("root", "Admin", "", false, false, emptyList(), emptyList()))
        val after = auth.user(root.id)!!
        assertTrue(after.enabled && after.allAccess && after.can(Perm.ACTIVITY_VIEW_ALL))
    }

    @Test fun disablingOrResettingSignsOut() = runBlocking {
        val id = auth.saveUser(0, UserInput("eve", "", "pw", true, false, emptyList(), listOf(Scope("all"))))
        val (_, _, token) = auth.login("eve", "pw", "10.0.0.2", "test")
        assertNotNull(auth.resolve(token))
        auth.saveUser(id, UserInput("eve", "", "", false, false, emptyList(), listOf(Scope("all"))))
        assertTrue(runCatching { auth.resolve(token) }.exceptionOrNull() is AuthException.Unauthenticated)
        assertTrue(runCatching { auth.login("eve", "pw", "10.0.0.2", "test") }.exceptionOrNull() is AuthException.InvalidCredentials)
    }

    @Test fun sessionsExpireAndSlide() = runBlocking {
        val (_, _, token) = auth.login("root", "root", "10.0.0.2", "test")
        now += AuthService.SESSION_TTL_MS - 1000
        auth.resolve(token) // used just before expiry: extended
        now += AuthService.SESSION_TTL_MS - 1000
        auth.resolve(token)
        now += AuthService.SESSION_TTL_MS + 1000
        assertTrue(runCatching { auth.resolve(token) }.exceptionOrNull() is AuthException.Unauthenticated)
    }

    @Test fun lockoutExpires() = runBlocking {
        repeat(AuthService.MAX_FAILURES) { runCatching { auth.login("root", "bad", "10.0.0.9", "t") } }
        assertTrue(runCatching { auth.login("root", "root", "10.0.0.9", "t") }.exceptionOrNull() is AuthException.Locked)
        now += AuthService.LOCK_MS + 1
        assertNotNull(auth.login("root", "root", "10.0.0.9", "t"))
    }

    @Test fun administratorRoleKeepsEveryPermission() = runBlocking {
        val admin = db.auth().roleBySlug("administrator")!!
        auth.saveRole(admin.id, RoleInput("Boss", "", listOf(Perm.BROWSE)))
        assertEquals(Perm.ALL.size, db.auth().rolePermissions(admin.id).size)
        assertEquals("Boss", db.auth().role(admin.id)!!.name)
    }
}
