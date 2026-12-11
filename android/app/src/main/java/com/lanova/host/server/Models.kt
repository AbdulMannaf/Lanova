package com.lanova.host.server

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** JSON shapes from docs/API.md / web/indigo/src/types/index.ts (field-for-field, camelCase). */
@Serializable
data class ServerAddress(val label: String, val url: String, val kind: String)

@Serializable
data class ServerInfo(
    val hostName: String,
    val platform: String,
    val platformLabel: String,
    val status: String,
    val port: Int,
    val addresses: List<ServerAddress>,
    val version: String,
    val startedAt: String,
    val currentUser: CurrentUserJson? = null,
    val client: ClientInfo? = null,
    val webThemes: WebThemesInfo? = null,
    /** ServerInfo.shutdown: Android cannot power off without root, so always unavailable with nothing pending. */
    val shutdown: kotlinx.serialization.json.JsonObject = SHUTDOWN_UNAVAILABLE,
)

/** `{ available: false, pending: null }` (docs/API.md "Shutting down the host"); JsonNull is sent even without explicitNulls. */
val SHUTDOWN_UNAVAILABLE = kotlinx.serialization.json.JsonObject(
    mapOf("available" to kotlinx.serialization.json.JsonPrimitive(false), "pending" to kotlinx.serialization.json.JsonNull),
)

/** ServerInfo.webThemes: bundled theme ids (host default first, then alphabetical) and the host default. */
@Serializable
data class WebThemesInfo(val available: List<String>, val default: String)

/** ServerInfo.client: the TCP peer address and whether it is this device (docs/API.md). */
@Serializable
data class ClientInfo(val ip: String, val isHost: Boolean, val canReveal: Boolean = false)

@Serializable
data class Health(val status: String, val version: String)

@Serializable
data class ApiError(val message: String, val code: String? = null, val details: List<String>? = null)

internal val ApiJson = Json { explicitNulls = false; encodeDefaults = true }

/** Address list in the same order and labels as the desktop host (netinfo.go). */
fun serverAddresses(port: Int, lan: List<NetworkRules.LanAddress>): List<ServerAddress> =
    listOf(
        ServerAddress("Local", "http://localhost:$port", "localhost"),
        ServerAddress("Loopback", "http://127.0.0.1:$port", "localhost"),
    ) + lan.map { ServerAddress("Network", "http://${it.ip}:$port", "ipv4") }
