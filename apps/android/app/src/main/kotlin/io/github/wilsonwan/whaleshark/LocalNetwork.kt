package io.github.wilsonwan.whaleshark

import android.net.InetAddresses
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import java.net.Inet4Address

internal fun Address.isLan(): Boolean {
    val name = host.lowercase().removeSuffix(".")
    if (name.endsWith(".local")) return true
    if (':' in name) {
        val literal =
            try {
                InetAddresses.parseNumericAddress(name.substringBefore('%'))
            } catch (_: IllegalArgumentException) {
                return false
            }
        if (literal is Inet4Address) return literal.isSiteLocalAddress || literal.isLinkLocalAddress
        if (name.startsWith("fd7a:115c:a1e0:")) return false
        val first = name.substringBefore(':').toIntOrNull(16) ?: return false
        return first in 0xfc00..0xfdff || first in 0xfe80..0xfebf
    }
    val parts = name.split('.')
    if (parts.size != 4 || parts.any { it.length !in 1..3 || it.toIntOrNull() !in 0..255 })
        return false
    val (a, b) = parts.map(String::toInt)
    return a == 10 || a == 172 && b in 16..31 || a == 192 && b == 168 || a == 169 && b == 254
}

internal const val LAN_ASKED =
    "Android first asks about nearby devices. Press Allow, or this phone cannot reach a computer on your network."

internal fun List<Address>.needPermission(sdk: Int, allowed: Boolean) =
    sdk >= 37 && !allowed && any(Address::isLan)

internal fun MachineEntry.needsPermission(sdk: Int, allowed: Boolean) =
    addresses.needPermission(sdk, allowed)

internal fun MachineEntry.reachable(sdk: Int, allowed: Boolean): MachineEntry? {
    if (!needsPermission(sdk, allowed)) return this
    val usable = addresses.filterNot(Address::isLan)
    return if (usable.isEmpty()) null else copy(addresses = usable)
}
