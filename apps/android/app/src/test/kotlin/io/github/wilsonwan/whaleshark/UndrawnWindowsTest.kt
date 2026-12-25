package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@RunWith(RobolectricTestRunner::class)
class UndrawnWindowsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Before
    fun fill() = compose.runOnUiThread {
        compose.activity.setContent { Box(Modifier.fillMaxSize().background(Color.Red)) }
    }

    private fun pixel() = compose.onRoot().captureToImage().toPixelMap()[1, 1]

    @Test
    fun pixelsThatWereNotDrawnAreNotGiven() {
        val refusal = assertThrows(IllegalStateException::class.java) { pixel() }
        assertTrue("${refusal.message}", "ShadowNativeHardwareRenderer" in "${refusal.message}")
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun aTestThatLooksAtPixelsHasThemDrawn() = assertEquals(Color.Red, pixel())
}
