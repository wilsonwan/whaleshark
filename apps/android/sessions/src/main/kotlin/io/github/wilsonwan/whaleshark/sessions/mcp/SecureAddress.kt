package io.github.wilsonwan.whaleshark.sessions.mcp

import java.net.Inet6Address
import java.net.InetAddress
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

/** Null for a percent sign without two hex digits and for bytes that are not UTF-8. */
internal fun percentDecoded(text: String, plusIsSpace: Boolean = false): String? {
    val bytes = ByteBuffer.allocate(text.length * 3)
    var index = 0
    while (index < text.length) {
        val char = text[index]
        if (char.code !in 0..0x7f) return null
        if (char == '%') {
            val high = text.getOrNull(index + 1)?.digitToIntOrNull(16) ?: return null
            val low = text.getOrNull(index + 2)?.digitToIntOrNull(16) ?: return null
            bytes.put((high * 16 + low).toByte())
            index += 3
        } else {
            bytes.put((if (plusIsSpace && char == '+') ' ' else char).code.toByte())
            index++
        }
    }
    bytes.flip()
    return try {
        Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(bytes)
            .toString()
    } catch (_: CharacterCodingException) {
        null
    }
}

/** Null when it cannot be decoded or when a name is there twice. */
internal fun queryParameters(query: String): Map<String, String>? {
    val found = linkedMapOf<String, String>()
    for (pair in query.split('&')) {
        if (pair.isEmpty()) continue
        val name = percentDecoded(pair.substringBefore('='), plusIsSpace = true) ?: return null
        val value = percentDecoded(pair.substringAfter('=', ""), plusIsSpace = true) ?: return null
        if (found.put(name, value) != null) return null
    }
    return found
}

/** An HTTPS address of a computer on the internet. */
internal class SecureAddress private constructor(val parameters: Map<String, String>) {
    companion object {
        private val shape =
            Regex(
                "https://([^/?#@\\\\:\\[\\]]+|\\[[0-9a-f:.]+])(?::([0-9]{1,5}))?(?:/[^?#\\\\]*)?(?:\\?([^#\\\\]*))?",
                RegexOption.IGNORE_CASE,
            )

        /** Null for anything a sign-in may not lead to. */
        fun parse(text: String, maxBytes: Int): SecureAddress? {
            if (text.length > maxBytes || text.any { it !in '!'..'~' }) return null
            val (host, port, query) = shape.matchEntire(text)?.destructured ?: return null
            if (port.isNotEmpty() && port.toInt() !in 1..65535) return null
            if (!onTheInternet(host.lowercase())) return null
            if (percentDecoded(text)?.any { it.isISOControl() || it in LINE_ENDS } != false)
                return null
            return SecureAddress(queryParameters(query) ?: return null)
        }
    }
}

private const val LINE_ENDS = "\u2028\u2029"
private const val MAX_HOST_LENGTH = 253
private val hostName = Regex("[a-z0-9_-]+(?:\\.[a-z0-9_-]+)*\\.?")
private val decimalPart = Regex("0|[1-9][0-9]{0,2}")
private val number = Regex("[0-9]+|0x[0-9a-f]*")

/**
 * Browsers read a name that ends in a number as an IPv4 address, in any of its short and
 * hexadecimal forms. Only the usual form is taken, so that no other one hides a private address.
 */
private fun onTheInternet(host: String): Boolean {
    if (host.startsWith("[")) return publicV6(host.substring(1, host.length - 1))
    if (host.length > MAX_HOST_LENGTH || !hostName.matches(host)) return false
    val labels = host.removeSuffix(".").split('.')
    if (labels.last() == "localhost") return false
    if (!number.matches(labels.last())) return true
    if (host.endsWith(".") || labels.size != 4 || !labels.all(decimalPart::matches)) return false
    val parts = labels.map(String::toInt)
    return parts.all { it <= 255 } && publicV4(parts)
}

private class Block(address: Long, bits: Int) {
    private val shift = 32 - bits
    private val network = address ushr shift

    operator fun contains(address: Long) = address ushr shift == network
}

private fun v4(a: Int, b: Int, c: Int, d: Int) =
    (a.toLong() shl 24) or (b.toLong() shl 16) or (c.toLong() shl 8) or d.toLong()

private val notPublicV4 =
    listOf(
        Block(v4(0, 0, 0, 0), 8),
        Block(v4(10, 0, 0, 0), 8),
        Block(v4(100, 64, 0, 0), 10),
        Block(v4(127, 0, 0, 0), 8),
        Block(v4(169, 254, 0, 0), 16),
        Block(v4(172, 16, 0, 0), 12),
        Block(v4(192, 0, 0, 0), 24),
        Block(v4(192, 0, 2, 0), 24),
        Block(v4(192, 88, 99, 0), 24),
        Block(v4(192, 168, 0, 0), 16),
        Block(v4(198, 18, 0, 0), 15),
        Block(v4(198, 51, 100, 0), 24),
        Block(v4(203, 0, 113, 0), 24),
        Block(v4(224, 0, 0, 0), 3),
    )

private fun publicV4(parts: List<Int>): Boolean {
    val address = v4(parts[0], parts[1], parts[2], parts[3])
    return notPublicV4.none { address in it }
}

/** 2000::/3 without 2001::/23, 2001:db8::/32, 2002::/16 and 3fff::/20. */
private fun publicV6(literal: String): Boolean {
    if (':' !in literal) return false
    val address =
        try {
            InetAddress.getByName(literal) as? Inet6Address
        } catch (_: java.net.UnknownHostException) {
            null
        }
    val bytes = address?.address?.map { it.toInt() and 0xff } ?: return false
    val first = bytes[0] * 256 + bytes[1]
    return when {
        bytes[0] and 0xe0 != 0x20 -> false
        first == 0x2001 -> bytes[2] and 0xfe != 0 && !(bytes[2] == 0x0d && bytes[3] == 0xb8)
        first == 0x2002 -> false
        first == 0x3fff -> bytes[2] and 0xf0 != 0
        else -> true
    }
}
