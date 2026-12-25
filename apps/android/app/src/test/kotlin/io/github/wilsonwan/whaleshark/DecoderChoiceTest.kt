package io.github.wilsonwan.whaleshark

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DecoderChoiceTest {
    private val names = listOf("chip", "software")
    private val choice = DecoderChoice()

    @Test
    fun thePhonesOwnOrderComesFirst() {
        assertEquals("chip", choice.of(names))
        assertNull(choice.of(emptyList()))
    }

    @Test
    fun aDecoderThatDrewNothingGivesWayToTheNext() {
        choice.drewNothing("chip")
        assertEquals("software", choice.of(names))
        choice.drewNothing("software")
        assertEquals("chip", choice.of(names))
    }

    @Test
    fun aPictureClearsWhatADecoderMissedBefore() {
        choice.drewNothing("chip")
        choice.drew("chip")
        assertEquals("chip", choice.of(names))
    }
}
