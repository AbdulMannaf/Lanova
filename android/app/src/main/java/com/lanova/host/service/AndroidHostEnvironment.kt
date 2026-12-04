package com.lanova.host.service

import android.content.Context
import android.os.Build
import android.provider.Settings
import com.lanova.host.BuildConfig
import com.lanova.host.lanova
import com.lanova.host.server.HostEnvironment
import com.lanova.host.server.ServerAddress
import com.lanova.host.server.serverAddresses
import java.io.FileNotFoundException
import java.time.Instant
import java.time.temporal.ChronoUnit

class AndroidHostEnvironment(ctx: Context, private val port: Int) : HostEnvironment {
    private val app = ctx.applicationContext

    override val version: String = BuildConfig.APP_VERSION

    override val hostName: String =
        Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() }
            ?: "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"

    override val platformLabel: String = "Android ${Build.VERSION.RELEASE}"

    override fun startedAt(): String =
        (ServerController.state.value.startedAt ?: Instant.now()).truncatedTo(ChronoUnit.SECONDS).toString()

    override fun addresses(): List<ServerAddress> = serverAddresses(port, ServerController.state.value.lan.filter { servesInterface(it.iface) })

    private fun servesInterface(name: String): Boolean {
        val only = app.lanova.settings.current.server.bindInterfaces
        return only.isEmpty() || name in only
    }

    /** Requests must arrive on loopback or on a selected interface (Settings › Interfaces). */
    override fun allowsLocalAddress(ip: String): Boolean {
        val only = app.lanova.settings.current.server.bindInterfaces
        if (only.isEmpty()) return true
        val a = com.lanova.host.server.NetworkRules.parseLiteral(ip) ?: return false
        if (a.isLoopbackAddress) return true
        return runCatching { java.net.NetworkInterface.getByInetAddress(a)?.name in only }.getOrDefault(false)
    }

    override fun maxUploadBytes(): Long? = app.lanova.settings.current.transfers.maxUploadSizeGB.takeIf { it > 0 }?.let { it * 1024L * 1024 * 1024 }

    /** Bundled themes never change at runtime, so they are listed once. */
    private val bundledThemes: List<String> by lazy { bundledWebThemes(app) }
    override fun webThemes(): List<String> = bundledThemes
    override fun webTheme(): String = app.lanova.settings.current.ui.webTheme

    override fun webAsset(path: String): ByteArray? = try {
        app.assets.open("webui/$path").use { it.readBytes() }
    } catch (_: FileNotFoundException) {
        null
    }
}

/** Theme ids bundled at `assets/webui/<id>/index.html` (build.gradle.kts bundleWebUi), sorted. */
fun bundledWebThemes(ctx: Context): List<String> {
    val assets = ctx.applicationContext.assets
    return (assets.list("webui") ?: emptyArray()).filter { id ->
        com.lanova.host.config.WebThemes.isValidId(id) && (assets.list("webui/$id")?.contains("index.html") == true)
    }.sorted()
}
