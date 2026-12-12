package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EventMessageListenerTest {
    private val server = FakeServer().apply { accept() }

    private fun directoryChanged(previous: Long, seq: Long) =
        """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":$previous,"seq":$seq,"entities":[]}}"""

    @Test
    fun everyEventIsDeliveredInStreamOrderKnownOrNot() {
        val seen = mutableListOf<String>()
        server.connection.addEventMessageListener { seen += it.name }
        server.send(
            directoryChanged(0, 1),
            """{"type":"event","name":"future.event","data":{"a":1}}""",
            directoryChanged(1, 2),
        )
        assertEquals(listOf("directory.changed", "future.event", "directory.changed"), seen)
    }

    @Test
    fun anUnknownEventCarriesItsData() {
        var event: Event? = null
        server.connection.addEventMessageListener { event = it }
        server.send("""{"type":"event","name":"future.event","data":{"a":1}}""")
        assertEquals(Event("future.event", JsonObject(mapOf("a" to JsonPrimitive(1)))), event)
    }

    @Test
    fun theKnownEventListenersSeeAnEventBeforeTheMessageListeners() {
        val order = mutableListOf<String>()
        server.connection.addEventMessageListener { order += "message" }
        server.connection.addEventListener { order += "known" }
        server.send(directoryChanged(0, 1))
        assertEquals(listOf("known", "message"), order)
    }

    @Test
    fun anInvalidKnownEventEndsTheConnectionAndIsNotDelivered() {
        val seen = mutableListOf<String>()
        server.connection.addEventMessageListener { seen += it.name }
        server.send(
            """{"type":"event","name":"directory.changed","data":{"epoch":"e","previous":2,"seq":2,"entities":[]}}"""
        )
        assertTrue(seen.isEmpty())
        val end = (server.connection.state.value as ConnectionState.Ended).end
        assertTrue("$end", end is ConnectionEnd.ProtocolError)
    }

    @Test
    fun noEventIsDeliveredAfterTheConnectionEnded() {
        val seen = mutableListOf<String>()
        server.connection.addEventMessageListener { seen += it.name }
        server.connection.close()
        server.send(directoryChanged(0, 1))
        assertTrue(seen.isEmpty())
    }
}
