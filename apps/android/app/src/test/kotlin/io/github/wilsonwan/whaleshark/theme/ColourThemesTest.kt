package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ColourThemesTest {
    @Test
    fun deletedAndOtherModeThemesFallBackWithoutRewritingTheChoice() {
        val theme = presets.first { it.name == "Midnight" }.copy(name = "Night")
        val themes = ColourThemes("mine", "mine", mapOf("mine" to theme))
        assertTrue(themes[false].original)
        assertSame(theme, themes.chosen(true))
        assertTrue(themes.copy(own = emptyMap())[true].original)
        assertNull(readTheme(JsonNull))
        assertNull(readTheme(JsonObject(emptyMap())))
    }

    @Test
    fun desktopExamplesMatchEveryTokenAndRemainReadable() {
        val source =
            checkNotNull(javaClass.getResourceAsStream("/themes.json")).bufferedReader().use {
                it.readText()
            }
        for (item in Json.parseToJsonElement(source).jsonArray) {
            val example = item.jsonObject
            val theme = checkNotNull(readTheme(example.getValue("theme"), example["terminal"]))
            val builtIn = example.getValue("builtIn").jsonPrimitive.boolean
            val palette =
                if (builtIn) presets.single { it.name == theme.name && it.dark == theme.dark }
                else theme
            val colors = palette.colors
            val expected = example.getValue("tokens").jsonObject
            for (token in ColorTokens.entries) {
                val original = if (theme.dark) token.dark else token.light
                val value =
                    expected[token.cssName]?.jsonPrimitive?.content?.drop(1)?.toInt(16)
                        ?: original.toArgb()
                assertEquals(
                    "${theme.name} ${token.cssName}",
                    value and 0xffffff,
                    colors[token].toArgb() and 0xffffff,
                )
            }
            val page = colors[ColorTokens.bgWindow]
            val terminal = colors.terminalPalette(page)
            assertEquals(16, terminal.size)
            val names = example.getValue("palette").jsonObject.values.toList()
            val backgroundIndex = if (theme.dark) 0 else 7
            for ((index, colour) in terminal.withIndex()) {
                if (index == backgroundIndex) {
                    assertEquals(if (theme.dark) page else colors[ColorTokens.textMuted], colour)
                    continue
                }
                assertEquals(
                    names[index].jsonPrimitive.content.drop(1).toInt(16),
                    colour.toArgb() and RGB_BITS,
                )
                val (low, high) = listOf(page.luminance(), colour.luminance()).sorted()
                assertTrue((high + 0.05f) / (low + 0.05f) >= 4.5f)
            }
            if (colors.original) continue
            with(ColorTokens) {
                for (ground in
                    listOf(
                        bgWindow,
                        bgSheet,
                        bgWindowHover,
                        bgWindowChosen,
                        bgFill,
                        bgFillStrong,
                        userMsgBg,
                        accentSoft,
                        diffAddBg,
                        diffDelBg,
                        diffHunkBg,
                        statusApprBadgeBg,
                    )) {
                    for (text in
                        listOf(
                            textPrimary,
                            textMuted,
                            textSubtle,
                            accent,
                            statusError,
                            statusWorking,
                            statusDone,
                            synKw,
                            synNum,
                            synStr,
                        )) {
                        val (low, high) =
                            listOf(colors[ground].luminance(), colors[text].luminance()).sorted()
                        assertTrue(
                            "${theme.name} ${text.cssName} on ${ground.cssName}",
                            (high + 0.05f) / (low + 0.05f) >= 4.5f,
                        )
                    }
                }
            }
        }
    }
}
