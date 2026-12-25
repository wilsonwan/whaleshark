package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import java.net.InetAddress
import java.net.NetworkInterface

/** The most addresses that are kept besides those the person gave. */
internal const val MAX_LEARNED = 8

enum class WayKind {
    Local,
    Tailscale,
}

/** One way to a computer, for a person to see. */
data class Way(
    val address: Address,
    /** Null for a host that is on neither network, which a person knows by its name. */
    val kind: WayKind?,
    /** The server told it. The person did not give it. */
    val isLearned: Boolean = false,
)

private const val OCTET = "(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])"
private val ipv4 = Regex("$OCTET(\\.$OCTET){3}")

/** Null for a name, so nothing is looked up. */
private fun literal(host: String): InetAddress? =
    if ('%' in host || ':' !in host && !ipv4.matches(host)) null
    else
        try {
            InetAddress.getByName(host)
        } catch (_: IOException) {
            null
        }

private fun InetAddress.isPrivate(): Boolean {
    val isUniqueLocal = address.size == 16 && address[0].toInt() and 0xfe == 0xfc
    return isUniqueLocal || address.size == 4 && isSiteLocalAddress
}

fun wayKind(host: String): WayKind? =
    when {
        isTailnetHost(host) -> WayKind.Tailscale
        host.lowercase().removeSuffix(".").endsWith(".local") -> WayKind.Local
        literal(host)?.isPrivate() == true -> WayKind.Local
        else -> null
    }

private fun ownAddresses(): Set<InetAddress> =
    try {
        NetworkInterface.getNetworkInterfaces()
            .asSequence()
            .flatMap { it.inetAddresses.asSequence() }
            .map { InetAddress.getByAddress(it.address) }
            .toSet()
    } catch (_: IOException) {
        emptySet()
    }

/**
 * Whether an address that a server told may be used: a private or a Tailscale one, written as
 * numbers, that is not one of [own].
 */
fun leadsElsewhere(address: Address): Boolean = leadsElsewhere(address, ::ownAddresses)

internal fun leadsElsewhere(address: Address, own: () -> Set<InetAddress>) =
    literal(address.host)?.let {
        (it.isPrivate() || isTailnetHost(it.hostAddress.orEmpty())) && it !in own()
    } ?: false

internal fun Address.same(other: Address) =
    port == other.port && host.equals(other.host, ignoreCase = true)

/**
 * The addresses to keep after a server told [told]. A kind of which it tells none keeps those of
 * [before], as the server does not know them all the time.
 */
internal fun keptWays(told: List<Address>, before: List<Address>): List<Address> {
    val kinds = told.map { wayKind(it.host) }.toSet()
    return (told + before.filter { wayKind(it.host) !in kinds }).distinct().take(MAX_LEARNED)
}
