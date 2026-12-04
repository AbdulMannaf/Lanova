package com.lanova.host.config

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Scope
import com.lanova.host.auth.UserInput
import com.lanova.host.backup.Backup
import com.lanova.host.backup.InvalidBackupException
import com.lanova.host.data.LanovaDatabase
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class SettingsTest {
    private lateinit var ctx: Context
    private lateinit var db: LanovaDatabase

    @Before fun setUp() {
        ctx = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(ctx, LanovaDatabase::class.java).allowMainThreadQueries().build()
    }

    @After fun tearDown() = db.close()

    @Test fun defaultsAndPrefsMigration() = runBlocking {
        ctx.getSharedPreferences("host", Context.MODE_PRIVATE).edit().putInt("port", 8123).commit()
        val s = HostSettings(ctx, db)
        val c = s.load()
        assertEquals(8123, c.server.port) // carried over once from stage 2–6 prefs
        assertFalse(c.server.autoOpenBrowser) // off by default on Android
        assertFalse(c.server.startOnBoot)
        assertEquals("system", c.ui.theme)
        assertEquals(c, HostSettings(ctx, db).load()) // persisted in Room
    }

    @Test fun invalidChangesAreRejectedAtomically() = runBlocking {
        val s = HostSettings(ctx, db)
        s.load()
        try {
            s.update { it.copy(server = it.server.copy(port = 80), logging = it.logging.copy(maxAgeDays = 0)) }
            fail("accepted invalid settings")
        } catch (e: InvalidConfigException) {
            assertEquals(setOf("port", "logAge"), e.problems.toSet())
        }
        assertEquals(7468, s.current.server.port)
        s.update { it.copy(server = it.server.copy(bindInterfaces = listOf("wlan0"))) }
        assertEquals(listOf("wlan0"), HostSettings(ctx, db).load().server.bindInterfaces)
    }

    @Test fun webThemePersistsAndResolves() = runBlocking {
        val s = HostSettings(ctx, db)
        assertEquals("aurora", s.load().ui.webTheme)
        s.update { it.copy(ui = it.ui.copy(webTheme = "indigo")) }
        assertEquals("indigo", HostSettings(ctx, db).load().ui.webTheme)
        // Documents saved before the setting existed get the default.
        assertEquals("aurora", s.decode("""{"configVersion":1,"ui":{"language":"en","theme":"dark"}}""").ui.webTheme)
        try {
            s.update { it.copy(ui = it.ui.copy(webTheme = "../x")) }
            fail("accepted invalid theme id")
        } catch (e: InvalidConfigException) {
            assertEquals(listOf("webTheme"), e.problems)
        }
        assertEquals("aurora", WebThemes.resolve("aurora", listOf("indigo", "aurora")))
        assertEquals("indigo", WebThemes.resolve("aurora", listOf("indigo"))) // not bundled
        assertEquals("aurora", WebThemes.resolve("meridian", listOf("indigo", "aurora"))) // fallback: aurora
        assertEquals("indigo", WebThemes.resolve("meridian", listOf("zen", "indigo"))) // then indigo
        assertEquals("zen", WebThemes.resolve("x", listOf("zen"))) // then first bundled
        assertEquals("indigo", WebThemes.active("indigo", "aurora", listOf("aurora", "indigo")))
        assertEquals("aurora", WebThemes.active("../x", "aurora", listOf("aurora", "indigo")))
        assertEquals("aurora", WebThemes.active("meridian", "aurora", listOf("aurora", "indigo")))
        assertEquals("aurora", WebThemes.active(null, "aurora", listOf("aurora")))
        assertEquals(listOf("indigo", "aurora", "meridian"), WebThemes.available("indigo", listOf("meridian", "aurora", "indigo")))
        assertEquals(listOf("aurora", "indigo", "zen"), WebThemes.searchOrder("aurora", listOf("zen", "indigo", "aurora")))
    }

    @Test fun oldUpdatesSectionIsIgnored() = runBlocking {
        val s = HostSettings(ctx, db)
        val old = """{"configVersion":1,"server":{"port":8200},"updates":{"enabled":true,"url":"https://x","channel":"beta","forced":true}}"""
        assertEquals(8200, s.decode(old).server.port)
        assertFalse(s.encode(s.decode(old)).contains("updates"))
    }

    @Test fun backupRoundTripAndRestoreSignsOut() = runBlocking {
        val auth = AuthService(db)
        auth.seed()
        auth.saveUser(0, UserInput("ann", "Ann", "pw", true, false, listOf(db.auth().roleBySlug("viewer")!!.id), listOf(Scope("path", "internal:Docs"))))
        auth.setPermissionLabel("files.browse", "Look around")
        HostSettings(ctx, db).update { it.copy(server = it.server.copy(port = 9000), ui = it.ui.copy(webTheme = "aurora")) }
        val out = ByteArrayOutputStream()
        Backup.export(db, out)
        val text = out.toString(Charsets.UTF_8.name())
        assertTrue(text.contains("\"format\":\"lanova-android-backup\""))
        assertFalse(text.contains("tokenHash")) // sessions are never exported

        // Change things, sign in, then restore.
        val annId = db.auth().userByName("ann")!!.id
        auth.deleteUser(annId)
        val (_, _, token) = auth.login("root", "root", "10.0.0.2", "t")
        val restored = Backup.restore(db, ByteArrayInputStream(out.toByteArray()))
        assertEquals(2, restored.users.size)
        val ann = auth.users().first { it.username == "ann" }
        assertEquals(listOf("internal:Docs"), ann.scopes.map { it.path })
        assertEquals("Look around", db.backup().labels().single().name)
        assertTrue(runCatching { auth.resolve(token) }.isFailure) // everyone signed out
        assertEquals(9000, HostSettings(ctx, db).load().server.port)
        assertEquals("aurora", HostSettings(ctx, db).load().ui.webTheme)
    }

    @Test fun badBackupsChangeNothing() = runBlocking {
        val auth = AuthService(db)
        auth.seed()
        for ((input, reason) in listOf("not json" to "unreadable", """{"format":"other","appVersion":"1","schemaVersion":1,"createdAt":0,"users":[],"roles":[],"rolePermissions":[],"userRoles":[],"userScopes":[],"permissionLabels":[],"stars":[],"activity":[],"settings":[]}""" to "format",
            """{"format":"lanova-android-backup","appVersion":"1","schemaVersion":1,"createdAt":0,"users":[],"roles":[],"rolePermissions":[],"userRoles":[],"userScopes":[],"permissionLabels":[],"stars":[],"activity":[],"settings":[]}""" to "noAdmin")) {
            try {
                Backup.restore(db, ByteArrayInputStream(input.toByteArray()))
                fail("accepted $reason")
            } catch (e: InvalidBackupException) {
                assertEquals(reason, e.reason)
            }
        }
        assertEquals(listOf("root"), auth.users().map { it.username })
    }
}
