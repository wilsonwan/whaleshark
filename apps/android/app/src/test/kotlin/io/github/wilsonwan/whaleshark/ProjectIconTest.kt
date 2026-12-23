package io.github.wilsonwan.whaleshark

import org.junit.Assert.*
import org.junit.Test

class ProjectIconTest {
    @Test
    fun aTileShowsTheFirstLetter() {
        assertEquals("T", tileLetter("tidepool"))
        assertEquals("H", tileLetter("  .harbor"))
        assertEquals("É", tileLetter("école"))
    }
}
