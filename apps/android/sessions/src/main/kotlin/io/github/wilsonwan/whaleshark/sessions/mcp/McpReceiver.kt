package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.protocol.validSignInCode
import java.io.Closeable
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.CompletableDeferred

private const val CALLBACK = "/mcp/callback"
private const val MAX_REQUEST_BYTES = 8192
private const val MAX_SOCKETS = 4

/**
 * [code] is null when the person or the provider refused, and when [issuerMissing]: the provider
 * was to name itself and did not.
 */
internal class McpReturn(val code: String?, val issuerMissing: Boolean = false)

internal class Expected(
    val host: String,
    val state: String,
    val issuer: String,
    val issuerExpected: Boolean,
)

private val requestLine = Regex("GET ([!-~]+) HTTP/1\\.[01]")
private val headerLine = Regex("([!#$%&'*+.^_`|~A-Za-z0-9-]+):([\\t -~]*)")
private val refusal = Regex("[ -~]{1,100}")

/** Reads [request], whose headers have ended. Null for all but the answer that is waited for. */
internal fun readReturn(request: String, expected: Expected): McpReturn? {
    val lines = request.removeSuffix("\r\n\r\n").split("\r\n")
    val target = requestLine.matchEntire(lines.first())?.groupValues?.get(1) ?: return null
    if (!target.startsWith("$CALLBACK?") || '#' in target) return null
    val headers =
        lines.drop(1).map { line ->
            val (name, value) = headerLine.matchEntire(line)?.destructured ?: return null
            name.lowercase() to value.trim(' ', '\t')
        }
    fun all(name: String) = headers.filter { it.first == name }.map { it.second }
    if (all("host") != listOf(expected.host)) return null
    if (all("transfer-encoding").isNotEmpty() || all("expect").isNotEmpty()) return null
    if (all("content-length").let { it.isNotEmpty() && it != listOf("0") }) return null
    val answer = queryParameters(target.removePrefix("$CALLBACK?")) ?: return null
    if (answer["state"] != expected.state) return null
    if ("iss" in answer && answer["iss"] != expected.issuer) return null
    val code = answer["code"]
    val error = answer["error"]
    val valid =
        if (error != null) code == null && refusal.matches(error)
        else code != null && validSignInCode(code)
    return when {
        !valid -> null
        expected.issuerExpected && "iss" !in answer -> McpReturn(null, issuerMissing = true)
        else -> McpReturn(code)
    }
}

private val page =
    """
    <!doctype html>
    <html lang="en">
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width">
    <meta name="color-scheme" content="light dark">
    <title>Whaleshark</title>
    <p>You can close this page and go back to Whaleshark.</p>
    </html>
    """
        .trimIndent()

private fun reply(accepted: Boolean): ByteArray {
    val body = if (accepted) page else ""
    return listOf(
            if (accepted) "HTTP/1.1 200 OK" else "HTTP/1.1 404 Not Found",
            "Content-Type: text/html; charset=utf-8",
            "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'",
            "X-Content-Type-Options: nosniff",
            "Cache-Control: no-store",
            "Referrer-Policy: no-referrer",
            "Connection: close",
            "Content-Length: ${body.length}",
            "",
            body,
        )
        .joinToString("\r\n")
        .encodeToByteArray()
}

/**
 * Listens on a free port of this phone for the one answer of a sign-in, until it came or until
 * [close]. Other requests get a 404 and change nothing. A connection may last [requestMillis].
 */
internal class McpReceiver
@Throws(IOException::class)
constructor(private val requestMillis: Long = 10_000) : Closeable {
    private val server =
        ServerSocket().apply {
            try {
                bind(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), 0))
            } catch (e: IOException) {
                close()
                throw e
            }
        }
    private val host = "127.0.0.1:${server.localPort}"
    private val sockets = mutableSetOf<Socket>()
    private val answer = CompletableDeferred<McpReturn?>()
    private var expected: Expected? = null
    private var closed = false

    val redirect = "http://$host$CALLBACK"

    init {
        thread(isDaemon = true, name = "sign-in receiver", block = ::accept)
    }

    /** Null when the receiver was closed or failed. */
    suspend fun wait(state: String, issuer: String, issuerExpected: Boolean): McpReturn? {
        synchronized(sockets) {
            if (!closed) expected = Expected(host, state, issuer, issuerExpected)
        }
        return answer.await()
    }

    override fun close() = finish(null)

    private fun finish(value: McpReturn?) {
        val open =
            synchronized(sockets) {
                if (closed) return
                closed = true
                expected = null
                sockets.toList().also { sockets.clear() }
            }
        server.quietly { close() }
        open.forEach { it.quietly { close() } }
        answer.complete(value)
    }

    private fun accept() {
        while (true) {
            val socket =
                try {
                    server.accept()
                } catch (_: IOException) {
                    return close()
                }
            val taken =
                synchronized(sockets) {
                    !closed && sockets.size < MAX_SOCKETS && sockets.add(socket)
                }
            if (taken) thread(isDaemon = true, name = "sign-in answer") { serve(socket) }
            else socket.quietly { close() }
        }
    }

    private fun serve(socket: Socket) {
        try {
            val request = read(socket)
            val value =
                synchronized(sockets) { expected }?.let { request?.let { r -> readReturn(r, it) } }
            val won =
                value != null && synchronized(sockets) { expected.also { expected = null } } != null
            socket.quietly {
                getOutputStream().write(reply(won))
                shutdownOutput()
            }
            if (won) finish(value)
        } catch (_: IOException) {} finally {
            synchronized(sockets) { sockets.remove(socket) }
            socket.quietly { close() }
        }
    }

    /** Null for a request that is too long, takes too long, or goes on after its headers. */
    private fun read(socket: Socket): String? {
        val end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(requestMillis)
        val bytes = ByteArray(MAX_REQUEST_BYTES)
        var count = 0
        while (true) {
            val left = TimeUnit.NANOSECONDS.toMillis(end - System.nanoTime())
            if (left <= 0) throw IOException()
            socket.soTimeout = left.toInt()
            val read = socket.getInputStream().read(bytes, count, bytes.size - count)
            if (read < 0) throw IOException()
            count += read
            val text = String(bytes, 0, count, Charsets.ISO_8859_1)
            val headersEnd = text.indexOf("\r\n\r\n")
            if (headersEnd >= 0) return text.takeIf { headersEnd + 4 == count }
            if (count == bytes.size) return null
        }
    }
}

private inline fun <T : Closeable> T.quietly(block: T.() -> Unit) {
    try {
        block()
    } catch (_: IOException) {}
}
