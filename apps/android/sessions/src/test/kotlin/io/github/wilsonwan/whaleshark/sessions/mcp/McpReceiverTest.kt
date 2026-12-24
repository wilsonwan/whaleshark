package io.github.wilsonwan.whaleshark.sessions.mcp

import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.Socket
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The system frees a port when the thread that was accepting on it has woken up. Until then a
 * connection may still open, and gets no answer.
 */
internal fun assertPortCloses(port: Int) {
    val end = System.nanoTime() + 10_000_000_000
    while (true) {
        val late =
            try {
                Socket(InetAddress.getByName("127.0.0.1"), port)
            } catch (_: IOException) {
                return
            }
        late.use {
            it.soTimeout = 1000
            assertEquals(-1, runCatching { it.getInputStream().read() }.getOrDefault(-1))
        }
        assertTrue("The port is still open.", System.nanoTime() < end)
    }
}

class McpReceiverTest {
    private val state = "s".repeat(43)
    private val issuer = "https://login.example.com"
    private val receiver = McpReceiver(requestMillis = 1500)
    private val port = receiver.redirect.substringAfter("127.0.0.1:").substringBefore('/').toInt()
    private val expected = Expected("127.0.0.1:$port", state, issuer, issuerExpected = false)

    @After fun close() = receiver.close()

    private fun request(
        query: String = "code=abc&state=$state",
        line: String = "GET /mcp/callback?$query HTTP/1.1",
        headers: List<String> = listOf("Host: 127.0.0.1:$port"),
    ) = (listOf(line) + headers).joinToString("\r\n") + "\r\n\r\n"

    private fun send(text: String): String =
        Socket(InetAddress.getByName("127.0.0.1"), port).use {
            it.soTimeout = 5000
            it.getOutputStream().write(text.toByteArray(Charsets.ISO_8859_1))
            it.getInputStream().readBytes().decodeToString()
        }

    private fun open() = Socket(InetAddress.getByName("127.0.0.1"), port)

    private fun refused(text: String) = assertNull(text, readReturn(text, expected))

    @Test
    fun theAnswerThatIsWaitedForIsTaken() {
        val answer = readReturn(request("code=a%2Fb+c&state=$state&later=1"), expected)
        assertEquals("a/b c", answer?.code)
        assertNotNull(readReturn(request("code=a&state=$state&iss=$issuer"), expected))
        assertNotNull(
            readReturn(request(line = "GET /mcp/callback?code=a&state=$state HTTP/1.0"), expected)
        )
        val refusal = readReturn(request("error=access_denied&state=$state"), expected)
        assertNotNull(refusal)
        assertNull(refusal?.code)
        assertNotNull(
            readReturn(
                request(headers = listOf("host:  127.0.0.1:$port ", "Content-Length: 0")),
                expected,
            )
        )
    }

    @Test
    fun anAnswerWithoutTheIssuerThatIsExpectedIsNotUsed() {
        val named = Expected("127.0.0.1:$port", state, issuer, issuerExpected = true)
        for (answer in listOf("code=abc", "error=access_denied")) {
            val without = readReturn(request("$answer&state=$state"), named)
            assertEquals(true, without?.issuerMissing)
            assertNull(without?.code)
            assertEquals(
                false,
                readReturn(request("$answer&state=$state"), expected)?.issuerMissing,
            )
            assertEquals(
                false,
                readReturn(request("$answer&state=$state&iss=$issuer"), named)?.issuerMissing,
            )
            assertNull(readReturn(request("$answer&state=$state&iss=$issuer/"), named))
            assertNull(readReturn(request("$answer&state=${"t".repeat(43)}"), named))
        }
        assertEquals(
            "abc",
            readReturn(request("code=abc&state=$state&iss=$issuer"), named)?.code,
        )
    }

    @Test
    fun everythingElseIsRefused() {
        val good = "code=abc&state=$state"
        for (line in
            listOf(
                "POST /mcp/callback?$good HTTP/1.1",
                "HEAD /mcp/callback?$good HTTP/1.1",
                "get /mcp/callback?$good HTTP/1.1",
                "GET /mcp/callback?$good HTTP/2.0",
                "GET /mcp/callback?$good",
                "GET  /mcp/callback?$good HTTP/1.1",
                "GET /mcp/callback HTTP/1.1",
                "GET /mcp/callback/?$good HTTP/1.1",
                "GET /mcp/Callback?$good HTTP/1.1",
                "GET /mcp/%63allback?$good HTTP/1.1",
                "GET //mcp/callback?$good HTTP/1.1",
                "GET /favicon.ico HTTP/1.1",
                "GET http://127.0.0.1:$port/mcp/callback?$good HTTP/1.1",
                "GET /mcp/callback?$good#a HTTP/1.1",
            )) refused(request(line = line))
        for (query in
            listOf(
                "",
                "code=abc",
                "state=$state",
                "code=&state=$state",
                "code=abc&state=${"t".repeat(43)}",
                "code=abc&state=${state}s",
                "code=abc&state=${state.uppercase()}",
                "code=abc&state=$state&state=$state",
                "code=abc&code=abc&state=$state",
                "code=abc&state=$state&a=1&a=2",
                "code=abc&state=$state&iss=https://other.example.com",
                "code=abc&state=$state&iss=$issuer/",
                "code=abc&state=$state&iss=",
                "code=abc&error=denied&state=$state",
                "error=&state=$state",
                "error=${"e".repeat(101)}&state=$state",
                "error=a%0Ab&state=$state",
                "code=a%0Ab&state=$state",
                "code=a%zz&state=$state",
                "code=a%f&state=$state",
                "code=a%ff&state=$state",
                "code=${"a".repeat(4097)}&state=$state",
            )) refused(request(query))
        val host = "Host: 127.0.0.1:$port"
        for (headers in
            listOf(
                emptyList(),
                listOf("Host: localhost:$port"),
                listOf("Host: 127.0.0.1"),
                listOf("Host: 127.0.0.1:${port - 1}"),
                listOf("Host: evil.example.com"),
                listOf(host, host),
                listOf(host, "Transfer-Encoding: chunked"),
                listOf(host, "Expect: 100-continue"),
                listOf(host, "Content-Length: 1"),
                listOf(host, "Content-Length: 0", "Content-Length: 0"),
                listOf(host, " folded"),
                listOf(host, "Bad name: a"),
                listOf(host, "A: \u0001"),
            )) refused(request(headers = headers))
    }

