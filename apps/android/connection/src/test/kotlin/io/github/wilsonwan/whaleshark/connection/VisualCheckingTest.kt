package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.Request
import io.github.wilsonwan.whaleshark.protocol.VisualEnd
import io.github.wilsonwan.whaleshark.protocol.VisualSeen
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val PAGE = "0190a5c8-1111-7000-8000-000000000001"

class VisualCheckingTest {
    private val server = ScriptedServer()
    private lateinit var link: FakeSshLink
    private val seen = VisualSeen(false, emptyList(), 0, VisualEnd.Drawn(300, 360, null))

    private suspend fun TestScope.connect(drawing: VisualDrawing?) {
        server.greeting = Hello(1, listOf("visualChecks"), AppInfo("whaleshark-server", "1"))
        server.answer = { request ->
            if (request.method == "pages.read") Reply.Success(request.id, page())
            else server.answerFromExamples(request)
        }
        link = FakeSshLink(server)
        val carrier = AttachCarrier(backgroundScope, link, link, { "desk" }, AttachLimits()) {}
        val session = ProtocolSession(carrier, { "desk" }, "1", visuals = drawing)
        carrier.start(ByteArray(0))
        link.server.greet()
        backgroundScope.launch { session.read(MutableSharedFlow()) }
        checkNotNull(session.start(DirectoryStore(backgroundScope)))
        backgroundScope.launch { session.answerVisualChecks() }
    }

    private fun page() = buildJsonObject {
        putJsonObject("page") {
            put("id", PAGE)
            put("title", "Chart")
            put("size", 3)
            put("removed", false)
            put("createdAt", 1)
            put("updatedAt", 1)
        }
        put("html", "one")
    }

    private fun ask(id: Long, width: Int = 360) {
        val params = buildJsonObject {
            put("session", "s")
            put("page", PAGE)
            put("width", width)
            put("pictureHeight", 0)
        }
        link.server.send(Request(id, "visual.check", params))
    }

    private fun cancel(id: Long) =
        link.server.send(Event("browser.cancel", buildJsonObject { put("id", id) }))

    private fun TestScope.answers(): Map<Long, String> {
        testScheduler.runCurrent()
        return server.received.filterIsInstance<Reply>().associate {
            it.id to if (it is Reply.Failure) it.error.code else "drawn"
        }
    }

    @Test
    fun appsNeedASuitableViewer() {
        assertEquals(announcedFeatures, phoneFeatures(null))
        assertEquals(announcedFeatures, phoneFeatures())
        val basic = VisualDrawing { _, _ -> seen }
        assertFalse("mcp-apps" in phoneFeatures(basic))
        val capable =
            object : VisualDrawing by basic {
                override val supportsMcpApps = true
            }
        assertEquals(announcedWithApps, phoneFeatures(capable))
    }

    private fun offered() = (server.received.first() as Hello).features

    @Test
    fun onlyAnAppThatDrawsOffersTheChecks() = runTest {
        connect(null)
        assertFalse("visualChecks" in offered())
        ask(1)
        assertEquals(emptyMap<Long, String>(), answers())
    }

    @Test
    fun theAppReadsThePageItselfAndAnswers() = runTest {
        val html = mutableListOf<String>()
        connect { _, read ->
            html += read().html
            seen
        }
        assertTrue("visualChecks" in offered())
        ask(3)
        assertEquals(mapOf(3L to "drawn"), answers())
        assertEquals(listOf("one"), html)
        val read = server.requests.single { it.method == "pages.read" }.params as JsonObject
        assertEquals(setOf("session", "page"), read.keys)
    }

    @Test
    fun oneThatCannotDrawSaysSoAtOnceAndReadsNothing() = runTest {
        connect { _, _ -> throw CannotDrawException() }
        ask(1)
        assertEquals(mapOf(1L to "failed"), answers())
        assertTrue(server.requests.none { it.method == "pages.read" })
        ask(2)
        assertEquals("failed", answers()[2])
    }

    @Test
    fun badRepeatedAndExtraRequestsStartNothing() = runTest {
        var started = 0
        connect { _, _ ->
            started++
            awaitCancellation()
        }
        ask(1, width = 10)
        for (id in 2L..6L) ask(id)
        ask(4)
        ask(1)
        val expected = mapOf(1L to ErrorCodes.INVALID_PARAMS, 6L to ErrorCodes.LIMIT_REACHED)
        assertEquals(expected, answers())
        assertEquals(4, started)
        cancel(3)
        testScheduler.runCurrent()
        ask(7)
        assertEquals(expected, answers())
        assertEquals(5, started)
    }

    @Test
    fun aCancelledCheckEndsWithoutAnAnswer() = runTest {
        connect { _, _ ->
            delay(5_000)
            seen
        }
        ask(1)
        ask(2)
        testScheduler.runCurrent()
        cancel(1)
        delay(6_000)
        assertEquals(mapOf(2L to "drawn"), answers())
    }

    @Test
    fun aCheckThatTakesTooLongTimesOut() = runTest {
        connect { _, _ -> awaitCancellation() }
        ask(1)
        testScheduler.runCurrent()
        delay(9_999)
        assertEquals(emptyMap<Long, String>(), answers())
        delay(2)
        assertEquals(mapOf(1L to ErrorCodes.TIMED_OUT), answers())
    }
}
