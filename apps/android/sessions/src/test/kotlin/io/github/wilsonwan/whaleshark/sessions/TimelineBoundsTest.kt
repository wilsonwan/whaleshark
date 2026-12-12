package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.Cursor
import io.github.wilsonwan.whaleshark.protocol.encodedBytes
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TimelineBoundsTest {
    private fun large(index: Int): JsonObject {
        val item = row(index).with("future", JsonPrimitive(""))
        val space = 1024 * 1024 - item.toString().length
        return item.with("future", JsonPrimitive("é".repeat(space / 2) + "x".repeat(space % 2)))
    }

    @Test
    fun liveCountAndReadingBackDropOppositeEnds() = runTest {
        val machine = fake(rows = (1..60).map { row(it) })
        val store = SessionActions(machine, "Demo", backgroundScope).open("s")
        settle()
        for (chunk in (61..1010).chunked(50)) machine.publish(
            "s",
            *chunk.map { row(it) }.toTypedArray(),
        )
        settle()
        assertEquals(1000, store.view.items.size)
        assertEquals(11L, store.view.items.first().seq)
        machine.publish("s", row(1011))
        settle()
        assertEquals(1000, store.view.items.size)
        assertEquals(12L, store.view.items.first().seq)
        assertTrue(store.view.current && store.view.older)
        store.loadOlder()
        settle()
        assertEquals(12L, machine.calls("timeline.fetch").single().number("before"))
        assertEquals((1L..1000L).toList(), store.view.items.map { it.seq })
        assertTrue(store.view.detached)
        assertFalse(store.view.current || store.view.older)
        assertEquals(Cursor(machine.epoch, 1011), store.view.cursor)
        assertEquals(1, machine.unsubscribes.size)
        machine.drop()
        machine.connect()
        settle()
        assertTrue(store.view.detached)
        assertEquals(1, machine.subscribes.size)
        store.returnToLatest()
        settle()
        assertFalse("cursor" in machine.subscribes.last())
        assertTrue(store.view.current && !store.view.detached)
        assertEquals((962L..1011L).toList(), store.view.items.map { it.seq })
    }

    @Test
    fun pagingCanContinueWhileDetached() = runTest {
        val machine = fake(rows = (1..1100).map { row(it) })
        val store = SessionActions(machine, "Demo", backgroundScope).open("s")
        settle()
        repeat(19) {
            store.loadOlder()
            settle()
        }
        assertEquals(1000, store.view.items.size)
        assertTrue(store.view.current)
        store.loadOlder()
        settle()
        assertTrue(store.view.detached && store.view.older)
        assertEquals(51L, store.view.items.first().seq)
        store.loadOlder()
        settle()
        assertEquals((1L..1000L).toList(), store.view.items.map { it.seq })
        assertEquals(1, machine.unsubscribes.size)
    }

    @Test
    fun bytesIncludeUnknownFieldsBeforeTheyAreDropped() = runTest {
        val machine = fake()
        val store = SessionActions(machine, "Demo", backgroundScope).open("s")
        settle()
        for (index in 1..16) machine.publish("s", large(index))
        settle()
        assertEquals(16 * 1024 * 1024, store.view.items.sumOf { it.encodedBytes })
        assertFalse(store.view.older)
        machine.publish("s", row(17))
        settle()
        assertEquals((2L..17L).toList(), store.view.items.map { it.seq })
        assertTrue(store.view.older && store.view.current)
        store.loadOlder()
        settle()
        assertTrue(store.view.detached)
        assertEquals((1L..16L).toList(), store.view.items.map { it.seq })
        assertEquals(1, machine.unsubscribes.size)
        store.returnToLatest()
        settle()
        assertFalse("cursor" in machine.subscribes.last())
        assertTrue(store.view.current)
        assertEquals(17L, store.view.items.last().seq)
    }

    @Test
    fun waitingCountOverflowsOnlyAfterOneThousandAndCoalesces() = runTest {
        for (count in listOf(1000, 1001, 2300)) {
            val machine = fake(rows = listOf(row(1)))
            val gate = machine.hold("timeline.subscribe")
            val store = SessionActions(machine, "Demo", backgroundScope).open("s")
            settle()
            repeat(count) { machine.emit(change(0, 1)) }
            machine.call("ping", JsonObject(emptyMap()))
            assertEquals(1, machine.subscribes.size)
            gate.complete(Unit)
            settle()
            assertEquals(if (count == 1000) 1 else 2, machine.subscribes.size)
            assertTrue(store.view.current)
        }
    }

    @Test
    fun compactEventBytesIncludeTheEnvelopeAndUnknownData() = runTest {
        val machine = fake(rows = listOf(row(1)))
        val gate = machine.hold("timeline.subscribe")
        val store = SessionActions(machine, "Demo", backgroundScope).open("s")
        settle()
        val event = change(0, 1)
        val large =
            event.copy(data = event.data.with("future", JsonPrimitive("é".repeat(4 * 1024 * 1024))))
        repeat(2) { machine.emit(large) }
        machine.call("ping", JsonObject(emptyMap()))
        assertEquals(1, machine.subscribes.size)
        gate.complete(Unit)
        settle()
        assertEquals(2, machine.subscribes.size)
        assertEquals(1L, machine.subscribes.last().getValue("cursor").jsonObject.number("seq"))
        assertTrue(store.view.current)
    }
}
