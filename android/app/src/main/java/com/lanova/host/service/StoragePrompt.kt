package com.lanova.host.service

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.lanova.host.MainActivity
import com.lanova.host.R
import com.lanova.host.server.ServerEvent
import com.lanova.host.storage.StorageChange
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Asks for access when a removable volume is mounted that Lanova cannot open yet: a notification (tap opens
 * the app) plus [pending], which the open app shows as a dialog that launches the system folder picker
 * for that volume. Volumes that are already readable (full flavor with All files access) never prompt.
 */
object StoragePrompt {
    const val EXTRA_VOLUME = "com.lanova.host.GRANT_VOLUME"
    private const val CHANNEL = "storage"
    private const val NOTIFICATION_ID = 2

    private val _pending = MutableStateFlow<String?>(null)
    /** Registry id ("sd-…") of the volume waiting for a grant, or null. */
    val pending: StateFlow<String?> = _pending

    fun onChange(ctx: Context, ch: StorageChange) {
        val physical = ch.removable && ch.volumeId.startsWith("sd-")
        if (!physical) return
        when (ch.change) {
            ServerEvent.MOUNTED -> if (!ch.access) { _pending.value = ch.volumeId; notify(ctx, ch.volumeId, ch.name) } else clear(ctx, ch.volumeId)
            ServerEvent.EJECTED, ServerEvent.GRANTED -> clear(ctx, ch.volumeId)
        }
    }

    /** Opened from the notification. */
    fun request(volumeId: String) { _pending.value = volumeId }

    fun clear(ctx: Context, volumeId: String? = null) {
        if (volumeId == null || _pending.value == volumeId) _pending.value = null
        ctx.getSystemService(NotificationManager::class.java)?.cancel(NOTIFICATION_ID)
    }

    private fun notify(ctx: Context, volumeId: String, name: String) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, ctx.getString(R.string.storagePrompt_channel), NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(
            ctx, 2,
            Intent(ctx, MainActivity::class.java).putExtra(EXTRA_VOLUME, volumeId).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_lanova)
            .setContentTitle(ctx.getString(R.string.storagePrompt_notificationTitle, name))
            .setContentText(ctx.getString(R.string.storagePrompt_notificationText))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(NOTIFICATION_ID, n) }
    }
}
