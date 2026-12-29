package io.github.wilsonwan.whaleshark

import android.content.res.Resources
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.DiffLine
import io.github.wilsonwan.whaleshark.protocol.LineKind
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ChangeColours
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.ColourTheme
import io.github.wilsonwan.whaleshark.theme.ColourThemes
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import io.github.wilsonwan.whaleshark.theme.color
import io.github.wilsonwan.whaleshark.theme.lookTypography
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class ColourChoiceTest : ShellFixture() {
    private val day =
        ColourTheme("Wallpaper", false, 0xf3ffe5, 0xe0efda, 0x112520, 0x347855, 0x718277)
    private val night =
        ColourTheme("Wallpaper", true, 0x001522, 0x172637, 0xcde8fa, 0x78c4ee, 0x768190)

    private fun ColourTheme.scheme() =
        (if (dark) darkColorScheme() else lightColorScheme()).copy(
            surface = background.color(),
            surfaceContainer = surface.color(),
            onSurface = text.color(),
            primary = accent.color(),
            outline = border.color(),
        )

    private fun supplyPalettes() {
        app.phone.refreshWallpaper { if (it) night.scheme() else day.scheme() }
    }

    @Test
    @Config(
        qualifiers = "w412dp-h915dp-notnight-mdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun eachCardShowsItsOwnPaletteAndKeepsItsSelectionAcrossModesAndReconnection() = runTest {
        assertTrue(settingsMatches("wallpaper").any { it.id == "appearance" })
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
                .apply {
                    keepsSettings()
                    savedSettings.keep("theme.light", JsonPrimitive("Paper"), 1000)
                    savedSettings.keep("theme.dark", JsonPrimitive("Midnight"), 1000)
                }
        openList(fake)
        flush()
        compose.runOnIdle { supplyPalettes() }
        openSettings("appearance")
        flush()
        compose
            .onNodeWithText("Wallpaper applies only to this phone.", substring = true)
            .assertExists()
        fun checkCard(side: String, theme: ColourTheme) {
            val card = tag("theme-$side-Wallpaper")
            card
                .assertIsNotSelected()
                .assertWidthIsEqualTo(87.dp)
                .assert(hasText("Wallpaper"))
                .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.RadioButton))
            val image = card.captureToImage().asAndroidBitmap()
            assertEquals(
                theme.colors[ColorTokens.bgWindow].toArgb(),
                image.getPixel(5, image.height / 2),
            )
            assertEquals(theme, app.phone.wallpaper(theme.dark).palette)
        }
        checkCard("Light", day)
        checkCard("Dark", night)
        tag("theme-Light-Paper").assertIsSelected()
        tag("theme-Dark-Midnight").assertIsSelected()
        tap("theme-Light-Wallpaper")
        tag("theme-Light-Wallpaper").assertIsSelected()
        tag("theme-Light-Paper").assertIsNotSelected()
        tag("theme-Dark-Midnight").assertIsSelected()
        assertEquals("Paper", app.shared[Settings.lightTheme])
        assertEquals(day, app.phone.colours.chosen(false))
        assertEquals("Midnight", app.phone.colours.chosen(true).name)
        tap("theme-DARK")
        tap("theme-Dark-Wallpaper")
        assertEquals("Midnight", app.shared[Settings.darkTheme])
        for (mode in listOf(Theme.LIGHT, Theme.SYSTEM, Theme.DARK)) {
            tag("theme-$mode").performClick().assertIsSelected()
            tag("theme-Light-Wallpaper").assertIsSelected()
            tag("theme-Dark-Wallpaper").assertIsSelected()
            assertEquals(day, app.phone.colours.chosen(false))
            assertEquals(night, app.phone.colours.chosen(true))
        }
        fake.drop()
        flush()
        fake.savedSettings.keep("theme.light", JsonPrimitive("Mist"), 2000)
        fake.connect()
        flush()
        assertEquals("Mist", app.phone.colours.light)
        tag("theme-Light-Mist").assertIsNotSelected()
        tag("theme-Light-Wallpaper").assertIsSelected()
        assertEquals(day, app.phone.colours.chosen(false))
        tap("theme-Light-Mist")
        tag("theme-Light-Mist").assertIsSelected()
        tag("theme-Light-Wallpaper").assertIsNotSelected()
        tag("theme-Dark-Wallpaper").assertIsSelected()
        assertEquals("Mist", app.phone.colours.chosen(false).name)
        tap("theme-Dark-Black")
        tag("theme-Dark-Black").assertIsSelected()
        tag("theme-Dark-Wallpaper").assertIsNotSelected()
        assertEquals("Black", app.shared[Settings.darkTheme])
    }

    @Test
    fun anUnavailablePaletteUsesTheLatestSharedThemeUntilAndroidSuppliesIt() {
        openSettings("appearance")
        compose.runOnIdle {
            app.phone.refreshWallpaper {
                if (it) night.scheme() else throw Resources.NotFoundException()
            }
        }
        tap("theme-Light-Wallpaper")
        tap("theme-Dark-Wallpaper")
        compose.runOnIdle { app.shared[Settings.lightTheme] = "Paper" }
        compose
            .onNodeWithText("Android hasn’t supplied light wallpaper colours.", substring = true)
            .assert(hasText("Wallpaper uses Paper for now.", substring = true))
        tag("theme-Light-Wallpaper").assertIsSelected()
        tag("theme-Light-Paper").assertIsNotSelected()
        assertEquals("Paper", app.phone.colours.chosen(false).name)
        assertEquals(night, app.phone.colours.chosen(true))
        compose.runOnIdle { supplyPalettes() }
        compose.onNodeWithText("Wallpaper uses Paper", substring = true).assertDoesNotExist()
        assertEquals(day, app.phone.colours.chosen(false))
        tag("theme-Light-Wallpaper").assertIsSelected()
        tag("theme-Light-Paper").assertIsNotSelected()
    }

    @Test
    fun configurationChangesAndReturningToTheAppReadBothSystemPalettesAgain() {
        val context = app
        val phone = context.phone
        fun palettes() = listOf(false, true).map { phone.wallpaper(it).palette }
        val system =
            listOf(
                wallpaperPalette(false) { dynamicLightColorScheme(context) },
                wallpaperPalette(true) { dynamicDarkColorScheme(context) },
            )
        assertEquals(system, palettes())
        compose.runOnIdle { supplyPalettes() }
        assertNotEquals(system, palettes())
        compose.runOnIdle { context.onConfigurationChanged(context.resources.configuration) }
        assertEquals(system, palettes())
        compose.runOnIdle { supplyPalettes() }
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        assertEquals(system, palettes())
    }

    @Test
    @Config(qualifiers = "w320dp-h900dp-mdpi", fontScale = 2f)
    fun largeChangesAndTerminalTextKeepTheirContrastInBothWallpaperThemes() {
        val phone = app.phone
        val reading = app.reading
        val terminals = mutableMapOf<Boolean, TerminalLook>()
        compose.activityRule.scenario.onActivity { activity ->
            supplyPalettes()
            phone.chooseWallpaper(false)
            phone.chooseWallpaper(true)
            reading.messages(TextSize.LARGEST)
            reading.code(TextSize.LARGEST)
            reading.font(CodeFont.TYPEWRITER)
            activity.setContent {
                CompositionLocalProvider(LocalReading provides reading) {
                    Column {
                        for (dark in listOf(false, true)) WhalesharkTheme(dark, phone.colours) {
                            terminals[dark] = terminalLook()
                            DiffText(DiffLine(LineKind.ADDED, "new"))
                            DiffText(DiffLine(LineKind.REMOVED, "old"))
                        }
                    }
                }
            }
        }
        fun readable(ink: Color, ground: Color) {
            val (low, high) = listOf(ink.luminance(), ground.luminance()).sorted()
            assertTrue("$ink on $ground", (high + 0.05f) / (low + 0.05f) >= 4.5f)
        }
        for (pair in ChangeColours.entries) {
            compose.runOnIdle { phone.choose(pair) }
            compose.onAllNodesWithText("+new", useUnmergedTree = true).assertCountEquals(2)
            compose.onAllNodesWithText("-old", useUnmergedTree = true).assertCountEquals(2)
            for (dark in listOf(false, true)) {
                val colors = phone.colours[dark]
                readable(colors[ColorTokens.diffAddFg], colors[ColorTokens.diffAddBg])
                readable(colors[ColorTokens.diffDelFg], colors[ColorTokens.diffDelBg])
                val terminal = terminals.getValue(dark)
                assertEquals(CodeFont.TYPEWRITER.typeface, terminal.typeface)
                assertEquals(lookTypography.bodySmall.fontSize * 1.3f, terminal.textSize)
                assertEquals(colors[ColorTokens.bgWindow], terminal.ground)
                readable(terminal.text, terminal.ground)
                readable(terminal.selectionText, terminal.selection)
                for ((index, ink) in terminal.palette.withIndex()) {
                    if (index != (if (dark) 0 else 7)) readable(ink, terminal.ground)
                }
            }
        }
    }

    @Test
    @Config(
        qualifiers = "w412dp-h915dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun light() = runTest { choose(false, "Paper") }

    @Test
    @Config(
        qualifiers = "w412dp-h915dp-night-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun dark() = runTest { choose(true, "Midnight") }

    private fun assertBackground(theme: ColourTheme) {
        val expected = theme.colors[ColorTokens.bgSheet]
        val image = tag("conversation").captureToImage().asAndroidBitmap()
        assertEquals(theme.name, expected.toArgb(), image.getPixel(2, image.height / 2))
        tag("message").assertTextContains("Add a reminder for high tide")
    }

    private suspend fun TestScope.choose(dark: Boolean, name: String) {
        fun message(index: Int, body: String) = buildJsonObject {
            put("id", "m$index")
            put("seq", index)
            put("rev", index)
            put("time", 1_786_536_000_000L + index * 60_000L)
            put("text", body)
            if (index % 2 == 1) put("kind", "user")
            else {
                put("kind", "agent")
                put("author", "Agent")
                put("model", JsonNull)
                put("streaming", false)
            }
        }
        val conversation =
            listOf(
                message(1, "Can we show the tide times on the harbour map?"),
                message(
                    2,
                    "Yes. I added a tide chart below the map. It shows the next high and low tides in local time.",
                ),
                message(3, "What happens when the boat is offline?"),
                message(
                    4,
                    "The chart keeps the last forecast and shows when it was saved.\n\n**At Gull Bay**\n\n- High tide at 08:20\n- Low tide at 14:45\n\nThe forecast updates when the boat reconnects.",
                ),
            )
        openList(
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                timelines = mapOf("s1" to conversation),
            )
        )
        openSettings("appearance")
        val scheme = if (dark) "Dark" else "Light"
        val tagName = "theme-$scheme-$name"
        tag("theme-$scheme-Original").assertIsSelected()
        tap(tagName)
        flush()
        tag(tagName).assertIsSelected()
        val setting = if (dark) Settings.darkTheme else Settings.lightTheme
        assertEquals(name, app.shared[setting])
        systemBack()
        flush()
        systemBack()
        flush()
        if (compose.onAllNodesWithTag("side-sheet-open").fetchSemanticsNodes().isEmpty())
            systemBack()
        flush()
        tap("session-s1")
        loaded("message")
        flush()
        tag("message").performTextReplacement("Add a reminder for high tide")
        val ordinary = ColourThemes(light = name, dark = name).chosen(dark)
        val original = ColourThemes().chosen(dark)
        assertBackground(ordinary)
        compose.runOnIdle { app.shared[setting] = "Original" }
        assertBackground(original)
        compose.runOnIdle { app.shared[setting] = name }
        flush()
        assertBackground(ordinary)
        compose.runOnIdle {
            supplyPalettes()
            app.phone.chooseWallpaper(!dark)
        }
        assertBackground(ordinary)
        val wallpaper = if (dark) night else day
        compose.runOnIdle { app.phone.chooseWallpaper(dark) }
        assertBackground(wallpaper)
        compose.runOnIdle {
            app.shared[setting] = "Original"
            app.phone.choose(ChangeColours.BLUE_ORANGE)
        }
        assertBackground(wallpaper)
        for (token in listOf(ColorTokens.diffAddFg, ColorTokens.diffDelFg)) {
            assertEquals(
                wallpaper.colors(ChangeColours.BLUE_ORANGE)[token],
                app.phone.colours[dark][token],
            )
        }
        val changed = wallpaper.copy(surface = if (dark) 0x321a2b else 0xfff0fc)
        compose.runOnIdle {
            app.phone.refreshWallpaper {
                when {
                    it == dark -> changed.scheme()
                    it -> night.scheme()
                    else -> day.scheme()
                }
            }
        }
        assertBackground(changed)
        compose.runOnIdle { app.phone.chooseColour(dark, "Original") }
        assertBackground(original)
    }
}
