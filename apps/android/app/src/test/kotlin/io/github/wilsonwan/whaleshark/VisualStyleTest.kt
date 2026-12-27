package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

@RunWith(RobolectricTestRunner::class)
class VisualStyleTest {
    private val context = RuntimeEnvironment.getApplication()
    private val colours = visualColours(context)
    private val start = visualStart(context)

    @Test
    fun hasEveryVariableOfTheProtocolAndNoOther() {
        val source = System.getProperty("whaleshark.visualStyle")!!
        val names = Regex("\"(--[a-z0-9-]+)\"").findAll(source).map { it.groupValues[1] }.toSet()
        assertTrue(names.size > 15)
        assertEquals(names, colours.keys + visualRest.keys)
    }

    @Test
    fun theStyleComesFirstAndLosesToEveryRuleOfThePage() {
        assertTrue(
            start.startsWith("<!doctype html><style id=\"whaleshark-theme\">@layer whaleshark{")
        )
        assertTrue(start.endsWith("}</style>"))
        val open = start.count { it == '{' }
        assertEquals(open, start.count { it == '}' })
        for (rule in
            listOf(
                "color-scheme:light dark",
                "background:transparent",
                "color:var(--text)",
                "font-family:var(--font)",
                "font-size:16.5px",
                "line-height:1.5",
                "body{margin:0}",
            )) assertTrue(rule, rule in start)
        assertFalse("!important" in start)
    }

    @Test
    fun holdsTheColoursOfBothThemes() {
        val (light, dark) = start.split("@media(prefers-color-scheme:dark)")
        fun css(colour: Color): String {
            val parts = listOf(colour.red, colour.green, colour.blue, colour.alpha)
            return "#" + parts.joinToString("") { "%02x".format(Math.round(it * 255)) }
        }
        for ((name, colour) in colours) {
            assertTrue(name, "$name:${css(colour.light)}" in light)
            assertTrue(name, "$name:${css(colour.dark)}" in dark)
        }
    }

    private fun contrast(one: Color, other: Color): Float {
        val (low, high) = listOf(one.luminance(), other.luminance()).sorted()
        return (high + 0.05f) / (low + 0.05f)
    }

    @Test
    fun theChosenPartOfABarStandsOutInTheDarkTheme() {
        val chosen = Color(context.getColor(R.color.look_raised_dark))
        val found = contrast(chosen, Color(context.getColor(R.color.look_track_dark)))
        assertTrue("$found", found >= 1.4f)
    }

    @Test
    fun chartColoursStandOutFromTheSheet() {
        val sheet = colours.getValue("--bg")
        for (number in 1..6) {
            val chart = colours.getValue("--chart-$number")
            for ((colour, ground) in listOf(chart.light to sheet.light, chart.dark to sheet.dark)) {
                val found = contrast(colour, ground)
                assertTrue("--chart-$number: $found", found >= 3f)
            }
        }
    }
}
