package io.github.wilsonwan.whaleshark

import java.net.URI

private val origin = Regex("""(https|wss)://([a-zA-Z0-9_.-]+)(?::([0-9]+))?/?""")

private fun address(value: String, connect: Boolean): String? {
    val (scheme, host, number) = origin.matchEntire(value.lowercase())?.destructured ?: return null
    if (scheme == "wss" && !connect || host.trimEnd('.') == "page.invalid") return null
    val port =
        if (number.isEmpty()) 443
        else number.toIntOrNull()?.takeIf { it in 0..65535 } ?: return null
    return "$scheme://$host" + if (port == 443) "" else ":$port"
}

internal class McpPolicy(
    resourceDomains: List<String> = emptyList(),
    connectDomains: List<String> = emptyList(),
) {
    val resources = resourceDomains.mapNotNull { address(it, false) }.distinct()
    val connections = connectDomains.mapNotNull { address(it, true) }.distinct()
    private val allowed = (resources + connections).toSet()
    val network
        get() = allowed.isNotEmpty()

    val allowlist = allowed.joinToString(" ", "(", ")") { "\"$it/*\"" }
    val csp: String

    init {
        val extra = resources.joinToString("") { " $it" }
        val connect = connections.joinToString(" ").ifEmpty { "'none'" }
        csp =
            "default-src 'none'; script-src 'unsafe-inline'$extra; style-src 'unsafe-inline'$extra; img-src data: blob:$extra; font-src data:$extra; media-src data: blob:$extra; connect-src $connect; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts"
    }

    fun allows(url: String): Boolean {
        val uri =
            try {
                URI(url)
            } catch (_: java.net.URISyntaxException) {
                return false
            }
        return address("${uri.scheme}://${uri.rawAuthority ?: return false}", true) in allowed
    }
}
