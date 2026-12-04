package com.lanova.host.service

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.lanova.host.MainActivity
import com.lanova.host.R
import com.lanova.host.lanova
import com.lanova.host.files.Act
import com.lanova.host.files.Actor
import com.lanova.host.log.AppLog
import com.lanova.host.server.LanovaServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.net.BindException
import java.time.Instant

/**
 * Foreground service that owns the Ktor server, so it keeps running while the app is in the
 * background. Type `specialUse` (API 34+): a LAN file server fits no predefined type, and
 * `dataSync` is time-limited on Android 15.
 */
class ServerService : Service() {
    companion object {
        const val ACTION_START = "com.lanova.host.START"
        const val ACTION_STOP = "com.lanova.host.STOP"
        const val ACTION_RESTART = "com.lanova.host.RESTART"
        private const val CHANNEL = "server"
        private const val NOTIFICATION_ID = 1
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lifecycle = Mutex()
    private var server: LanovaServer? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var notificationJob: Job? = null
    private var unwatchStorage: (() -> Unit)? = null

    private val hotspotReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            // The tethering interface appears shortly after the hotspot state changes.
            scope.launch { delay(1500); ServerController.refreshAddresses() }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        watchNetwork()
        unwatchStorage = lanova.volumes.watch()
        notificationJob = scope.launch {
            ServerController.state.collectLatest { s ->
                if (s.status == ServerStatus.RUNNING || s.status == ServerStatus.STARTING) {
                    getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, buildNotification(s))
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> scope.launch { lifecycle.withLock { stopServer() }; stopSelfNow() }
            ACTION_RESTART -> {
                enterForeground()
                scope.launch { lifecycle.withLock { stopServer(); startServer() } }
            }
            else -> { // ACTION_START, or null when the system restarts the service.
                enterForeground()
                scope.launch { lifecycle.withLock { if (server == null) startServer() } }
            }
        }
        return START_NOT_STICKY // After a kill the user restarts the server; it never comes back on its own.
    }

    private fun enterForeground() {
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(ServerController.state.value), type)
    }

    private fun startServer() {
        val cfg = lanova.settings.current
        val port = cfg.server.port
        ServerController.refreshAddresses()
        ServerController.update { it.copy(status = ServerStatus.STARTING, port = port, error = null) }
        lanova.auth.let { a -> kotlinx.coroutines.runBlocking { a.seed() } }
        val s = LanovaServer(AndroidHostEnvironment(this, port), lanova.auth, lanova.host, port)
        try {
            s.start()
            server = s
            acquireWifiLock()
            ServerController.update { it.copy(status = ServerStatus.RUNNING, startedAt = Instant.now()) }
            AppLog.i("Server started on port $port")
            kotlinx.coroutines.runBlocking { lanova.host.log.record(Act.SERVER_START, Actor(null, "system", "", ""), "Server started on port $port") }
            if (cfg.server.autoOpenBrowser) {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse("http://localhost:$port")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
        } catch (t: Throwable) {
            runCatching { s.stop() }
            val inUse = generateSequence(t) { it.cause }.any { it is BindException }
            AppLog.e(if (inUse) "Port $port is already in use" else "Server failed to start", if (inUse) null else t)
            ServerController.update {
                it.copy(status = ServerStatus.ERROR, startedAt = null, error = if (inUse) ServerError.PORT_IN_USE else ServerError.FAILED)
            }
            stopSelfNow()
        }
    }

    private fun stopServer() {
        val s = server ?: return
        ServerController.update { it.copy(status = ServerStatus.STOPPING) }
        runCatching { s.stop() }
        server = null
        releaseWifiLock()
        AppLog.i("Server stopped")
        kotlinx.coroutines.runBlocking { lanova.host.log.record(Act.SERVER_STOP, Actor(null, "system", "", ""), "Server stopped") }
        ServerController.update { it.copy(status = ServerStatus.STOPPED, startedAt = null) }
    }

    private fun stopSelfNow() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        runCatching { stopServer() }
        networkCallback?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
        runCatching { unregisterReceiver(hotspotReceiver) }
        notificationJob?.cancel()
        unwatchStorage?.invoke()
        scope.cancel()
        super.onDestroy()
    }

    // ── Network changes: keep the address list (UI, notification, /api/server) current ──
    private fun watchNetwork() {
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = ServerController.refreshAddresses()
            override fun onLost(network: Network) = ServerController.refreshAddresses()
            override fun onLinkPropertiesChanged(network: Network, lp: LinkProperties) = ServerController.refreshAddresses()
        }
        getSystemService(ConnectivityManager::class.java).registerNetworkCallback(NetworkRequest.Builder().build(), cb)
        networkCallback = cb
        ContextCompat.registerReceiver(
            this, hotspotReceiver, IntentFilter("android.net.wifi.WIFI_AP_STATE_CHANGED"), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireWifiLock() {
        val wm = applicationContext.getSystemService(WifiManager::class.java) ?: return
        @Suppress("DEPRECATION")
        val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
        wifiLock = wm.createWifiLock(mode, "lanova:server").apply { setReferenceCounted(false); acquire() }
    }

    private fun releaseWifiLock() {
        wifiLock?.takeIf { it.isHeld }?.release()
        wifiLock = null
    }

    // ── Notification ──
    private fun createChannel() {
        val ch = NotificationChannel(CHANNEL, getString(R.string.notification_channel), NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }

    private fun buildNotification(s: ServerState): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, ServerService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = when {
            s.status != ServerStatus.RUNNING -> getString(R.string.notification_starting)
            s.lan.isNotEmpty() -> getString(R.string.notification_running, "http://${s.lan.first().ip}:${s.port}")
            else -> getString(R.string.notification_runningLocal, "http://localhost:${s.port}")
        }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_lanova)
            .setContentTitle(getString(R.string.notification_title))
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, getString(R.string.notification_stop), stop)
            .build()
    }
}
