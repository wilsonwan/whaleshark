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
fun isTailnetHost(host: String): Boolean {
    val lowered = host.lowercase(Locale.ROOT)
    if (lowered.removeSuffix(".").endsWith(TAILNET_NAME_END)) return true
    if (lowered.startsWith(TAILNET_IPV6_START)) return true
    val octets = ipv4.matchEntire(lowered)?.groupValues?.drop(1)?.map { it.toInt() } ?: return false
    return octets.all { it <= 255 } && octets[0] == 100 && octets[1] in 64..127
}

/** Whether this phone can reach that address at all, as far as it knows. */
private fun Address.isWithinReach(vpn: Vpn) = !isTailnetHost(host) || vpn.active()

/**
 * Nothing answers there: neither a server nor a refusal. A computer itself answers for its name
 * under `local`.
 */
private val AttachResult.Unreachable.isSilent
    get() =
        kind == UnreachableKind.TimeOut ||
            kind == UnreachableKind.NoRoute ||
            kind == UnreachableKind.Dns && address.host.endsWith(".local", ignoreCase = true)

/** Whether these failures, one for each address, are what a computer that is off leaves behind. */
internal fun List<AttachResult.Unreachable>.looksOff(vpn: Vpn) =
    none { it.kind == UnreachableKind.Refused } &&
        any { it.isSilent && it.address.isWithinReach(vpn) }

internal fun unreachableMessage(failure: AttachResult.Unreachable, vpn: Vpn): String {
    val mayBeTailnet = failure.isSilent || failure.kind == UnreachableKind.Unreachable
    if (!mayBeTailnet || failure.address.isWithinReach(vpn)) return failure.message
    return failure.message.take(MAX_MESSAGE_LENGTH - TAILNET_HINT.length) + TAILNET_HINT
}
