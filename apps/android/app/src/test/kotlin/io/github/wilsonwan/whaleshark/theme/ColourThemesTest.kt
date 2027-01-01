package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.font.FontStyle
import io.github.wilsonwan.whaleshark.Ink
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
    fun olderAndInvalidSelectionsUseTheAutomaticColour() {
        val theme = buildJsonObject {
            put("name", "Sea")
            put("scheme", "light")
            for (key in listOf("background", "surface", "text", "accent", "border")) put(
                key,
                "#abcdef",
            )
        }
        val automatic = checkNotNull(readTheme(theme))
        assertNull(automatic.selection)
        for (value in listOf(JsonNull, JsonPrimitive(42), JsonPrimitive("#12345678"))) assertEquals(
            automatic,
            readTheme(theme, selection = value),
        )
        assertEquals(0x123abc, readTheme(theme, selection = JsonPrimitive("#123aBC"))?.selection)
    }

    @Test
    fun missingAndMalformedCodeChoicesLeaveTheThemeAndWallpaperUsable() {
        val base =
            Json.parseToJsonElement(
                """{"name":"Reef","scheme":"light","surface":"#ffffff","background":"#eeeeee",
                    "text":"#141414","accent":"#222255","border":"#aaaaaa"}"""
            )
        val original = checkNotNull(readTheme(base))
        for (extra in listOf(JsonNull, JsonArray(emptyList()), JsonPrimitive("ignored"))) {
            assertEquals(original, readTheme(base, syntax = extra))
        }
        val partial =
            Json.parseToJsonElement(
                """{"comment":"#233454","string":"#fff","number":4,"italicComments":"true"}"""
            )
        val theme = checkNotNull(readTheme(base, syntax = partial))
        assertEquals(mapOf(ColorTokens.synComment to 0x233454), theme.syntax)
        assertFalse(theme.colors.italicComments)
        assertEquals(original.colors[ColorTokens.textMuted], theme.colors[ColorTokens.textMuted])
        assertEquals(original.colors[ColorTokens.synStr], theme.colors[ColorTokens.synStr])
        assertEquals(0x233454.color(), Ink.COMMENT.style(theme.colors).color)
        val choices = ColourThemes(light = "reef", own = mapOf("reef" to theme))
        assertSame(original.colors, choices.copy(lightOverride = original)[false])
        assertSame(theme.colors, choices[false])
    }

    @Test
    fun desktopExamplesMatchEveryTokenAndRemainReadable() {
        val source =
            checkNotNull(javaClass.getResourceAsStream("/themes.json")).bufferedReader().use {
                it.readText()
            }
        for (item in Json.parseToJsonElement(source).jsonArray) {
            val example = item.jsonObject
            val theme =
                checkNotNull(
                    readTheme(
                        example.getValue("theme"),
                        example["terminal"],
                        example["selection"],
                        example["syntax"],
                    )
                )
            val builtIn = example.getValue("builtIn").jsonPrimitive.boolean
            val palette =
                if (builtIn) presets.single { it.name == theme.name && it.dark == theme.dark }
                else theme
            val colors = palette.colors
            for (pair in ChangeColours.entries) {
                val chosen = palette.colors(pair)
                val italic = example["syntax"]?.jsonObject?.get("italicComments")
                val slant = if (italic?.jsonPrimitive?.boolean == true) FontStyle.Italic else null
                for (ink in Ink.entries) {
                    val style = ink.style(chosen)
                    assertEquals(chosen[ink.token], style.color)
                    assertEquals(if (ink == Ink.COMMENT) slant else null, style.fontStyle)
                }
            }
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
            val (soft, looks) =
                ColorTokens.entries
                    .filter { it.cssName.startsWith("--look-") }
                    .partition { it.cssName.endsWith("-soft") }
            assertEquals(9, looks.size)
            assertEquals(
                looks.map { "${it.cssName}-soft" }.toSet(),
                soft.map { it.cssName }.toSet(),
            )
            fun assertContrast(ground: ColorToken, ink: ColorToken, minimum: Float) {
                val (low, high) =
                    listOf(colors[ground].luminance(), colors[ink].luminance()).sorted()
                assertTrue(
                    "${theme.name} ${ink.cssName} on ${ground.cssName}",
                    (high + 0.05f) / (low + 0.05f) >= minimum,
                )
            }
            for (ground in soft + ColorTokens.bgWindow + ColorTokens.bgSheet) {
                for (look in looks) assertContrast(ground, look, 3f)
            }
            with(ColorTokens) {
                assertContrast(bgWindow, bgWindowChosen, 1.15f)
                for (ground in
                    soft +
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
                            synComment,
                            synFn,
                            synType,
                        )) {
                        assertContrast(ground, text, 4.5f)
                    }
                }
            }
        }
    }
}
