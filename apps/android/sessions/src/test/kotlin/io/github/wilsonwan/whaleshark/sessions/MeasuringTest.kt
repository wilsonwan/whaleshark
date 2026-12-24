package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.AppRecord
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class MeasuringTest {
    private val ids = listOf("s", "t")

    private suspend fun FakeMachine.again() = apply {
        drop()
        features = features + AppRecord.FEATURE
        connect()
    }

    private suspend fun FakeMachine.measured(): List<JsonObject> {
        var entries = emptyList<JsonObject>()
        record.handOver { call ->
            entries = call.params.getValue("entries").jsonArray.map { it.jsonObject }
            true
        }
        return entries
    }

    private fun FakeMachine.trace(method: String) = calls.last { it.method == method }.trace

    @Test
    fun openingASessionIsMeasuredUntilItIsThere() = runTest {
        val machine = fake(ids, listOf(row(1))).again()
        val actions = testActions(machine)
        val gate = machine.hold("timeline.subscribe")
        val store = actions.open("s")
        settle()
        assertEquals(emptyList<JsonObject>(), machine.measured())
        gate.complete(Unit)
        settle()
        val entry = machine.measured().single()
        val trace = checkNotNull(machine.trace("timeline.subscribe"))
        assertEquals("app_open_session", entry.string("operation"))
        assertEquals("s", entry.string("session"))
        assertEquals(trace.trace to trace.span, entry.string("trace") to entry.string("span"))
        assertFalse("error" in entry)
        store.leave()
        actions.open("s")
        settle()
        assertNull(machine.trace("timeline.subscribe"))
        assertEquals(emptyList<JsonObject>(), machine.measured())
    }

    @Test
    fun anOpeningThatIsLeftOrLostSaysSo() = runTest {
        val machine = fake(ids).again()
        val actions = testActions(machine)
        machine.hold("timeline.subscribe")
        val left = actions.open("s")
        settle()
        left.leave()
        settle()
        assertEquals("true", machine.measured().single().string("cancelled"))
        machine.hold("timeline.subscribe")
        actions.open("t")
        settle()
        machine.drop()
        settle()
        assertEquals("connection_lost", machine.measured().single().string("error"))
    }

    @Test
    fun sendingIsMeasuredUntilTheServerTookItOrRefusedIt() = runTest {
        val machine = fake().again()
        val actions = testActions(machine)
        val source = machine.state.value as MachineState.Connected
        actions.write(source) { send("s", "zebrafish") }
        val sent = machine.measured().single()
        assertEquals(machine.trace("sessions.send")?.span, sent.string("span"))
        assertFalse("error" in sent)
        machine.failNext("sessions.send", "limit_reached", "zebrafish")
        actions.write(source) { send("s", "zebrafish") }
        val refused = machine.measured().single()
        assertEquals("app_send", refused.string("operation"))
        assertEquals("limit_reached", refused.string("error"))
        assertFalse("zebrafish" in "$sent$refused")
    }

    @Test
    fun anOlderServerGetsNoTraceAndNoMeasures() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        actions.open("s")
        settle()
        assertNotNull(machine.calls.last { it.method == "timeline.subscribe" })
        assertNull(machine.trace("timeline.subscribe"))
        assertEquals(emptyList<JsonObject>(), machine.measured())
    }
}
