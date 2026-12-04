package com.lanova.host.service

import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import com.lanova.host.server.NetworkRules
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import java.time.Instant
import com.lanova.host.lanova
import kotlinx.coroutines.launch

enum class ServerStatus { STOPPED, STARTING, RUNNING, STOPPING, ERROR }
enum class ServerError { PORT_IN_USE, FAILED }

data class ServerState(
    val status: ServerStatus = ServerStatus.STOPPED,
    val port: Int = DEFAULT_PORT,
    val startedAt: Instant? = null,
    val error: ServerError? = null,
    val lan: List<NetworkRules.LanAddress> = emptyList(),
)

const val DEFAULT_PORT = 7468
val PORT_RANGE = 1024..65535

/** Process-wide server state shared by the service, the notification and the native UI. */
object ServerController {
    private val _state = MutableStateFlow(ServerState())
    val state: StateFlow<ServerState> = _state

    internal fun update(fn: (ServerState) -> ServerState) = _state.update(fn)

    fun refreshAddresses() = _state.update { it.copy(lan = NetworkRules.lanIpv4()) }

    fun start(ctx: Context, port: Int) = withPort(ctx, port, ServerService.ACTION_START)

    fun stop(ctx: Context) {
        if (_state.value.status == ServerStatus.STOPPED || _state.value.status == ServerStatus.ERROR) return
        ctx.startService(Intent(ctx, ServerService::class.java).setAction(ServerService.ACTION_STOP))
    }

    fun restart(ctx: Context, port: Int) = withPort(ctx, port, ServerService.ACTION_RESTART)

    /** Saves the port, then starts the service (startForegroundService must come from the caller's context). */
    private fun withPort(ctx: Context, port: Int, action: String) {
        val app = ctx.lanova
        app.appScope.launch {
            runCatching { app.settings.update { it.copy(server = it.server.copy(port = port)) } }
            ContextCompat.startForegroundService(app, Intent(app, ServerService::class.java).setAction(action))
        }
    }
}


