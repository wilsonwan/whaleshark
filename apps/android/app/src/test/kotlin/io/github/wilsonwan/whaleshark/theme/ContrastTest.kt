package io.github.wilsonwan.whaleshark.theme

import androidx.activity.compose.setContent
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import io.github.wilsonwan.whaleshark.ShellFixture
import io.github.wilsonwan.whaleshark.TerminalLook
import io.github.wilsonwan.whaleshark.terminalLook
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ContrastTest : ShellFixture() {
    private fun contrast(one: Color, other: Color): Float {
        val (dark, light) = listOf(one.luminance(), other.luminance()).sorted()
        return (light + 0.05f) / (dark + 0.05f)
    }

    @Test
    fun ansiBlackRemainsReadableOnAMidGreyLightTheme() {
        val grey = presets.first { !it.dark }.copy(background = 0xaaaaaa, text = 0)
        val themes = ColourThemes(light = "grey", own = mapOf("grey" to grey))
        lateinit var look: TerminalLook
        compose.activityRule.scenario.onActivity {
            it.setContent { WhalesharkTheme(false, themes) { look = terminalLook() } }
        }
        compose.waitForIdle()
        assertEquals(Color(0xffaaaaaa), look.ground)
        assertEquals(Color.Black, look.palette.first())
        assertTrue(contrast(look.palette.first(), look.ground) >= 4.5f)
    }

    @Test
    fun textAndTheColoursOfStatesCanBeReadOnEveryBackground() {
        val looks = mutableMapOf<Boolean, LookColors>()
        compose.activityRule.scenario.onActivity {
            it.setContent { for (dark in listOf(false, true)) looks[dark] = lookColors(dark) }
        }
        compose.waitForIdle()
        assertEquals(setOf(false, true), looks.keys)
        for ((dark, look) in looks) {
            val colors = WhalesharkColors(dark)
            val words = listOf(ColorTokens.textPrimary, ColorTokens.textMuted)
            val states =
                listOf(
                    ColorTokens.statusApprBadgeFg,
                    ColorTokens.statusError,
                    ColorTokens.statusDone,
                    ColorTokens.githubOpen,
                    ColorTokens.githubMerged,
                    ColorTokens.githubClosed,
                    ColorTokens.accent,
                )
            val grounds =
                listOf(look.page, look.sheet, look.group).associateWith { words + states } +
                    listOf(look.button, look.quiet, look.raised, look.box).associateWith { words }
            for ((ground, tokens) in grounds) for (token in tokens) {
                val least = if (ground == look.page && token in states) 4.3f else 4.5f
                val found = contrast(colors[token], ground)
                assertTrue("${token.cssName} on $ground, dark=$dark: $found", found >= least)
            }
        }
    }
}
