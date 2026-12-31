package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.PageOrigin
import java.net.URI

private const val LAST_PORT = 65_535

private val written =
    Regex(
        """(?:(https?)://)?(\[::1?]|[^/:?#\s@\[\]\\]+)(?::(\d{1,5}))?([/?#]\S*)?""",
        RegexOption.IGNORE_CASE,
    )

/** Where an address leads that the person typed or a page wants to open. */
internal sealed interface WebAddress {
    /** A page of a program on the computer. */
    data class Here(val origin: PageOrigin, val path: String) : WebAddress {
        val family =
            when (origin.host) {
                "[::1]" -> 6
                "127.0.0.1" -> 4
                else -> null
            }
        val url = "$origin$path"
        val shown = origin.authority + path.takeUnless { it == "/" }.orEmpty()
    }

    /** A page of a program on the computer that asks for https. */
    data object Encrypted : WebAddress

    data class Web(val url: String, val host: String) : WebAddress

    data object Unreadable : WebAddress
}

/** Reads [text], which may be only a port. */
internal fun webAddress(text: String): WebAddress {
    val match = written.matchEntire(text.trim()) ?: return WebAddress.Unreadable
    val (scheme, name, number, rest) = match.destructured
    val secure = scheme.equals("https", ignoreCase = true)
    val onlyPort = scheme.isEmpty() && number.isEmpty() && name.all { it in '0'..'9' }
    val host = if (onlyPort) "localhost" else name.lowercase().removeSuffix(".")
    val port =
        (if (onlyPort) name else number).ifEmpty { if (secure) "443" else "80" }.toIntOrNull()
    if (port == null || port !in 1..LAST_PORT) return WebAddress.Unreadable
    val path = if (rest.startsWith('/')) rest else "/$rest"
    return when {
        host in setOf("localhost", "0.0.0.0", "[::]", "[::1]", "127.0.0.1") ->
            if (secure) WebAddress.Encrypted
            else
                WebAddress.Here(
                    PageOrigin(
                        if (host == "127.0.0.1" || host == "[::1]") host else "localhost",
                        port,
                    ),
                    path,
                )
        scheme.isEmpty() && '.' !in host -> WebAddress.Unreadable
        else ->
            WebAddress.Web(if (scheme.isEmpty()) "https://${text.trim()}" else text.trim(), host)
    }
}

internal fun requestedAddress(url: String): WebAddress {
    val address = webAddress(url)
    if (address is WebAddress.Web) {
        val host = address.host
        if ('%' in host) return WebAddress.Unreadable
        val numeric = host.all { it.isDigit() || it == '.' }
        if (host.endsWith(".localhost") || (numeric && (host.startsWith("127.") || '.' !in host)))
            return WebAddress.Unreadable
    }
    return address
}

internal data class TerminalAddress(val url: String, val inSession: Boolean)

internal fun terminalAddress(text: String, canForward: Boolean): TerminalAddress? {
    if (!text.startsWith("http://", true) && !text.startsWith("https://", true)) return null
    when (webAddress(text)) {
        is WebAddress.Here,
        WebAddress.Encrypted -> return TerminalAddress(text, canForward)
        is WebAddress.Web -> return TerminalAddress(text, false)
        WebAddress.Unreadable -> {
            val address = runCatching { URI(text) }.getOrNull() ?: return null
            if (address.host == null || address.userInfo != null) return null
            if (address.port != -1 && address.port !in 1..LAST_PORT) return null
            return TerminalAddress(text, false)
        }
    }
}
