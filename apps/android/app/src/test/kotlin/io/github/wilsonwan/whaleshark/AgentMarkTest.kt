package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentDetail
import io.github.wilsonwan.whaleshark.protocol.agentColours
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LookColors
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import io.github.wilsonwan.whaleshark.theme.agentMarks
import java.io.File
import java.io.FileOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@RunWith(RobolectricTestRunner::class)
@Config(
    qualifiers = "w480dp-h480dp-mdpi",
    shadows = [ShadowNativeHardwareRenderer::class],
)
class AgentMarkTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun antigravityShowsItsColoursAtEverySizeOnLightAndDark() {
        assertFalse(agentMarks.getValue("antigravity").tinted)
        var side by mutableIntStateOf(24)
        var background by mutableStateOf(Color.White)
        compose.runOnUiThread {
            compose.activity.setContent {
                CompositionLocalProvider(LocalDensity provides Density(1f)) {
                    Box(Modifier.size(side.dp).background(background).testTag("agent-mark-cell")) {
                        AgentIcon("antigravity", size = side.dp)
                    }
                }
            }
        }
        val out = File("build/agent-mark-renders").apply { mkdirs() }
        for (dark in listOf(false, true)) {
            for (size in listOf(24, 48, 192)) {
                compose.runOnUiThread {
                    background = if (dark) Color.Black else Color.White
                    side = size
                }
                compose.waitForIdle()
                val image = compose.onNodeWithTag("agent-mark-cell").captureToImage()
                assertEquals(size, image.width)
                assertEquals(size, image.height)
                val bitmap = image.asAndroidBitmap()
                FileOutputStream(out.resolve("android-$size-${if (dark) "dark" else "light"}.png"))
                    .use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                val pixels = image.toPixelMap()
                val colored =
                    (0 until size).sumOf { y ->
                        (0 until size).count { x ->
                            val pixel = pixels[x, y]
                            maxOf(pixel.red, pixel.green, pixel.blue) -
                                minOf(pixel.red, pixel.green, pixel.blue) > 0.15f
                        }
                    }
                assertTrue("coloured pixels at $size dark=$dark: $colored", colored > size)
                if (size == 192) {
                    val red = pixels[132, 48]
                    val green = pixels[60, 60]
                    val blue = pixels[96, 96]
                    assertTrue(
                        "red: $red",
                        red.red > red.green + 0.2f && red.red > red.blue + 0.2f,
                    )
                    assertTrue(
                        "green: $green",
                        green.green > green.red + 0.1f && green.green > green.blue + 0.1f,
                    )
                    assertTrue(
                        "blue: $blue",
                        blue.blue > blue.red + 0.2f && blue.blue > blue.green + 0.1f,
                    )
                }
            }
        }
    }

    @Test
    fun anOwnColourDrawsAPlainMarkThatStandsOutInBothThemes() {
        var dark by mutableStateOf(false)
        var colour by mutableStateOf<String?>(null)
        var look: LookColors? = null
        var drawn: Color? = null
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme(dark) {
                    val chosen = colour?.let { mapOf("antigravity" to AgentDetail(colour = it)) }
                    CompositionLocalProvider(
                        LocalDensity provides Density(1f),
                        LocalAgentDetails provides chosen.orEmpty(),
                    ) {
                        val here = LocalLookColors.current
                        look = here
                        drawn = ownColor("antigravity")
                        Box(Modifier.background(here.sheet).testTag("agent-mark-cell")) {
                            AgentIcon("antigravity", size = 48.dp)
                        }
                    }
                }
            }
        }
        fun hues() =
            compose
                .onNodeWithTag("agent-mark-cell")
                .captureToImage()
                .toPixelMap()
                .run { (0 until 48).flatMap { y -> (0 until 48).map { this[it, y] } } }
                .distinct()
        compose.waitForIdle()
        assertNull(drawn)
        val usual = hues().size
        for (night in listOf(false, true)) for (value in
            agentColours.map { it.value } + "#000000" + "#ffffff") {
            compose.runOnUiThread {
                dark = night
                colour = value
            }
            compose.waitForIdle()
            val ink = checkNotNull(drawn)
            for (ground in
                with(checkNotNull(look)) { listOf(page, sheet, button, quiet, group, box) }) {
                val (low, high) = listOf(ink.luminance(), ground.luminance()).sorted()
                assertTrue("$value on $ground dark=$night", (high + 0.05) / (low + 0.05) >= 2.98)
            }
            if (value == "#6e7683" && !night) {
                val shown = hues()
                assertTrue("$ink among $shown", ink in shown)
                assertTrue("${shown.size} of $usual", shown.size < usual)
            }
            if (value == "#000000" && !night || value == "#ffffff" && night)
                assertEquals(Color(value.drop(1).toLong(16) or 0xFF000000), ink)
        }
    }
}
