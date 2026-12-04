package com.lanova.host.config

import android.content.Context
import com.lanova.host.data.LanovaDatabase
import com.lanova.host.data.SettingEntity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Host settings, shaped like the desktop host's lanova.json sections (desktop/internal/config) where
 * they overlap. Android binds by interface name (Wi-Fi/hotspot addresses change with DHCP).
 */
@Serializable
data class HostConfig(
    val configVersion: Int = 1,
    val server: ServerConfig = ServerConfig(),
    val tasks: TasksConfig = TasksConfig(),
    val transfers: TransfersConfig = TransfersConfig(),
    val logging: LoggingConfig = LoggingConfig(),
    val trash: TrashConfig = TrashConfig(),
    val ui: UiConfig = UiConfig(),
) {
    /** Every problem at once, as stable keys (android.json settings.errors.<key>). */
    fun problems(): List<String> = buildList {
        if (server.port !in 1024..65535) add("port")
        if (server.bindInterfaces.any { !Regex("^[A-Za-z0-9_.:-]{1,32}$").matches(it) }) add("interfaces")
        if (tasks.maxConcurrent !in 1..8) add("maxConcurrent")
        if (transfers.maxUploadSizeGB !in 0..10_000) add("maxUpload")
        if (logging.level !in setOf("debug", "info", "warn", "error")) add("logLevel")
        if (logging.maxAgeDays !in 1..365) add("logAge")
        if (ui.theme !in setOf("system", "light", "dark")) add("theme")
        if (!WebThemes.isValidId(ui.webTheme)) add("webTheme")
    }
}

@Serializable
data class ServerConfig(
    val port: Int = 7468,
    /** Interfaces to serve on ("wlan0", "ap0", …). Empty = every LAN interface. Loopback is always served. */
    val bindInterfaces: List<String> = emptyList(),
    /** Off by default on Android (brief §4). */
    val autoOpenBrowser: Boolean = false,
    /** Start the server after the device boots (and is unlocked). Off by default. */
    val startOnBoot: Boolean = false,
    /** Start the server whenever the app UI opens. On by default; configs without the key get it. */
    val startOnLaunch: Boolean = true,
)

/**
 * Mirror of [ServerConfig.startOnBoot] in a tiny file, so the boot receiver decides synchronously inside
 * onReceive (while Android still allows starting a foreground service) without opening the database.
 * Not a setting of its own: [HostSettings] rewrites it whenever the config is loaded or saved.
 */
object BootFlag {
    private fun file(ctx: Context) = java.io.File(ctx.noBackupFilesDir, "start-on-boot")
    fun write(ctx: Context, on: Boolean) { runCatching { file(ctx).writeText(if (on) "1" else "0") } }
    /** null when never written (first boot after an update from a build without the flag). */
    fun read(ctx: Context): Boolean? = runCatching { file(ctx).let { f -> if (f.isFile) f.readText().trim() == "1" else null } }.getOrNull()
}

/** Stored for parity with the desktop host; used by the background task queue once the contract defines it. */
@Serializable data class TasksConfig(val maxConcurrent: Int = 2)

@Serializable data class TransfersConfig(val maxUploadSizeGB: Int = 0) // 0 = unlimited

@Serializable
data class LoggingConfig(val level: String = "info", val maxSizeMB: Int = 2, val maxBackups: Int = 5, val maxAgeDays: Int = 30)

/** "app" = app-managed trash (the only method implemented); kept as a setting so others can be added. */
@Serializable data class TrashConfig(val method: String = "app")

/**
 * [theme] is the native app's light/dark mode. [webTheme] is the web interface theme the server serves
 * (a bundled `assets/webui/<id>/` folder); an id that is not bundled falls back to [WebThemes.DEFAULT].
 */
@Serializable
data class UiConfig(val language: String = "system", val theme: String = "system", val webTheme: String = WebThemes.DEFAULT)

