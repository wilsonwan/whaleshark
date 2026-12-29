package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.*
import org.junit.Test

class SessionPortsTest {
    @Test
    fun olderListsStillReadAndAStopOnlyNamesTheSessionAndListener() {
        val examples = ExportedExamples.table("methods")
        val lists =
            examples.obj("ports.list").objects("result").map { SessionMethods.listPorts.result(it) }
        assertNull(lists.first().first().source)
        assertNull(lists.first().first().stopToken)
        assertEquals(SessionPort(8000, null), lists.first().last())
        assertEquals(
            SessionPort(
                4321,
                "http.server",
                source = "terminal",
                terminal = "t-4f2a9c1e",
                stopToken = "listener-a",
            ),
            lists.last().first(),
        )
        assertEquals("agent", lists.last().last().source)
        val stop = examples.obj("ports.stop").objects("params").single()
        assertEquals(stop, stopPort(stop.str("session"), "listener-a").params)
        for (bad in listOf("", "x".repeat(201))) {
            assertThrows(IllegalArgumentException::class.java) { stopPort("s", bad) }
            assertThrows(IllegalArgumentException::class.java) { stopPort(bad, "listener") }
        }
    }

    @Test
    fun aBadSourceOrIdentifierInvalidatesTheList() {
        val valid = buildJsonObject { put("port", 4321) }
        for ((name, value) in
            listOf(
                "source" to "folder",
                "terminal" to "with spaces",
                "terminal" to "a".repeat(65),
                "program" to "x".repeat(65),
                "stopToken" to "",
                "stopToken" to "x".repeat(201),
            )) {
            val data = buildJsonObject {
                putJsonArray("ports") { add(valid.with(name, JsonPrimitive(value))) }
            }
            assertThrows(JsonReadException::class.java) { SessionMethods.listPorts.result(data) }
        }
    }
}
