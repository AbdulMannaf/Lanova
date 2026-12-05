package com.lanova.host

import android.app.Application
import android.content.Context
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.os.LocaleListCompat
import com.lanova.host.auth.AuthService
import com.lanova.host.config.HostSettings
import com.lanova.host.config.UiConfig
import com.lanova.host.log.AppLog
import com.lanova.host.service.MaintenanceWorker
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.server.HostServices
import com.lanova.host.storage.VolumeRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** Process-wide singletons: the database and the auth service (seeded on first start). */
class LanovaApp : Application() {
    val db: LanovaDatabase by lazy { LanovaDatabase.open(this) }
    val auth: AuthService by lazy { AuthService(db) }
    val volumes: VolumeRegistry by lazy { VolumeRegistry(this, db) }
    /** Storage and folder-change events for every `/api/events` stream. */
    val events = com.lanova.host.server.EventHub()
    val host: HostServices by lazy {
        HostServices(
            db, volumes, events = events,
            duplicates = com.lanova.host.files.DuplicateScans(volumes, wake = com.lanova.host.service.ScanWakeLock(this)),
            taskWake = com.lanova.host.service.ScanWakeLock(this, "lanova:tasks"),
            uploadStaging = java.io.File(cacheDir, "uploads"),
        )
    }
    val settings: HostSettings by lazy { HostSettings(this, db) }
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    override fun onCreate() {
        super.onCreate()
        AppLog.init(java.io.File(filesDir, "logs"))
        volumes.onChange = { ch ->
            AppLog.i("Storage ${ch.change}: ${ch.volumeId}")
            events.emit(ch.toEvent())
            com.lanova.host.service.StoragePrompt.onChange(this, ch)
        }
        appScope.launch {
            val cfg = settings.load()
            AppLog.configure(cfg.logging.level, cfg.logging.maxSizeMB, cfg.logging.maxBackups)
            AppLog.i("App started (version ${BuildConfig.APP_VERSION}, ${BuildConfig.FLAVOR}, Android ${android.os.Build.VERSION.RELEASE})")
            applyUi(cfg.ui)
            auth.seed()
            volumes.refresh()
        }
        MaintenanceWorker.schedule(this)
    }

    /**
     * Applies the native UI language ("system" = follow the device) and the theme's night mode, so the
     * window background and system bars (res/values/themes.xml, values-night) match LanovaTheme.
     */
    fun applyUi(ui: UiConfig) {
        val tags = if (ui.language == "system") "" else ui.language
        val night = when (ui.theme) {
            "light" -> AppCompatDelegate.MODE_NIGHT_NO
            "dark" -> AppCompatDelegate.MODE_NIGHT_YES
            else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
        }
        android.os.Handler(mainLooper).post {
            if (AppCompatDelegate.getDefaultNightMode() != night) AppCompatDelegate.setDefaultNightMode(night)
            AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(tags))
        }
    }
}

val Context.lanova: LanovaApp get() = applicationContext as LanovaApp