/** Web interface themes: each is a complete web UI build bundled at `assets/webui/<id>/`. */
object WebThemes {
    const val DEFAULT = "aurora"
    const val FALLBACK = "indigo"
    /** Browser cookie carrying a per-browser theme override. */
    const val COOKIE = "lanova_theme"
    private val ID = Regex("^[a-z0-9][a-z0-9-]{0,31}$")
    fun isValidId(id: String) = ID.matches(id)
    /** The host default: [configured] if bundled, else aurora, else indigo, else the first bundled theme. */
    fun resolve(configured: String, bundled: Collection<String>): String = when {
        isValidId(configured) && configured in bundled -> configured
        DEFAULT in bundled -> DEFAULT
        FALLBACK in bundled -> FALLBACK
        else -> bundled.firstOrNull() ?: DEFAULT
    }
    /** The theme for one request: a valid, bundled [cookie] override wins over [hostDefault]. */
    fun active(cookie: String?, hostDefault: String, bundled: Collection<String>): String =
        if (cookie != null && isValidId(cookie) && cookie in bundled) cookie else hostDefault
    /** Ids for `ServerInfo.webThemes.available`: the host default first, then alphabetical. */
    fun available(hostDefault: String, bundled: Collection<String>): List<String> =
        (listOf(hostDefault).filter { it in bundled }) + bundled.filter { it != hostDefault }.distinct().sorted()
    /** Lookup order for a static file: the selected theme, then every other bundled theme. */
    fun searchOrder(selected: String, bundled: Collection<String>): List<String> =
        listOf(selected) + bundled.filter { it != selected }.sorted()
}

class InvalidConfigException(val problems: List<String>) : IllegalArgumentException(problems.joinToString())

/** Room-backed settings with a live [state]; updates are validated and atomic. */
class HostSettings(private val ctx: Context, private val db: LanovaDatabase) {
    // ignoreUnknownKeys: documents saved by older builds (e.g. the removed "updates" section) stay readable.
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val lock = Mutex()
    private val _state = MutableStateFlow(HostConfig())
    val state: StateFlow<HostConfig> = _state
    @Volatile private var loaded = false

    val current: HostConfig get() {
        if (!loaded) runBlocking { load() }
        return _state.value
    }

    suspend fun load(): HostConfig = withContext(Dispatchers.IO) {
        lock.withLock {
            if (loaded) return@withLock _state.value
            val stored = db.settings().get(KEY)?.let { runCatching { json.decodeFromString(HostConfig.serializer(), it) }.getOrNull() }
            val cfg = stored ?: migrateFromPrefs()
            if (stored == null) db.settings().put(SettingEntity(KEY, json.encodeToString(HostConfig.serializer(), cfg)))
            _state.value = cfg
            loaded = true
            BootFlag.write(ctx, cfg.server.startOnBoot)
            cfg
        }
    }

    /** Stage 2–6 kept the port in SharedPreferences; carry it over once. */
    private fun migrateFromPrefs(): HostConfig {
        val p = ctx.getSharedPreferences("host", Context.MODE_PRIVATE)
        val port = p.getInt("port", 7468).takeIf { it in 1024..65535 } ?: 7468
        return HostConfig(server = ServerConfig(port = port))
    }

    suspend fun update(fn: (HostConfig) -> HostConfig): HostConfig = withContext(Dispatchers.IO) {
        load()
        lock.withLock {
            val next = fn(_state.value)
            val problems = next.problems()
            if (problems.isNotEmpty()) throw InvalidConfigException(problems)
            db.settings().put(SettingEntity(KEY, json.encodeToString(HostConfig.serializer(), next)))
            _state.value = next
            BootFlag.write(ctx, next.server.startOnBoot)
            next
        }
    }

    fun encode(c: HostConfig): String = json.encodeToString(HostConfig.serializer(), c)
    fun decode(s: String): HostConfig = json.decodeFromString(HostConfig.serializer(), s)

    /** Re-reads the stored document (after a restore). */
    suspend fun reload(): HostConfig {
        lock.withLock { loaded = false }
        return load()
    }

    companion object { const val KEY = "config" }
}
