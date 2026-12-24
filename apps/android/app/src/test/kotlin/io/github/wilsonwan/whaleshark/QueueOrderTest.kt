package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.QueueEntry
import org.junit.Assert.assertEquals
import org.junit.Test

class QueueOrderTest {
    private fun entry(id: Char) = QueueEntry("$id", "follow-up", "$id", 0, emptyList())

    private fun list(ids: String) = ids.map(::entry)

    private fun List<QueueEntry>.ids() = joinToString("") { it.id }

    private fun List<QueueEntry>.removed(id: Char) = entry(id).let { RemovedEntry(it, after(it)) }

    @Test
    fun aMessageGoesBeforeTheNamedOneOrToTheEnd() {
        assertEquals("cab", list("abc").moved(entry('c'), "a").ids())
        assertEquals("bca", list("abc").moved(entry('a'), null).ids())
        assertEquals("bca", list("abc").moved(entry('a'), "gone").ids())
    }

    @Test
    fun removedMessagesReturnToTheirPlacesInAnyOrder() {
        val b = list("abcd").removed('b')
        val c = list("abcd").removed('c')
        assertEquals("abcd", list("ad").putBack(listOf(b, c)).ids())
        assertEquals("abcd", list("ad").putBack(listOf(c, b)).ids())
        assertEquals("aeb", list("ae").putBack(listOf(b)).ids())
        assertEquals("abcd", list("abcd").putBack(listOf(b)).ids())
    }

    @Test
    fun aMessageThatTheOrderDoesNotNameComesLast() {
        assertEquals("cabd", list("abcd").inOrder(listOf("c", "a", "b")).ids())
        assertEquals("abcd", list("abcd").inOrder(null).ids())
    }
}
