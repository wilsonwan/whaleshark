package io.github.wilsonwan.whaleshark

import org.junit.Assert.*
import org.junit.Test

class ThinkingFitTest {
    private fun fit(room: Int, stops: Int = 5) =
        thinkingFit(room, full = 130, short = 80, stops, wide = 196, narrowest = 24)

    @Test
    fun theWordDefaultGoesFirstThenTheSliderNarrowsThenItGoesBelow() {
        assertEquals(ThinkingFit(196, namesDefault = true), fit(326))
        assertEquals(ThinkingFit(196, namesDefault = false), fit(325))
        assertEquals(ThinkingFit(196, namesDefault = false), fit(276))
        assertEquals(ThinkingFit(195, namesDefault = false), fit(275))
        assertEquals(ThinkingFit(120, namesDefault = false), fit(200))
        assertEquals(ThinkingFit(199, namesDefault = true, below = true), fit(199))
    }

    @Test
    fun manyStopsNeverGetNarrowerThanTheirLeast() {
        assertEquals(ThinkingFit(240, namesDefault = true), fit(370, stops = 10))
        assertEquals(ThinkingFit(240, namesDefault = false), fit(320, stops = 10))
        assertEquals(ThinkingFit(319, namesDefault = true, below = true), fit(319, stops = 10))
    }

    @Test
    fun aTapPicksTheNearestStopInBothDirections() {
        assertEquals(listOf(0, 0, 1, 4, 4), listOf(-5f, 39f, 41f, 199f, 300f).map(::stop))
        assertEquals(4, stopAt(0f, 200, 5, rightToLeft = true))
        assertEquals(0, stopAt(199f, 200, 5, rightToLeft = true))
        assertEquals(0, stopAt(10f, 0, 5, rightToLeft = false))
    }

    private fun stop(x: Float) = stopAt(x, 200, 5, rightToLeft = false)
}
