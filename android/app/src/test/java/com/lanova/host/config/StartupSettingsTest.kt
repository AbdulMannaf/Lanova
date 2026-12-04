package com.lanova.host.config

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.data.SettingEntity
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** "Start server on launch" / "Start on boot": defaults, old configs, the boot flag mirror. */
@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class StartupSettingsTest {
    private lateinit var ctx: Context
    private lateinit var db: LanovaDatabase

    @Before fun setUp() {
        ctx = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(ctx, LanovaDatabase::class.java).allowMainThreadQueries().build()
        java.io.File(ctx.noBackupFilesDir, "start-on-boot").delete()
    }

    @After fun tearDown() = db.close()

    @Test fun defaults() {
        val c = HostConfig()
        assertTrue(c.server.startOnLaunch)
        assertFalse(c.server.startOnBoot)
    }

    @Test fun oldConfigWithoutTheKeysGetsDefaults() = runBlocking {
        db.settings().put(SettingEntity(HostSettings.KEY, """{"configVersion":1,"server":{"port":8123,"startOnBoot":true},"updates":{"x":1}}"""))
        val c = HostSettings(ctx, db).load()
        assertEquals(8123, c.server.port)
        assertTrue(c.server.startOnLaunch) // missing → on
        assertTrue(c.server.startOnBoot)
        val old = HostSettings(ctx, db).decode("""{"server":{}}""")
        assertTrue(old.server.startOnLaunch)
        assertFalse(old.server.startOnBoot)
    }

    @Test fun bootFlagFollowsTheConfig() = runBlocking {
        assertNull(BootFlag.read(ctx)) // never written
        val s = HostSettings(ctx, db)
        s.load()
        assertEquals(false, BootFlag.read(ctx))
        s.update { it.copy(server = it.server.copy(startOnBoot = true)) }
        assertEquals(true, BootFlag.read(ctx))
        s.update { it.copy(server = it.server.copy(startOnBoot = false, startOnLaunch = false)) }
        assertEquals(false, BootFlag.read(ctx))
        assertFalse(HostSettings(ctx, db).load().server.startOnLaunch) // persisted
    }
}
