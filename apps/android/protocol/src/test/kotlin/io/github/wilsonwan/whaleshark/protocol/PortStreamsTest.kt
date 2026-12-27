package io.github.wilsonwan.whaleshark.protocol

import java.nio.ByteBuffer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PortStreamsTest {
    private val controls = mutableListOf<String>()
    private val sent = mutableListOf<Pair<Long, ByteArray>>()
    private var slow: CompletableDeferred<Unit>? = null
    private val streams =
        PortStreams({ controls += it.decodeToString(5, it.size) }) {
            slow?.await()
            sent += ByteBuffer.wrap(it, 5, 4).int.toLong() to it.copyOfRange(9, it.size)
        }

    private fun told(text: String) =
        streams.receive(checkNotNull(readStreamFrame(3, text.encodeToByteArray())))

    private fun data(stream: Int, vararg bytes: Byte) =
        streams.receive(
            checkNotNull(
                readStreamFrame(
                    4,
                    ByteBuffer.allocate(4 + bytes.size).putInt(stream).put(bytes).array(),
                )
            )
        )

    private fun last() = Json.parseToJsonElement(controls.last()).jsonObject.toString()

    private fun TestScope.opened(id: Int = 1): PortStream {
        val opening = opening()
        told("""{"type":"result","stream":$id,"code":"ok"}""")
        runCurrent()
        return opening.getCompleted()
    }

    private fun TestScope.opening(): Deferred<PortStream> =
        backgroundScope.async(start = CoroutineStart.UNDISPATCHED) { streams.open("s", 5173) }

    private suspend inline fun <reified T : Throwable> thrown(block: () -> Unit): T {
        try {
            block()
        } catch (e: Throwable) {
            return e as T
        }
        throw AssertionError("Nothing was thrown")
    }

    @Test
    fun explicitLinksRequestOnlyTheirOwnFamily() = runTest {
        for ((index, family) in listOf(4, 6).withIndex()) {
            backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
                streams.open("s", 5173, family = family)
            }
            val id = index + 1
            assertEquals(
                """{"type":"open","stream":$id,"session":"s","port":5173,"family":$family}""",
                controls.last(),
            )
        }
    }

    @Test
    fun aStreamCarriesBytesBothWaysAndGivesBackWhatWasTaken() = runTest {
        val stream = opened()
        assertEquals("""{"type":"open","stream":1,"session":"s","port":5173}""", controls.single())
        stream.write(byteArrayOf(1, 2))
        assertEquals(1L, sent.single().first)
        assertArrayEquals(byteArrayOf(1, 2), sent.single().second)
        data(1, 3, 4)
        assertArrayEquals(byteArrayOf(3, 4), stream.read())
        assertEquals(1, controls.size)
        told("""{"type":"credit","stream":1,"bytes":2}""")
        told("""{"type":"end","stream":1}""")
        assertNull(stream.read())
        assertEquals("""{"type":"credit","stream":1,"bytes":2}""", last())
        stream.end()
        assertEquals("""{"type":"end","stream":1}""", last())
        stream.close()
        assertEquals(3, controls.size)
    }

    @Test
    fun aRefusalSaysWhy() = runTest {
        val opening = backgroundScope.async {
            thrown<PortRefusedException> { streams.open("s", 1) }
        }
        runCurrent()
        told("""{"type":"result","stream":1,"code":"forwarding_disabled"}""")
        assertEquals("forwarding_disabled", opening.await().code)
        assertEquals(1, controls.size)
    }

    @Test
    fun aWriteWaitsForTheWindowOfItsStreamAndTheShareOfAll() = runTest {
        val streams = List(4) { opened(it + 1) }
        val large = ByteArray(100_000)
        val writing = streams.map { launch { it.write(large) } }
        runCurrent()
        fun onItsWay(id: Long) = sent.filter { it.first == id }.sumOf { it.second.size }
        assertEquals(64 * 1024, onItsWay(1))
        assertTrue((1L..4).sumOf { maxOf(0, onItsWay(it) - 2048) } <= 128 * 1024)
        assertEquals(2048, onItsWay(4))
        var given = 0
        while (writing.any { it.isActive }) {
            for (id in 1L..4) {
                val part = minOf(65536, onItsWay(id) - returned.getOrDefault(id, 0))
                if (part == 0) continue
                returned.merge(id, part, Int::plus)
                told("""{"type":"credit","stream":$id,"bytes":$part}""")
            }
            runCurrent()
            check(given++ < 100)
        }
        assertEquals(List(4) { large.size }, (1L..4).map(::onItsWay))
        assertFalse(controls.any { "reset" in it })
    }

    @Test
    fun aStreamToAComputerNamesOnlyThatAndHasAWindowOfItsOwn() = runTest {
        val opening =
            backgroundScope.async(start = CoroutineStart.UNDISPATCHED) {
                streams.openComputer("lamp")
            }
        assertEquals("""{"type":"open-computer","stream":1,"computer":"lamp"}""", last())
        told("""{"type":"result","stream":1,"code":"ok"}""")
        val lamp = opening.await()
        val writing = launch { lamp.write(ByteArray(300_000)) }
        val port = opened(2)
        launch { port.write(ByteArray(100_000)) }
        runCurrent()
        fun onItsWay(id: Long) = sent.filter { it.first == id }.sumOf { it.second.size }
        assertEquals(256 * 1024, onItsWay(1))
        assertEquals("a port has as much as without it", 64 * 1024, onItsWay(2))
        repeat(16) { data(1, *ByteArray(16384)) }
        assertFalse(controls.any { "reset" in it })
        told("""{"type":"credit","stream":1,"bytes":${256 * 1024}}""")
        writing.join()
        assertEquals(300_000, onItsWay(1))
        told("""{"type":"credit","stream":2,"bytes":65536}""")
        runCurrent()
        data(1, 1)
        assertTrue("""{"type":"reset","stream":1}""" in controls)
    }

    private val returned = mutableMapOf<Long, Int>()

    @Test
    fun aStreamThatIsGivenUpIsResetAndForgotten() = runTest {
        val opening = opening()
        opening.cancel()
        runCurrent()
        assertEquals("""{"type":"reset","stream":1}""", last())
        told("""{"type":"result","stream":1,"code":"ok"}""")
        val stream = opened(2)
        val reading = async { thrown<PortClosedException> { stream.read() } }
        runCurrent()
        told("""{"type":"reset","stream":2}""")
        assertFalse(reading.await().connectionEnded)
        thrown<PortClosedException> { stream.write(byteArrayOf(1)) }
        stream.close()
        assertEquals(1, controls.count { "reset" in it })
    }

    @Test
    fun aServerThatBreaksTheRulesLosesOnlyThatStream() = runTest {
        for ((index, wrong) in
            listOf<(Int) -> Unit>(
                    { told("""{"type":"credit","stream":$it,"bytes":1}""") },
                    { told("""{"type":"result","stream":$it,"code":"ok"}""") },
                    { told("""{"type":"later","stream":$it}""") },
                    {
                        told("""{"type":"end","stream":$it}""")
                        data(it, 1)
                    },
                    { stream -> repeat(5) { data(stream, *ByteArray(16384)) } },
                )
                .withIndex()) {
            opened(index + 1)
            wrong(index + 1)
            assertEquals("""{"type":"reset","stream":${index + 1}}""", last())
        }
        assertArrayEquals(
            byteArrayOf(7),
            opened(6).also { data(6, 7) }.read(),
        )
    }

    @Test
    fun theEndOfTheConnectionEndsEveryStream() = runTest {
        val stream = opened()
        val opening = async { thrown<PortClosedException> { streams.open("s", 1) } }
        runCurrent()
        val reading =
            async(start = CoroutineStart.UNDISPATCHED) {
                thrown<PortClosedException> { stream.read() }
            }
        streams.close()
        assertTrue(reading.await().connectionEnded)
        assertTrue(thrown<PortClosedException> { stream.write(byteArrayOf(1)) }.connectionEnded)
        assertTrue(opening.await().connectionEnded)
        thrown<PortClosedException> { streams.open("s", 1) }
        assertEquals(2, controls.size)
    }

    @Test
    fun aFrameWithoutAStreamIsNotRead() {
        assertNull(readStreamFrame(4, ByteArray(5)))
        assertNull(readStreamFrame(4, byteArrayOf(0, 0, 0, 1)))
        for (text in
            listOf("{", "[]", "{}", """{"type":"end","stream":0}""", "x".repeat(3000))) assertNull(
            text,
            readStreamFrame(3, text.encodeToByteArray()),
        )
    }

    @Test
    fun aConnectionReadsStreamsOnlyWhenBothSidesHaveThem() = runTest {
        for (offered in listOf(true, false)) {
            val written = mutableListOf<ByteArray>()
            val ports = PortStreams(written::add) {}
            val connection = ClientConnection(written::add, "1", listOf(PORT_STREAMS), ports)
            connection.open()
            val features = if (offered) "\"$PORT_STREAMS\"" else ""
            connection.receive(
                wirePreamble +
                    messageFrame(
                        """{"type":"hello","protocol":1,"features":[$features],"app":{"name":"s","version":"1"}}"""
                    )
            )
            connection.receive(encodeFrame(3, "{}".encodeToByteArray()))
            assertEquals(offered, connection.state.value is ConnectionState.Ended)
        }
    }
}
