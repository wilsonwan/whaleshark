package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.PortClosedException
import io.github.wilsonwan.whaleshark.protocol.PortRefusedException
import io.github.wilsonwan.whaleshark.protocol.PortStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** Fewer than the server gives one session, so that another device can show a page too. */
private const val MOST_STREAMS = 12
private const val MOST_CONNECTIONS = 48
/** For a request to begin. Afterwards a page may keep a connection open without a word. */
private const val HEAD_TIME_MS = 30_000
private const val CHUNK = 16 * 1024

/** The fields that only concern one hop, or this proxy. */
private val hopFields =
    setOf("connection", "proxy-connection", "keep-alive", "proxy-authorization", "upgrade")

/** What a page may not tell the browser: to use, ask or report to another place. */
private val refusedFields =
    hopFields +
        setOf(
            "alt-svc",
            "connection-allowlist-report-only",
            "content-security-policy-report-only",
            "nel",
            "origin-trial",
            "proxy-authenticate",
            "refresh",
            "report-to",
            "reporting-endpoints",
            "speculation-rules",
            "www-authenticate",
        )

/** An `http` address on the server's computer, without a path. */
data class PageOrigin(val host: String, val port: Int) {
    val authority = if (port == 80) host else "$host:$port"

    override fun toString() = "http://$authority"
}

enum class PageProblem {
    /** No program answers on the port. */
    NOTHING_THERE,
    SLOW,
    FORWARDING_OFF,
    ARCHIVED,
    BUSY,
    /** There is no connection to the computer. */
    AWAY,
    /** What answers does not speak HTTP. */
    NOT_A_PAGE,
}

/**
 * The only way out for a page that runs in the app's browser. It listens on the phone's own
 * loopback address, takes requests that carry its password, and passes on those for [origin]
 * through [open]. Everything else is refused here.
 */
