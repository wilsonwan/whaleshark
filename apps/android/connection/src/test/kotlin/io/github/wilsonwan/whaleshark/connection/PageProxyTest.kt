package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.PortClosedException
import io.github.wilsonwan.whaleshark.protocol.PortRefusedException
import io.github.wilsonwan.whaleshark.protocol.PortStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.channels.SocketChannel
import java.util.Base64
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runInterruptible
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PageProxyTest {
    private val scope = CoroutineScope(SupervisorJob())
    private val loopback = InetAddress.getByName("127.0.0.1")
    private val service = ServerSocket(0, 50, loopback)
    private val heard = ConcurrentLinkedQueue<String>()
    private val opened = AtomicInteger()
    private var failure: Exception? = null
    private val proxy =
        PageProxy(PageOrigin("localhost", 5173), scope) {
            opened.incrementAndGet()
            failure?.let { throw it }
            SocketStream(SocketChannel.open(InetSocketAddress(loopback, service.localPort)))
        }

    @After
    fun stop() {
        proxy.close()
        service.close()
        scope.cancel()
    }

    private class SocketStream(private val socket: SocketChannel) : PortStream {
        override suspend fun read() =
            runInterruptible(Dispatchers.IO) {
                try {
                    val bytes = ByteBuffer.allocate(1000)
                    if (socket.read(bytes) < 0) null else bytes.array().copyOf(bytes.position())
                } catch (_: IOException) {
                    throw PortClosedException()
                }
            }

        override suspend fun write(bytes: ByteArray) {
            val left = ByteBuffer.wrap(bytes)
            while (left.hasRemaining()) socket.write(left)
        }

        override suspend fun end() {
            socket.shutdownOutput()
        }

        override fun close() = socket.close()
    }

    /** Answers one connection after the head that it hears. */
    private fun answer(answer: String, then: (Socket) -> Unit = {}) =
        thread(isDaemon = true) {
            service.accept().use { client ->
                heard += client.head()
                client.getOutputStream().write(answer.toByteArray())
                then(client)
            }
        }

    private fun Socket.head() = buildString {
        while (!endsWith("\r\n\r\n")) {
            val byte = getInputStream().read()
            if (byte < 0) break
            append(byte.toChar())
        }
    }

    private fun keyOf(proxy: PageProxy) =
        "Proxy-Authorization: Basic " +
            Base64.getEncoder().encodeToString("${proxy.user}:${proxy.password}".toByteArray())

    private val key = keyOf(proxy)

    private fun ask(vararg lines: String, body: String = ""): String =
        Socket(loopback, proxy.port).use { client ->
            client.soTimeout = 5000
            val head = lines.joinToString("\r\n", postfix = "\r\n\r\n")
            client.getOutputStream().write((head + body).toByteArray())
            client.getInputStream().readBytes().decodeToString()
        }

    @Test
    fun aRequestForTheAddressReachesTheProgram() {
        answer("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nSet-Cookie: a=1\r\n\r\n<p>hello")
        val reply =
            ask(
                "POST http://localhost:5173/save?x=1 HTTP/1.1",
                "Host: localhost:5173",
                key,
                "Proxy-Connection: keep-alive",
                "Content-Length: 4",
                body = "body",
            )
        assertEquals(
            "POST /save?x=1 HTTP/1.1\r\nHost: localhost:5173\r\nContent-Length: 4\r\n" +
                "Connection: close\r\n\r\n",
            heard.single(),
        )
        assertTrue(reply, reply.startsWith("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n"))
        assertTrue(reply, "Set-Cookie: a=1" in reply)
        assertTrue(reply, "Connection-Allowlist: (response-origin)" in reply)
        assertTrue(reply, reply.endsWith("\r\n\r\n<p>hello"))
        assertNull(proxy.problem.value)
    }

    @Test
    fun nobodyElseOnThePhoneGetsThrough() {
        val line = "GET http://localhost:5173/ HTTP/1.1"
        val other = PageProxy(proxy.origin, scope) { throw PortClosedException() }
        other.close()
        val keyOfAnotherPage = keyOf(other)
        for (given in
            listOf(
                emptyArray(),
                arrayOf("$key="),
                arrayOf("Proxy-Authorization: Basic"),
                arrayOf(keyOfAnotherPage),
            )) {
            val reply = ask(line, *given)
            assertTrue(reply, reply.startsWith("HTTP/1.1 407 "))
            assertTrue(reply, "Basic realm=\"${proxy.realm}\"" in reply)
            assertFalse(reply, proxy.password in reply)
        }
        assertTrue(ask("CONNECT localhost:5173 HTTP/1.1").startsWith("HTTP/1.1 407 "))
        assertEquals(0, opened.get())
    }

    @Test
    fun aPageReachesNoOtherAddress() {
        for (line in
            listOf(
                "GET http://localhost:51730/ HTTP/1.1",
                "GET http://localhost:8000/ HTTP/1.1",
                "GET http://localhost/ HTTP/1.1",
                "GET http://127.0.0.1:5173/ HTTP/1.1",
                "GET http://localhost:5173@example.com/ HTTP/1.1",
                "GET https://localhost:5173/ HTTP/1.1",
                "GET http://example.com/ HTTP/1.1",
                "GET / HTTP/1.1",
                "CONNECT example.com:443 HTTP/1.1",
                "CONNECT localhost:22 HTTP/1.1",
            )) assertTrue(line, ask(line, key).startsWith("HTTP/1.1 403 "))
        assertTrue(ask("hello", key).startsWith("HTTP/1.1 400 "))
        assertTrue(heard.isEmpty())
    }

    @Test
    fun theProgramCannotAskForThePasswordOrPointElsewhere() {
        answer(
            "HTTP/1.1 103 Early Hints\r\nLink: </a.css>\r\n\r\nHTTP/1.1 401 No\r\n" +
                "WWW-Authenticate: Basic realm=\"${proxy.realm}\"\r\nProxy-Authenticate: Basic\r\n" +
                "Alt-Svc: h3=\":443\"\r\nRefresh: 0; url=http://example.com\r\n" +
                "Connection-Allowlist: (\"*\")\r\nX-Own: yes\r\n\r\nno"
        )
        val reply = ask("GET http://localhost:5173 HTTP/1.1", key)
        assertTrue(heard.single().startsWith("GET / HTTP/1.1\r\n"))
        assertFalse(heard.single(), "Proxy" in heard.single())
        assertTrue(reply, reply.startsWith("HTTP/1.1 401 No\r\nX-Own: yes\r\n"))
        for (field in listOf("Authenticate", "Alt-Svc", "Refresh", "\"*\"", "103")) assertFalse(
            reply,
            field in reply,
        )
    }

    @Test
    fun aSocketOfThePageCarriesBytesBothWays() {
        answer("") { client -> client.getOutputStream().write("back".toByteArray()) }
        Socket(loopback, proxy.port).use { client ->
            client.soTimeout = 5000
            client
                .getOutputStream()
                .write("CONNECT localhost:5173 HTTP/1.1\r\n$key\r\n\r\n".toByteArray())
            assertEquals("HTTP/1.1 200 OK\r\n\r\n", client.head())
            client.getOutputStream().write("GET /live HTTP/1.1\r\n\r\n".toByteArray())
            assertEquals("back", client.getInputStream().readBytes().decodeToString())
        }
        assertEquals("GET /live HTTP/1.1\r\n\r\n", heard.single())
    }

    @Test
    fun theProgramHearsWhenThePageStopsListening() {
        var ended = false
        val serving =
            answer("HTTP/1.1 200 OK\r\n\r\nfirst") { client ->
                client.soTimeout = 5000
                ended = client.getInputStream().read() < 0
            }
        Socket(loopback, proxy.port).use { client ->
            client
                .getOutputStream()
                .write("GET http://localhost:5173/events HTTP/1.1\r\n$key\r\n\r\n".toByteArray())
            client.head()
        }
        serving.join(6000)
        assertTrue(ended)
    }

    @Test
    fun itTellsWhyNothingCame() {
        fun problem(cause: Exception): PageProblem? {
            failure = cause
            assertTrue(ask("GET http://localhost:5173/ HTTP/1.1", key).startsWith("HTTP/1.1 502 "))
            return proxy.problem.value
        }
        assertEquals(PageProblem.NOTHING_THERE, problem(PortRefusedException("connect_failed")))
        assertEquals(PageProblem.SLOW, problem(PortRefusedException("timed_out")))
        assertEquals(
            PageProblem.FORWARDING_OFF,
            problem(PortRefusedException("forwarding_disabled")),
        )
        assertEquals(PageProblem.ARCHIVED, problem(PortRefusedException("session_archived")))
        assertEquals(PageProblem.BUSY, problem(PortRefusedException("limit_reached")))
        assertEquals(PageProblem.AWAY, problem(PortClosedException()))
        assertEquals(PageProblem.AWAY, problem(NotConnectedException()))
        failure = null
        answer("SSH-2.0-demo\r\n\r\n")
        assertTrue(ask("GET http://localhost:5173/ HTTP/1.1", key).startsWith("HTTP/1.1 502 "))
        assertEquals(PageProblem.NOT_A_PAGE, proxy.problem.value)
        answer("HTTP/1.1 204 No Content\r\n\r\n")
        ask("GET http://localhost:5173/ HTTP/1.1", key)
        assertNull(proxy.problem.value)
    }

    /** Linux frees the port only after the call that waited for clients has returned. */
    private fun assertFree(port: Int) {
        val free =
            (1..100).any {
                val bound = runCatching { ServerSocket(port, 1, loopback).close() }.isSuccess
                if (!bound) Thread.sleep(50)
                bound
            }
        assertTrue("Port $port is still taken", free)
    }

    @Test
    fun aStoppedProxyPassesNothingOnAndKeepsItsPort() {
        proxy.stop()
        val reply = runCatching { ask("GET http://localhost:5173/ HTTP/1.1", key) }
        assertEquals("", reply.getOrDefault(""))
        assertEquals(0, opened.get())
        assertTrue(runCatching { ServerSocket(proxy.port, 1, loopback) }.isFailure)
        proxy.close()
        assertFree(proxy.port)
    }

    @Test
    fun aClosedProxyLetsGoOfEverything() {
        answer("HTTP/1.1 200 OK\r\n\r\n") { it.getInputStream().read() }
        val client = Socket(loopback, proxy.port)
        client.soTimeout = 5000
        client
            .getOutputStream()
            .write("GET http://localhost:5173/ HTTP/1.1\r\n$key\r\n\r\n".toByteArray())
        client.head()
        proxy.close()
        assertEquals(-1, client.getInputStream().read())
        assertTrue(runCatching { Socket(loopback, proxy.port) }.isFailure)
        val other = PageProxy(PageOrigin("localhost", 80), scope) { throw PortClosedException() }
        assertNotEquals(proxy.password, other.password)
        assertEquals("http://localhost", "${other.origin}")
        other.close()
    }
}
