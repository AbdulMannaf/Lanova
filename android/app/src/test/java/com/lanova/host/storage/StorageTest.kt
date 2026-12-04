package com.lanova.host.storage

import android.app.Application
import androidx.room.Room
import androidx.room.testing.MigrationTestHelper
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import com.lanova.host.data.LanovaDatabase
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files
import java.util.Base64

class ItemIdsTest {
    @Test fun roundTripUnicode() {
        val l = Location("saf-ab12cd34", "Fotos/Ürlaub 2026/नमस्ते ✓.jpg")
        assertEquals(l, ItemIds.decode(ItemIds.encode(l)))
        assertEquals(Location("internal", ""), ItemIds.decode(ItemIds.encode(Location("internal", ""))))
    }

    @Test fun rejectsTraversalAndJunk() {
        fun raw(s: String) = "p" + Base64.getUrlEncoder().withoutPadding().encodeToString(s.toByteArray())
        for (bad in listOf("internal:../etc", "internal:a/../../b", "internal:a\u0000b", "internal:a\\b", "INTERNAL:x", "internal", "../x:y", "internal:/abs", "internal:a//b")) {
            assertNull(bad, ItemIds.decode(raw(bad)))
        }
        assertNull(ItemIds.decode("root"))
        assertNull(ItemIds.decode("p!!!"))
        assertNull(ItemIds.decode("t5"))
    }

    @Test fun names() {
        assertTrue(PathRules.isValidName("Résumé (final).pdf"))
        assertTrue(PathRules.isValidName(".hidden"))
        listOf("", " ", ".", "..", "a/b", "a\u0000", "x".repeat(256), "a:b", "q?", "trail.", "trail ", "a\\b", "\u00fc".repeat(128))
            .forEach { assertFalse(it, PathRules.isValidName(it)) }
    }
}

class ScopesTest {
    @Test fun folderScopes() {
        val s = listOf("internal:Documents/Work", "sd-1234")
        assertTrue(Scopes.allows(false, s, Location("internal", "Documents/Work")))
        assertTrue(Scopes.allows(false, s, Location("internal", "Documents/Work/a.txt")))
        assertFalse(Scopes.allows(false, s, Location("internal", "Documents/Workshop")))
        assertFalse(Scopes.allows(false, s, Location("internal", "Documents")))
        assertFalse(Scopes.allows(false, s, Location("internal", "")))
        assertTrue(Scopes.allows(false, s, Location("sd-1234", "any/thing")))
        assertFalse(Scopes.allows(false, s, Location("saf-x", "")))
        assertTrue(Scopes.allows(true, emptyList(), Location("saf-x", "")))
    }

    @Test fun rootsOnVolume() {
        val s = listOf("internal:A", "internal:A/B", "internal:C", "sd-1")
        assertEquals(listOf(Location("internal", "A"), Location("internal", "C")), Scopes.rootsOn(false, s, "internal"))
        assertEquals(listOf(Location("sd-1", "")), Scopes.rootsOn(false, s, "sd-1"))
        assertEquals(emptyList<Location>(), Scopes.rootsOn(false, s, "saf-z"))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class FileStorageProviderTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun provider(root: File) = FileStorageProvider(
        VolumeInfo("internal", "Internal", VolumeKind.INTERNAL, AccessMethod.FILE, root.path, true, false, false, 0, 0, true, true), root,
    )

    @Test fun listsAndRefusesSymlinkEscapes() {
        val vol = tmp.newFolder("vol")
        val secret = tmp.newFolder("secret").also { File(it, "key.txt").writeText("x") }
        File(vol, "docs").mkdirs()
        File(vol, "docs/ünïcödé file.txt").writeText("hello")
        Files.createSymbolicLink(File(vol, "escape").toPath(), secret.toPath())
        val p = provider(vol)

        assertEquals(listOf("docs"), p.list("").map { it.name }) // the escaping link is hidden
        assertEquals(5L, p.stat("docs/ünïcödé file.txt")!!.size)
        assertEquals("hello", p.openRead("docs/ünïcödé file.txt").bufferedReader().readText())
        for (bad in listOf("escape/key.txt", "../secret/key.txt", "docs/../../secret")) {
            assertTrue(bad, runCatching { p.stat(bad) }.exceptionOrNull() is OutsideVolumeException)
        }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [34])
class MigrationTest {
    @get:Rule val helper = MigrationTestHelper(InstrumentationRegistry.getInstrumentation(), LanovaDatabase::class.java)

    @Test fun migrate1To2KeepsUsers() {
        helper.createDatabase("mig.db", 1).apply {
            execSQL("INSERT INTO users (username, displayName, passwordHash, enabled, isRoot, allPermissions, createdAt, updatedAt, passwordChangedAt) VALUES ('root','Administrator','h',1,1,0,1,1,1)")
            close()
        }
        helper.runMigrationsAndValidate("mig.db", 5, true, *LanovaDatabase.MIGRATIONS).close()
        val db = Room.databaseBuilder(ApplicationProvider.getApplicationContext(), LanovaDatabase::class.java, "mig.db")
            .addMigrations(*LanovaDatabase.MIGRATIONS).allowMainThreadQueries().build()
        runBlocking {
            assertEquals("root", db.auth().users().single().username)
            assertEquals(0, db.storage().volumes().size)
            db.storage().insertStars(listOf(com.lanova.host.data.StarEntity(db.auth().users().single().id, "internal:a")))
            db.storage().moveStars("internal:a", "internal:b")
            assertEquals(listOf("internal:b"), db.storage().stars(db.auth().users().single().id))
        }
        db.close()
    }
}
