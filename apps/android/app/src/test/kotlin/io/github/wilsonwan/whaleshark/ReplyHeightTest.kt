package io.github.wilsonwan.whaleshark

import org.junit.Assert.*
import org.junit.Test

class ReplyHeightTest {
    private val height = ReplyHeight(400, 60)
    private var now = 0L

    private fun measure(value: Int, after: Long = 16) {
        now += after
        height.measured(value, now)
    }

    @Test
    fun aPageIsCutOnlyWhenMoreThanTheSlackIsLeftOver() {
        assertEquals(461, height.limit)
        for ((content, frame) in listOf(0 to 0, 80 to 80, 400 to 400, 460 to 460, 461 to 400)) {
            measure(content)
            assertEquals(frame, height.frame)
            assertEquals(content == 461, height.isCut)
        }
    }

    @Test
    fun aHeightThatOnlyGrowsOrChangesNowAndThenIsFollowed() {
        for (content in 1..200) measure(content)
        repeat(20) { measure(if (it % 2 == 0) 100 else 200, after = 1500) }
        assertNull(height.held)
        assertEquals(200, height.frame)
    }

    @Test
    fun aHeightThatGoesUpAndDownWithItsFrameStandsStillUntilTouched() {
        repeat(6) { measure(if (it % 2 == 0) 100 else 200) }
        assertEquals(200, height.held)
        assertTrue(height.touched())
        assertNull(height.held)
        measure(120)
        assertEquals(120, height.frame)
        assertFalse(height.touched())
    }

    @Test
    fun aGivenHeightStays() {
        height.hold(320)
        assertFalse(height.touched())
        assertEquals(320, height.held)
    }
}
