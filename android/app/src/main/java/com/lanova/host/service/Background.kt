package com.lanova.host.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.lanova.host.config.BootFlag
import com.lanova.host.lanova
import com.lanova.host.log.AppLog
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit

/**
 * Starts the server after boot or an app update, only when "Start on boot" is on (default off).
 *
 * The foreground service is started synchronously inside onReceive: Android 12+ only allows a background
 * foreground-service start while the boot broadcast's short exemption lasts. The earlier version first
 * opened the Room database on a coroutine (goAsync) and started the service afterwards, which on a busy
 * boot ran past the exemption, so Android threw ForegroundServiceStartNotAllowedException and the server
 * silently stayed off. The flag is now read from [BootFlag]; the database is only used when the flag was
 * never written (first boot after updating from a build without it).
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action !in ACTIONS) return
        when (BootFlag.read(ctx)) {
            true -> start(ctx, intent.action)
            false -> {}
            null -> {
                val pending = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        if (ctx.lanova.settings.load().server.startOnBoot) start(ctx, intent.action)
                    } finally {
                        pending.finish()
                    }
                }
            }
        }
    }

    private fun start(ctx: Context, action: String?) {
        AppLog.i("Starting the server after ${action?.substringAfterLast('.')}")
        try {
            ContextCompat.startForegroundService(ctx, Intent(ctx, ServerService::class.java).setAction(ServerService.ACTION_START))
            // No UI at boot: only a notification when no storage is accessible (after the start, never before it).
            NoStorageGate.notifyIfNoAccess(ctx)
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException (Android 12+) when the system gives no start exemption.
            AppLog.w("Android did not allow starting the server in the background; open Lanova to start it", e)
        }
    }

    companion object {
        /** QUICKBOOT_POWERON: some vendors' fast boot sends only this instead of BOOT_COMPLETED. */
        private val ACTIONS = setOf(
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED,
            "android.intent.action.QUICKBOOT_POWERON", "com.htc.intent.action.QUICKBOOT_POWERON",
        )
    }
}

/**
 * Deferrable maintenance only (WorkManager, brief §3): log retention, ended sessions, old activity.
 * The server and file operations never run here.
 */
class MaintenanceWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext.lanova
        val cfg = app.settings.load()
        AppLog.prune(cfg.logging.maxAgeDays)
        app.auth.purgeSessions()
        app.db.history().purgeActivity(System.currentTimeMillis() - 365L * 24 * 60 * 60 * 1000)
        AppLog.d("Maintenance done")
        return Result.success()
    }

    companion object {
        fun schedule(ctx: Context) {
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(
                "lanova-maintenance", ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<MaintenanceWorker>(1, TimeUnit.DAYS).build(),
            )
        }
    }
}
