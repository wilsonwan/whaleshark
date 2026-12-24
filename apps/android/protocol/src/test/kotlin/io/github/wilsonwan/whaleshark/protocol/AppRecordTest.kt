package io.github.wilsonwan.whaleshark.protocol

import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TestTimeSource
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppRecordTest {
    private val trace = "4bf92f3577b34da6a3ce929d0e0e4736"
    private val span = "00f067aa0ba902b7"
    private val clock = TestTimeSource()
    private var ended = 0
    private val record = AppRecord({ 1000 }, clock) { ended++ }

    private suspend fun taken(): List<JsonObject> {
        var entries = emptyList<JsonObject>()
        record.handOver { call ->
            entries = call.params.objects("entries")
            true
        }
        return entries
    }

    private fun entry(work: AppWork, vararg fields: Pair<String, Any>) =
        JsonObject(
            mapOf(
                "trace" to JsonPrimitive(work.id.trace),
                "span" to JsonPrimitive(work.id.span),
                "start" to JsonPrimitive(1000),
            ) +
                fields.associate { (key, value) ->
                    key to
                        when (value) {
                            is Number -> JsonPrimitive(value)
                            is Boolean -> JsonPrimitive(value)
                            else -> JsonPrimitive("$value")
                        }
                }
        )

    @Test
    fun aTraceReadsBackAndNothingElseDoes() {
        assertEquals("00-$trace-$span-01", Trace(trace, span).toString())
        val made = Trace.new()
        assertEquals(made, Trace.read("$made"))
        assertEquals(made.trace, Trace.new(made).trace)
        assertNotEquals(made.span, Trace.new(made).span)
        for (other in
            listOf(
                "",
                "01-$trace-$span-01",
                "00-${trace.uppercase()}-$span-01",
                "00-${"0".repeat(32)}-$span-01",
                "00-$trace-${"0".repeat(16)}-01",
                "00-$trace-$span-01-more",
            )) assertNull(other, Trace.read(other))
    }

    @Test
    fun onlyACallInATracedContextCarriesATrace() = runTest {
        val server = FakeServer()
        server.accept()
        val calls =
            launch(start = CoroutineStart.UNDISPATCHED) {
                launch(start = CoroutineStart.UNDISPATCHED) { server.connection.ping() }
                withContext(Traced(Trace(trace, span))) { server.connection.ping() }
            }
        val (without, with) = server.sent.takeLast(2)
        assertFalse("trace" in without)
        assertEquals("00-$trace-$span-01", with.string("trace"))
        calls.cancel()
    }

    @Test
    fun workIsMeasuredWithItsPartsAndHandedOverOnce() = runTest {
        val connect = record.start(AppOperation.CONNECT)
        val reach = record.start(AppOperation.STEP, connect, AppStep.REACH)
        clock += 250.milliseconds
        reach.end()
        assertEquals(0, ended)
        clock += 750.milliseconds
        connect.end(AppErrors.TIMEOUT)
        connect.cancel()
        assertEquals(1, ended)
        assertEquals(
            listOf(
                entry(
                    reach,
                    "parent" to connect.id.span,
                    "operation" to "app_step",
                    "step" to "reach",
                    "seconds" to 0.25,
                ),
                entry(
                    connect,
                    "operation" to "app_connect",
                    "seconds" to 1.0,
                    "error" to "timeout",
                ),
            ),
            taken(),
        )
        assertEquals(emptyList<JsonObject>(), taken())
    }

    @Test
    fun whatNoServerTookIsKeptForTheNextTimeTheLatestOnly() = runTest {
        record.start(AppOperation.CONNECT).end()
        record.handOver {
            record.start(AppOperation.SEND).end()
            false
        }
        val lost = runCatching { record.handOver { error("The connection ended") } }
        assertTrue(lost.isFailure)
        assertEquals(
            listOf("app_connect", "app_send"),
            taken().map { it.string("operation") },
        )
        repeat(AppRecord.MAX_ENTRIES) { record.start(AppOperation.CONNECT).end() }
        record.start(AppOperation.SEND).end()
        val last = taken()
        assertEquals(AppRecord.MAX_ENTRIES, last.size)
        assertEquals("app_send", last.last().string("operation"))
    }
}
