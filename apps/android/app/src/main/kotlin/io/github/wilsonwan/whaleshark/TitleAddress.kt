package io.github.wilsonwan.whaleshark

import java.net.IDN
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI
import java.net.URLDecoder

private val scheme = Regex("^https?://", RegexOption.IGNORE_CASE)
private val forbiddenHost = Regex("[\\s\\p{Cc}#%/:<>?@\\[\\]\\\\^|]")

internal fun validTitleAddress(address: String): Boolean {
    if (
        address.length > 2048 ||
            address.any { it.isWhitespace() || it.isISOControl() || it in "\\?#\uFEFF" }
    )
        return false
    val prefix = scheme.find(address)?.value ?: return false
    val authority = address.substring(prefix.length).substringBefore('/')
    if (authority.isEmpty() || '@' in authority) return false
    val https = prefix.equals("https://", true)
    val port =
        authority.substringAfterLast(':', "").takeUnless { authority.endsWith(']') }.orEmpty()
    if (port.isNotEmpty() && (port.any { it !in '0'..'9' } || port.toIntOrNull() !in 0..65535))
        return false
    if (authority.startsWith('[')) {
        if ('%' in authority) return false
        val host = runCatching { URI("https://$authority").host }.getOrNull() ?: return false
        if (!host.startsWith('[') || !host.endsWith(']')) return false
        val ip = runCatching { InetAddress.getByName(host) }.getOrNull() ?: return false
        return https || (ip is Inet6Address && ip.isLoopbackAddress)
    }
    val encoded = authority.substringBeforeLast(':')
    val host =
        try {
            IDN.toASCII(URLDecoder.decode(encoded.replace("+", "%2B"), "UTF-8"))
        } catch (_: IllegalArgumentException) {
            return false
        }
    if (host.isEmpty() || forbiddenHost.containsMatchIn(host)) return false
    if (host.equals("localhost", true)) return true
    val parts = host.removeSuffix(".").split('.')
    val last = parts.last()
    if (
        last.isEmpty() ||
            !(last.all { it in '0'..'9' } ||
                last.startsWith("0x", true) && last.drop(2).all { it.digitToIntOrNull(16) != null })
    )
        return https
    if (parts.size > 4) return false
    var number = 0L
    for ((index, part) in parts.withIndex()) {
        val value =
            when {
                part.startsWith("0x", true) -> part.drop(2).ifEmpty { "0" }.toLongOrNull(16)
                part.startsWith('0') -> part.toLongOrNull(8)
                else -> part.toLongOrNull()
            } ?: return false
        val shift = if (index == parts.lastIndex) 0 else 24 - index * 8
        val bits = if (index == parts.lastIndex) 32 - index * 8 else 8
        if (value < 0 || value >= (1L shl bits) || '+' in part || '-' in part) return false
        number += value shl shift
    }
    return https || number shr 24 == 127L
}