    @Test
    fun aWrongRequestGetsAPlain404AndTheWaitGoesOn() = runBlocking {
        val early = send(request())
        assertTrue(early, early.startsWith("HTTP/1.1 404 Not Found\r\n"))
        val answer =
            async(start = CoroutineStart.UNDISPATCHED) {
                receiver.wait(state, issuer, issuerExpected = false)
            }
        for (text in
            listOf(
                request("code=abc&state=${"t".repeat(43)}"),
                request(line = "GET / HTTP/1.1"),
                request() + "body",
                "A".repeat(8192),
            )) {
            val reply = send(text)
            assertTrue(reply, reply.startsWith("HTTP/1.1 404 Not Found\r\n"))
            assertTrue(reply, reply.endsWith("\r\n\r\n"))
            assertTrue("Cache-Control: no-store" in reply)
        }
        assertFalse(answer.isCompleted)
        val reply = send(request())
        assertTrue(reply, reply.startsWith("HTTP/1.1 200 OK\r\n"))
        assertTrue("Cache-Control: no-store\r\n" in reply)
        assertTrue("Content-Security-Policy: default-src 'none'" in reply)
        assertTrue("go back to Whaleshark" in reply)
        for (part in listOf("<script", "http://", "https://", "abc", state)) assertFalse(
            part,
            part in reply,
        )
        assertEquals("abc", withTimeout(5.seconds) { answer.await() }?.code)
        assertPortCloses(port)
        Unit
    }

    @Test
    fun onlyOneAnswerIsTaken() = runBlocking {
        val answer =
            async(start = CoroutineStart.UNDISPATCHED) {
                receiver.wait(state, issuer, issuerExpected = false)
            }
        val replies =
            List(4) {
                    async(kotlinx.coroutines.Dispatchers.IO) {
                        runCatching { send(request()) }.getOrDefault("")
                    }
                }
                .map { it.await() }
        assertEquals(1, replies.count { it.startsWith("HTTP/1.1 200") })
        assertEquals("abc", answer.await()?.code)
    }

    @Test
    fun atMostFourConnectionsAreOpenAndASlowOneIsClosed() = runBlocking {
        receiver.let {
            async(start = CoroutineStart.UNDISPATCHED) {
                it.wait(state, issuer, issuerExpected = false)
            }
        }
        val slow = List(4) { open().apply { getOutputStream().write("GET ".toByteArray()) } }
        Thread.sleep(200)
        open().use {
            it.soTimeout = 1000
            assertTrue(runCatching { it.getInputStream().read() }.getOrDefault(-1) == -1)
        }
        for (socket in slow) socket.use {
            it.soTimeout = 5000
            assertEquals(-1, runCatching { it.getInputStream().read() }.getOrDefault(-1))
        }
        val reply = send(request())
        assertTrue(reply, reply.startsWith("HTTP/1.1 200"))
    }

    @Test
    fun closingEndsTheWaitAndFreesThePort() = runBlocking {
        val answer =
            async(start = CoroutineStart.UNDISPATCHED) {
                receiver.wait(state, issuer, issuerExpected = false)
            }
        val waiting = open()
        receiver.close()
        assertNull(withTimeout(5.seconds) { answer.await() })
        assertPortCloses(port)
        waiting.use {
            it.soTimeout = 1000
            assertTrue(runCatching { it.getInputStream().read() }.getOrDefault(-1) == -1)
        }
        assertNull(receiver.wait(state, issuer, issuerExpected = false))
    }

    @Test
    fun otherAddressesOfThisComputerDoNotReachIt() {
        val others =
            NetworkInterface.getNetworkInterfaces()
                .asSequence()
                .flatMap { it.inetAddresses.asSequence() }
                .filter { it is Inet4Address && !it.isLoopbackAddress }
        for (address in others) assertThrows(IOException::class.java) {
            Socket().use { it.connect(java.net.InetSocketAddress(address, port), 500) }
        }
        assertThrows(IOException::class.java) {
            Socket().use { it.connect(java.net.InetSocketAddress("127.0.0.2", port), 500) }
        }
    }
}
