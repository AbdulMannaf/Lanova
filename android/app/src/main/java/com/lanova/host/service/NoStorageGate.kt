package com.lanova.host.service

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Environment
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.lanova.host.MainActivity
import com.lanova.host.R
import com.lanova.host.storage.VolumeRegistry
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Warns before a server start from the app UI (start button, start on launch) when Lanova has access to no
 * storage at all: no All files access (full flavor) and no SAF grant. Browsers would then see nothing.
 * The open app shows [pending] as a dialog (ui/NoStorageDialog). Boot starts have no UI: they post a
 * notification instead, which opens that dialog.
 */
object NoStorageGate {
    const val EXTRA_NO_STORAGE = "com.lanova.host.NO_STORAGE"
    private const val CHANNEL = "storage"
    private const val NOTIFICATION_ID = 3

    /** A start waiting for the user's choice; [port] null = the server already runs (opened from the notification). */
    data class Pending(val port: Int?)

    private val _pending = MutableStateFlow<Pending?>(null)
    val pending: StateFlow<Pending?> = _pending

    /** True when Lanova can open at least one location (cheap: no storage scan). */
    fun hasAnyAccess(ctx: Context): Boolean {
        if (ctx.contentResolver.persistedUriPermissions.isNotEmpty()) return true
        if (!VolumeRegistry.isFullFlavor) return false
        return if (Build.VERSION.SDK_INT >= 30) Environment.isExternalStorageManager()
        else ContextCompat.checkSelfPermission(ctx, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
    }

    /** Starts the server from the UI, or asks first when no storage is accessible. */
    fun start(ctx: Context, port: Int) {
        if (hasAnyAccess(ctx)) ServerController.start(ctx, port) else _pending.value = Pending(port)
    }

    /** Opened from the notification while the server runs. */
    fun request() { if (_pending.value == null) _pending.value = Pending(null) }

    fun clear(ctx: Context) {
        _pending.value = null
        ctx.getSystemService(NotificationManager::class.java)?.cancel(NOTIFICATION_ID)
    }

    /** After a boot start (no UI): a notification when nothing is accessible. Never blocks the start. */
    fun notifyIfNoAccess(ctx: Context) {
        if (runCatching { hasAnyAccess(ctx) }.getOrDefault(true)) return
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, ctx.getString(R.string.storagePrompt_channel), NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(
            ctx, 3,
            Intent(ctx, MainActivity::class.java).putExtra(EXTRA_NO_STORAGE, true).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_lanova)
            .setContentTitle(ctx.getString(R.string.noStorage_notificationTitle))
            .setContentText(ctx.getString(R.string.noStorage_notificationText))
            .setStyle(NotificationCompat.BigTextStyle().bigText(ctx.getString(R.string.noStorage_notificationText)))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(NOTIFICATION_ID, n) }
    }
}
