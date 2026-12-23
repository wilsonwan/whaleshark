package io.github.wilsonwan.whaleshark.hub

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

class SoundLimitTest {
    private var now = 0L
    private val limit = SoundLimit { now }

    private fun ringsWithin(minutes: Int): Int {
        val end = now + minutes * MINUTE
        var rung = 0
        while (now < end) {
            if (limit.rings(LAMP)) rung++
            now += MINUTE / 6
        }
        return rung
    }

    @Test
    fun aComputerThatSendsAllTheTimeRingsAFewTimes() {
        assertEquals(3, ringsWithin(5))
        assertEquals(7, ringsWithin(55))
        assertEquals(30, ringsWithin(23 * 60))
        assertTrue(ringsWithin(60) > 0)
    }

    @Test
    fun oneComputerDoesNotQuietenAnother() {
        repeat(20) { limit.rings(LAMP) }
        assertFalse(limit.rings(LAMP))
        assertTrue(limit.rings(KILN))
    }
}