class PageProxy(
    val origin: PageOrigin,
    private val scope: CoroutineScope,
    private val dispatcher: CoroutineDispatcher =
        Dispatchers.IO.limitedParallelism(2 * MOST_CONNECTIONS + 1),
    private val documentInterrupted: () -> Unit = {},
    private val open: suspend () -> PortStream,
) {
    private val random = SecureRandom.getInstanceStrong()
    private val server = ServerSocket(0, MOST_CONNECTIONS, InetAddress.getByName("127.0.0.1"))
    private val clients = ConcurrentHashMap.newKeySet<Socket>()
    private val streams = Semaphore(MOST_STREAMS)
    private val mutableProblem = MutableStateFlow<PageProblem?>(null)
    @Volatile private var stopped = false

    val port = server.localPort
    /** Names this proxy to the browser. Nothing else may be given the password. */
    val realm = secret()
    val user = "page"
    val password = secret()
    private val authorization =
        "Basic " + Base64.getEncoder().encodeToString("$user:$password".toByteArray())

    /** Why the last request was not answered by the computer, or null when it was. */
    val problem: StateFlow<PageProblem?> = mutableProblem.asStateFlow()

    private val listening: Job = scope.launch(dispatcher) { listen() }

    private fun secret() = ByteArray(24).also(random::nextBytes).toHexString()

    /**
     * Ends what the page still has open and passes on nothing more. The port stays taken, so that
     * no other app gets it while the browser is still told to use it.
     */
    fun stop() {
        stopped = true
        clients.forEach(Socket::close)
    }

    /** Stops, and gives up the port. */
    fun close() {
        stop()
        listening.cancel()
        server.close()
    }

    private fun listen() {
        while (true) {
            val client =
                try {
                    server.accept()
                } catch (_: IOException) {
                    return
                }
            if (stopped || clients.size >= MOST_CONNECTIONS) {
                client.close()
                continue
            }
            clients.add(client)
            if (stopped) client.close()
            scope
                .launch(dispatcher) {
                    try {
                        serve(client)
                    } catch (_: IOException) {}
                }
                .invokeOnCompletion {
                    clients.remove(client)
                    client.close()
                }
        }
    }

    private fun Socket.next(): ByteArray? {
        val bytes = ByteArray(CHUNK)
        val size = getInputStream().read(bytes)
        return if (size < 0) null else bytes.copyOf(size)
    }

    private suspend fun serve(client: Socket) {
        client.tcpNoDelay = true
        client.soTimeout = HEAD_TIME_MS
        val request = HttpHead.read { client.next() } ?: return
        client.soTimeout = 0
        if (!allowed(request["proxy-authorization"]))
            return client.refuse(
                "407 Proxy Authentication Required",
                "Proxy-Authenticate: Basic realm=\"$realm\"\r\n",
            )
        val (method, target) =
            request.start.split(' ').takeIf { it.size == 3 }
                ?: return client.refuse("400 Bad Request")
        val tunnel = method == "CONNECT"
        val path =
            if (tunnel) "".takeIf { target.equals("${origin.host}:${origin.port}", true) }
            else pathOf(target)
        if (path == null) return client.refuse("403 Forbidden")
        streams.withPermit {
            val stream =
                try {
                    open()
                } catch (e: IOException) {
                    mutableProblem.value = problemOf(e)
                    return client.refuse("502 Bad Gateway")
                } catch (_: NotConnectedException) {
                    mutableProblem.value = PageProblem.AWAY
                    return client.refuse("502 Bad Gateway")
                }
            try {
                if (tunnel) {
                    client.write("HTTP/1.1 200 OK\r\n\r\n".toByteArray())
                    stream.write(request.rest)
                } else {
                    val start = "$method $path HTTP/1.1"
                    val head = request.with(start, hopFields, mapOf("Connection" to "close"))
                    stream.write(head + request.rest)
                }
                exchange(client, stream, if (tunnel) null else request)
            } catch (e: PortClosedException) {
                if (!tunnel) client.failed(e.problem())
            } catch (_: ConnectionEndedException) {
                if (!tunnel) client.failed(PageProblem.AWAY)
            } finally {
                stream.close()
            }
        }
    }

    /** Passes bytes both ways until either side is done. */
    private suspend fun exchange(client: Socket, stream: PortStream, request: HttpHead?) =
        coroutineScope {
            val answering = launch {
                try {
                    val head =
                        if (request == null) null else answer(client, stream) ?: return@launch
                    try {
                        while (true) client.write(stream.read() ?: break)
                    } catch (e: PortClosedException) {
                        if (!e.connectionEnded || head == null) return@launch
                        mutableProblem.value = PageProblem.AWAY
                        if (
                            request?.get("Sec-Fetch-Dest") == "document" &&
                                head["Content-Length"] == null &&
                                head["Transfer-Encoding"] == null
                        )
                            documentInterrupted()
                    }
                } catch (_: IOException) {}
            }
            // The browser closes both ways at once, so the end of what it sends ends the answer.
            val sending = launch {
                try {
                    while (true) stream.write(client.next() ?: break)
                } catch (_: ConnectionEndedException) {
                    answering.join()
                } catch (e: PortClosedException) {
                    if (e.connectionEnded) answering.join()
                } catch (_: IOException) {}
            }
            select {
                sending.onJoin {}
                answering.onJoin {}
            }
            client.close()
            coroutineContext.cancelChildren()
        }

    /** Passes on the head of the answer with the limits of this browser. */
    private suspend fun answer(client: Socket, stream: PortStream): HttpHead? {
        var rest = ByteArray(0)
        while (true) {
            val head =
                try {
                    HttpHead.read(rest) { stream.read() }
                } catch (e: IOException) {
                    return client.failed(e.problem())
                } ?: return client.failed(PageProblem.NOT_A_PAGE)
            val status = Regex("HTTP/1\\.[01] ([1-5]\\d\\d)\\b.*").matchEntire(head.start)
            if (status == null) return client.failed(PageProblem.NOT_A_PAGE)
            if (status.groupValues[1].startsWith("1")) {
                rest = head.rest
                continue
            }
            mutableProblem.value = null
            client.write(head.with(head.start, refusedFields, limits()) + head.rest)
            return head
        }
    }

    private fun IOException.problem() =
        if (this is PortClosedException && connectionEnded) PageProblem.AWAY
        else PageProblem.NOT_A_PAGE

    private fun Socket.failed(problem: PageProblem): Nothing? {
        mutableProblem.value = problem
        refuse("502 Bad Gateway")
        return null
    }

    /**
     * This proxy refuses other addresses. The allowlist and the prefetch control stop what Chromium
     * does without a proxy, such as WebRTC and looking up names.
     */
    private fun limits() =
        mapOf(
            "Connection" to "close",
            "Cache-Control" to "no-store",
            "Connection-Allowlist" to "(response-origin)",
            "X-DNS-Prefetch-Control" to "off",
            "Permissions-Policy" to
                "camera=(), clipboard-read=(), display-capture=(), geolocation=(), microphone=(), midi=(), payment=(), publickey-credentials-get=()",
        )

    private fun Socket.write(bytes: ByteArray) = getOutputStream().write(bytes)

    private fun Socket.refuse(status: String, fields: String = "") =
        write(
            "HTTP/1.1 $status\r\n${fields}Content-Length: 0\r\nConnection: close\r\n\r\n"
                .toByteArray()
        )

    private fun allowed(given: String?) =
        given != null && MessageDigest.isEqual(given.toByteArray(), authorization.toByteArray())

    /** The path of an address of [origin], or null for any other. */
    private fun pathOf(address: String): String? {
        val start = origin.toString()
        if (!address.startsWith(start, ignoreCase = true)) return null
        val path = address.substring(start.length)
        return when (path.firstOrNull()) {
            null -> "/"
            '/' -> path
            '?' -> "/$path"
            else -> null
        }
    }

    private fun problemOf(cause: IOException) =
        when ((cause as? PortRefusedException)?.code) {
            null -> if (cause is PortClosedException) cause.problem() else PageProblem.AWAY
            PortRefusedException.TIMED_OUT -> PageProblem.SLOW
            PortRefusedException.FORWARDING_DISABLED -> PageProblem.FORWARDING_OFF
            PortRefusedException.SESSION_ARCHIVED -> PageProblem.ARCHIVED
            PortRefusedException.LIMIT_REACHED -> PageProblem.BUSY
            else -> PageProblem.NOTHING_THERE
        }
}
