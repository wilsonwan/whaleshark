package io.github.wilsonwan.whaleshark.theme

import androidx.activity.compose.setContent
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import io.github.wilsonwan.whaleshark.ShellFixture
import io.github.wilsonwan.whaleshark.TerminalLook
import io.github.wilsonwan.whaleshark.terminalLook
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ChangeColoursTest : ShellFixture() {
    private val changes =
        with(ColorTokens) {
            listOf(diffAddBg, diffAddFg, diffAddWord, diffDelBg, diffDelFg, diffDelWord)
        }
    private val other =
        with(ColorTokens) {
            listOf(diffBlueBg, diffBlueFg, diffBlueWord, diffOrangeBg, diffOrangeFg, diffOrangeWord)
        }
    private val own = ColourTheme("Moss", false, 0x9aa88f, 0xb4c0a8, 0x334422, 0x226644, 0x778866)

    private class Look(
        val colors: WhalesharkColors,
        val scheme: ColorScheme,
        val look: LookColors,
        val terminal: TerminalLook,
    )

    private fun looks(themes: ColourThemes): Map<Boolean, Look> {
        val found = mutableMapOf<Boolean, Look>()
        compose.activityRule.scenario.onActivity {
            it.setContent {
                for (dark in listOf(false, true)) WhalesharkTheme(dark, themes) {
                    found[dark] =
                        Look(
                            LocalWhalesharkColors.current,
                            MaterialTheme.colorScheme,
                            LocalLookColors.current,
                            terminalLook(),
                        )
                }
            }
        }
        compose.waitForIdle()
        return found
    }

    private fun TerminalLook.parts() = listOf(ground, text, selection, selectionText) + palette

    @Test
    fun theOriginalThemeChangesItsSixTokensAndNothingElse() {
        val before = looks(ColourThemes())
        val after = looks(ColourThemes(changes = ChangeColours.BLUE_ORANGE))
        for (dark in listOf(false, true)) {
            val (old, new) = before.getValue(dark) to after.getValue(dark)
            assertTrue(new.colors.original)
            for (token in ColorTokens.entries) {
                val from = other.getOrNull(changes.indexOf(token)) ?: token
                assertEquals(token.cssName, if (dark) from.dark else from.light, new.colors[token])
                assertEquals(
                    token.cssName,
                    if (dark) token.dark else token.light,
                    old.colors[token],
                )
            }
            assertEquals(old.look, new.look)
            assertEquals(old.scheme.toString(), new.scheme.toString())
            assertEquals(old.terminal.parts(), new.terminal.parts())
        }
    }

    @Test
    fun errorsAndOtherRolesKeepTheirColoursInEveryTheme() {
        for (name in presets.map { it.name }.distinct() + "own") {
            val themes = ColourThemes(name, name, mapOf("own" to own))
            val before = looks(themes)
            val after = looks(themes.copy(changes = ChangeColours.BLUE_ORANGE))
            for (dark in listOf(false, true)) {
                val (old, new) = before.getValue(dark) to after.getValue(dark)
                fun roles(scheme: ColorScheme) =
                    with(scheme) {
                        listOf(
                            errorContainer,
                            onErrorContainer,
                            tertiaryContainer,
                            onTertiaryContainer,
                            tertiaryFixed,
                            onTertiaryFixedVariant,
                        )
                    }
                assertEquals(name, roles(old.scheme), roles(new.scheme))
                assertEquals(name, old.look, new.look)
                assertEquals(name, old.terminal.parts(), new.terminal.parts())
                assertEquals(name, old.colors.original, new.colors.original)
            }
        }
    }

    private fun contrast(one: Color, two: Color): Float {
        val (low, high) = listOf(one.luminance(), two.luminance()).sorted()
        return (high + 0.05f) / (low + 0.05f)
    }

    @Test
    fun changesCanBeReadInBothPairsAndEveryTheme() {
        val themes = presets.map { it.name to it } + listOf("own" to own)
        for ((name, theme) in themes) for (pair in ChangeColours.entries) {
            val colors = theme.colors(pair)
            fun reads(text: ColorToken, ground: ColorToken) =
                assertTrue(
                    "$name $pair ${text.cssName} on ${ground.cssName}",
                    contrast(colors[text], colors[ground]) >= 4.5f,
                )
            with(ColorTokens) {
                for (ground in listOf(diffAddBg, diffDelBg, bgFill, bgSheet)) {
                    reads(diffAddFg, ground)
                    reads(diffDelFg, ground)
                }
                for (ground in listOf(diffAddBg, diffDelBg, diffAddWord, diffDelWord)) reads(
                    textPrimary,
                    ground,
                )
            }
        }
    }

    @Test
    fun blueAndOrangeAreAsOnTheDesktop() {
        val source =
            checkNotNull(javaClass.getResourceAsStream("/themes.json")).bufferedReader().use {
                it.readText()
            }
        for (item in Json.parseToJsonElement(source).jsonArray) {
            val example = item.jsonObject
            val expected = example["blueAndOrange"]?.jsonObject ?: continue
            val theme =
                checkNotNull(
                    readTheme(
                        example.getValue("theme"),
                        example["terminal"],
                        example["selection"],
                        example["syntax"],
                    )
                )
            val redAndGreen = example.getValue("tokens").jsonObject
            val colors = theme.colors(ChangeColours.BLUE_ORANGE)
            for ((name, value) in expected) {
                val token = ColorTokens.entries.single { it.cssName == name }
                val wanted =
                    if (value == redAndGreen[name]) theme.colors[token].toArgb()
                    else value.jsonPrimitive.content.drop(1).toInt(16)
                assertEquals(
                    "${theme.name} $name",
                    wanted and RGB_BITS,
                    colors[token].toArgb() and RGB_BITS,
                )
            }
        }
    }
}
