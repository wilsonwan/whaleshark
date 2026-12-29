package io.github.wilsonwan.whaleshark.protocol

/** Feature of servers that keep the address of the page of a saved command. */
const val COMMAND_PAGES = "command-pages"
const val MAX_COMMAND_PAGE_LENGTH = 2048

private const val LAST_PORT = 65_535

private val typedAddress =
    Regex(
        """(?:(https?)://)?(localhost|0\.0\.0\.0|127\.0\.0\.1|\[::1])(?::([0-9]{1,5}))?([/?#].*)?""",
        RegexOption.IGNORE_CASE,
    )
private val fullAddress =
    Regex("""https?://(?:localhost|127\.0\.0\.1|\[::1])(?::([0-9]{1,5}))?(?:[/?#][!-\[\]-~]*)?""")

internal fun validCommandPage(address: String) =
    address.length <= MAX_COMMAND_PAGE_LENGTH &&
        fullAddress.matchEntire(address)?.groupValues?.get(1).let { port ->
            port != null && (port.isEmpty() || port.toInt() in 1..LAST_PORT)
        }

/**
 * The full address of a page on the session's computer from what a person types, which may be only
 * a port. Null for every other host and for what is no address.
 */
fun readCommandPage(text: String): String? {
    val typed = text.trim()
    val onlyPort = typed.isNotEmpty() && typed.all { it in '0'..'9' }
    val match = typedAddress.matchEntire(if (onlyPort) "localhost:$typed" else typed) ?: return null
    val (scheme, name, port, rest) = match.destructured
    if (rest.any { it.isWhitespace() || it.isISOControl() || it == '\\' }) return null
    val host = if (name == "0.0.0.0") "localhost" else name.lowercase()
    val number = if (port.isEmpty()) "" else ":${port.toInt()}"
    val path = if (rest.startsWith('/')) rest else "/$rest"
    return "${scheme.lowercase().ifEmpty { "http" }}://$host$number${path.inAscii()}"
        .takeIf(::validCommandPage)
}

private fun String.inAscii() =
    encodeToByteArray().joinToString("") { byte ->
        if (byte >= 0) byte.toInt().toChar().toString() else "%%%02X".format(byte.toInt() and 0xFF)
    }
