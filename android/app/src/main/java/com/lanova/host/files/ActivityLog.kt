package com.lanova.host.files

import com.lanova.host.data.ActivityEntity
import com.lanova.host.data.HistoryDao
import com.lanova.host.storage.Location
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/** Activity type ids, identical to the desktop host (desktop/internal/activity). */
object Act {
    const val UPLOAD = "file.upload"
    const val DOWNLOAD = "file.download"
    const val RENAME = "file.rename"
    const val MOVE = "file.move"
    const val COPY = "file.copy"
    const val CREATE = "file.create_folder"
    const val TRASH = "file.delete"
    const val DELETE = "file.delete_permanent"
    const val RESTORE = "file.restore"
    const val EDIT = "file.edit"
    const val LOGIN = "auth.login"
    const val LOGOUT = "auth.logout"
    const val LOGIN_FAILED = "auth.failed"
    const val DEVICE = "device.change"
    const val SERVER_START = "server.start"
    const val SERVER_STOP = "server.stop"
    const val CONFIG = "config.change"
}

/** Who did something, from where. */
data class Actor(val userId: Long?, val name: String, val ip: String, val device: String)

/** Records history. Keys that could carry secrets are dropped (desktop logs.IsSensitive). */
class ActivityLog(private val dao: HistoryDao, private val clock: () -> Long = System::currentTimeMillis) {
    private val sensitive = Regex("pass|token|secret|csrf|cookie|auth", RegexOption.IGNORE_CASE)

    suspend fun record(type: String, actor: Actor, message: String = "", item: Location? = null, isDir: Boolean = false, details: Map<String, Any?> = emptyMap()) {
        val clean = details.filterKeys { !sensitive.containsMatchIn(it) }.mapValues { (_, v) -> v.toJson() }.toMutableMap()
        if (actor.device.isNotEmpty()) clean["device"] = JsonPrimitive(actor.device)
        runCatching {
            dao.insertActivity(
                ActivityEntity(
                    at = clock(), type = type, userId = actor.userId, actor = actor.name, message = message,
                    details = JsonObject(clean).toString(), itemPath = item?.let { "${it.volumeId}:${it.rel}" } ?: "",
                    itemIsDir = isDir, ip = actor.ip,
                ),
            )
        }
    }

    private fun Any?.toJson(): JsonElement = when (this) {
        null -> kotlinx.serialization.json.JsonNull
        is JsonElement -> this
        is Boolean -> JsonPrimitive(this)
        is Number -> JsonPrimitive(this)
        else -> JsonPrimitive(toString())
    }

    companion object {
        fun details(e: ActivityEntity): Map<String, JsonElement> = runCatching { kotlinx.serialization.json.Json.parseToJsonElement(e.details).jsonObject.toMap() }.getOrDefault(emptyMap())
        fun location(e: ActivityEntity): Location? = e.itemPath.takeIf { ':' in it }?.let { Location(it.substringBefore(':'), it.substringAfter(':')) }
    }
}

/** "Chrome on Windows" style labels (desktop api.describeUA). */
fun describeUA(ua: String): String {
    val browser = when {
        "Edg/" in ua -> "Edge"
        "OPR/" in ua -> "Opera"
        "Firefox/" in ua -> "Firefox"
        "SamsungBrowser/" in ua -> "Samsung Internet"
        "Chrome/" in ua -> "Chrome"
        "Safari/" in ua -> "Safari"
        else -> "Browser"
    }
    val os = osFamily(ua).takeIf { ua.isNotEmpty() }?.let(::osLabel)
    return if (os == null) browser else "$browser on $os"
}

fun osFamily(ua: String): String = when {
    "Android" in ua -> "android"
    "iPhone" in ua || "iPad" in ua -> "ios"
    "Windows" in ua -> "windows"
    "Mac OS X" in ua -> "macos"
    else -> "linux"
}

fun osLabel(f: String) = mapOf("android" to "Android", "ios" to "iOS", "windows" to "Windows", "macos" to "macOS", "linux" to "Linux")[f] ?: "Linux"
