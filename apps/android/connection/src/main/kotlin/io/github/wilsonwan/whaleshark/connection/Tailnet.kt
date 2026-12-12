package io.github.wilsonwan.whaleshark.connection

import java.util.Locale

private const val TAILNET_HINT = " Tailscale looks off on this phone."
private const val TAILNET_IPV6_START = "fd7a:115c:a1e0:"
private const val TAILNET_NAME_END = ".ts.net"
private val ipv4 = Regex("""(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})""")

/**
 * True for an IPv4 literal in `100.64.0.0/10`, an IPv6 literal in `fd7a:115c:a1e0::/48` and a name
 * under `ts.net`. Nothing is looked up.
 */
internal fun isTailnetHost(host: String): Boolean {
    val lowered = host.lowercase(Locale.ROOT)
    if (lowered.removeSuffix(".").endsWith(TAILNET_NAME_END)) return true
    if (lowered.startsWith(TAILNET_IPV6_START)) return true
    val octets = ipv4.matchEntire(lowered)?.groupValues?.drop(1)?.map { it.toInt() } ?: return false
    return octets.all { it <= 255 } && octets[0] == 100 && octets[1] in 64..127
}

/**
 * [AttachResult.Unreachable.message] with a hint when the phone's tailnet looks off, together at
 * most [MAX_MESSAGE_LENGTH] characters.
 */
internal fun unreachableMessage(failure: AttachResult.Unreachable, vpn: Vpn): String {
    val mayBeTailnet =
        failure.kind == UnreachableKind.TimeOut || failure.kind == UnreachableKind.Unreachable
    if (!mayBeTailnet || !isTailnetHost(failure.address.host) || vpn.active()) {
        return failure.message
    }
    return failure.message.take(MAX_MESSAGE_LENGTH - TAILNET_HINT.length) + TAILNET_HINT
}
