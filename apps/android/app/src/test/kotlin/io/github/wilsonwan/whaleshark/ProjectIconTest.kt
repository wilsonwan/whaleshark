package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.theme.ColorTokens
import org.junit.Assert.*
import org.junit.Test

class ProjectIconTest {
    @Test
    fun aTileKeepsItsColourAndShowsTheFirstLetter() {
        assertEquals(ColorTokens.project3.light, tileColor("api"))
        assertEquals(ColorTokens.project7.light, tileColor("tidepool"))
        assertEquals(ColorTokens.project11.light, tileColor("Ünïcode"))
        val names = listOf("tidepool", "harbor-api", "orchard", "lantern", "field-notes", "kelp")
        assertTrue(names.map(::tileColor).distinct().size > 2)
        assertEquals("T", tileLetter("tidepool"))
        assertEquals("H", tileLetter("  .harbor"))
        assertEquals("É", tileLetter("école"))
    }
}
