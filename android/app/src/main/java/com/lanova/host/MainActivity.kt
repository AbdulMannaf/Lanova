package com.lanova.host

import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.LaunchedEffect
import android.graphics.Color
import com.lanova.host.service.NoStorageGate
import com.lanova.host.service.ServerController
import com.lanova.host.service.ServerStatus
import com.lanova.host.service.StoragePrompt
import com.lanova.host.ui.LanovaTheme
import com.lanova.host.ui.MainScreen
import com.lanova.host.ui.NoStorageDialog
import com.lanova.host.ui.StorageGrantDialog
import kotlinx.coroutines.launch

/** AppCompatActivity so the per-app language (Settings › Language) applies on every Android version. */
class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleIntent(intent)
        // "Start server on launch" (default on): a fresh launch starts the server unless it already runs.
        if (savedInstanceState == null) startOnLaunch()
        setContent {
            val cfg by lanova.settings.state.collectAsState()
            val dark = when (cfg.ui.theme) {
                "light" -> false
                "dark" -> true
                else -> isSystemInDarkTheme()
            }
            // System bar icons follow the app's theme choice, not only the OS setting.
            LaunchedEffect(dark) {
                val style = if (dark) SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
                enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
            }
            LanovaTheme(dark = dark) {
                MainScreen()
                StorageGrantDialog()
                NoStorageDialog()
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    /** The storage notification opens the app with the volume to grant. */
    private fun handleIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(NoStorageGate.EXTRA_NO_STORAGE, false) == true) {
            intent.removeExtra(NoStorageGate.EXTRA_NO_STORAGE)
            if (!NoStorageGate.hasAnyAccess(this)) NoStorageGate.request() else NoStorageGate.clear(this)
            lanova.volumes.refreshAsync()
            return
        }
        val id = intent?.getStringExtra(StoragePrompt.EXTRA_VOLUME) ?: return
        intent.removeExtra(StoragePrompt.EXTRA_VOLUME)
        StoragePrompt.request(id)
        lanova.volumes.refreshAsync()
    }

    private fun startOnLaunch() {
        val app = lanova
        app.appScope.launch {
            val cfg = app.settings.load()
            val s = ServerController.state.value.status
            if (cfg.server.startOnLaunch && (s == ServerStatus.STOPPED || s == ServerStatus.ERROR)) {
                runOnUiThread { runCatching { NoStorageGate.start(this@MainActivity, cfg.server.port) } }
            }
        }
    }
}
