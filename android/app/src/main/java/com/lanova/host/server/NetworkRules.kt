package com.lanova.host.server

import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.NetworkInterface

/**
 * LAN-only rules shared with the desktop host (desktop/internal/netinfo, server/middleware.go):
 * accept loopback, private and link-local sources; reach the server only by IP literal or localhost.
 * Pure JVM code so it is unit-tested without a device.
 */
object NetworkRules {
    private val ipv4Literal = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")
    private val ipv6Literal = Regex("""^[0-9a-fA-F:.%a-zA-Z]*:[0-9a-fA-F:.%a-zA-Z]*$""")

    /** Parses an IP literal without ever doing a DNS lookup; null for anything else. */
    fun parseLiteral(s: String): InetAddress? {
        val v = s.trim().removePrefix("[").removeSuffix("]")
        if (!ipv4Literal.matches(v) && !ipv6Literal.matches(v)) return null
        if (ipv4Literal.matches(v) && v.split('.').any { it.toInt() > 255 }) return null
        return runCatching { InetAddress.getByName(v) }.getOrNull()
    }

    fun isLocalNetwork(a: InetAddress): Boolean {
        if (a.isLoopbackAddress || a.isSiteLocalAddress || a.isLinkLocalAddress) return true
        // IPv6 unique local addresses fc00::/7 (Go's IsPrivate includes them).
        return a is Inet6Address && (a.address[0].toInt() and 0xfe) == 0xfc
    }

    /** Remote source address check (403 when false). */
    fun isAllowedSource(remote: String): Boolean {
        val ip = parseLiteral(remote) ?: return remote == "localhost"
        return isLocalNetwork(ip)
    }

    /** Strips brackets and a zone id, and turns IPv4-mapped IPv6 (`::ffff:a.b.c.d`) into plain IPv4. */
    fun normalizeIp(remote: String): String {
        val v = remote.trim().removePrefix("[").removeSuffix("]")
        val ip = parseLiteral(v.substringBefore('%')) ?: return v
        // InetAddress already returns an Inet4Address for IPv4-mapped literals.
        return if (ip is Inet4Address) ip.hostAddress!! else ip.hostAddress!!.substringBefore('%')
    }

    /** Every address on every interface (IPv4 and IPv6, up or not); empty if the OS refuses to list them. */
    fun allInterfaceAddresses(): List<InetAddress> = runCatching {
        NetworkInterface.getNetworkInterfaces()?.toList().orEmpty().flatMap { it.inetAddresses.toList() }
    }.getOrDefault(emptyList())

    /**
     * ServerInfo.client.isHost (docs/API.md): the TCP peer is loopback or one of this device's own
     * addresses, so the UI opened on the phone through its Wi-Fi or hotspot IP counts as the host.
     */
    fun isHostAddress(remote: String, own: () -> List<InetAddress> = ::allInterfaceAddresses): Boolean {
        if (remote == "localhost") return true
        val ip = parseLiteral(normalizeIp(remote)) ?: return false
        if (ip.isLoopbackAddress) return true
        return own().any { a -> a.address.contentEquals(ip.address) || (a is Inet6Address && isMapped(ip, a)) }
    }

    private fun isMapped(v4: InetAddress, a: Inet6Address): Boolean {
        val b = a.address
        return v4 is Inet4Address && (0..9).all { b[it].toInt() == 0 } && b[10].toInt() == -1 && b[11].toInt() == -1 &&
            b.copyOfRange(12, 16).contentEquals(v4.address)
    }

    /** Host header check against DNS rebinding (421 when false). `host` may include a port. */
    fun isAllowedHost(hostHeader: String?): Boolean {
        if (hostHeader.isNullOrBlank()) return false
        var h = hostHeader.trim().lowercase()
        h = if (h.startsWith("[")) h.substringBefore("]").removePrefix("[")
        else if (h.count { it == ':' } == 1) h.substringBefore(':') else h
        h = h.removeSuffix(".")
        if (h.isEmpty()) return false
        if (h == "localhost" || h.endsWith(".localhost")) return true
        return parseLiteral(h) != null
    }

    data class LanAddress(val iface: String, val ip: String)

    /** Every up, non-loopback IPv4 address in a local range (Wi-Fi, Ethernet, hotspot, USB tethering). */
    fun lanIpv4(): List<LanAddress> =
        runCatching { NetworkInterface.getNetworkInterfaces()?.toList().orEmpty() }.getOrDefault(emptyList())
            .filter { runCatching { it.isUp && !it.isLoopback }.getOrDefault(false) }
            .flatMap { i ->
                i.inetAddresses.toList().filterIsInstance<Inet4Address>()
                    .filter { isLocalNetwork(it) }
                    .map { LanAddress(i.name, it.hostAddress!!) }
            }
            .distinctBy { it.ip }
            .sortedWith(compareBy({ ifaceRank(it.iface) }, { it.ip }))

    enum class IfaceKind { WIFI, HOTSPOT, USB, ETHERNET, OTHER }

    /** Best-effort interface type from the Linux interface name. */
    fun ifaceKind(name: String): IfaceKind = when {
        name.startsWith("ap") || name.startsWith("swlan") || name.startsWith("softap") || name == "wlan1" -> IfaceKind.HOTSPOT
        name.startsWith("wlan") -> IfaceKind.WIFI
        name.startsWith("rndis") || name.startsWith("usb") || name.startsWith("ncm") -> IfaceKind.USB
        name.startsWith("eth") -> IfaceKind.ETHERNET
        else -> IfaceKind.OTHER
    }

    private fun ifaceRank(name: String) = ifaceKind(name).ordinal
}
