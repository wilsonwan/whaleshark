package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@RunWith(RobolectricTestRunner::class)
@Config(shadows = [ShadowNativeHardwareRenderer::class])
class MachinesScreenTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    @Config(qualifiers = "notnight")
    fun showsGettingStartedThenTheStartScreenInLight() {
        assertShowsStartScreen()
        assertTrue(backgroundLuminance() > 0.5f)
    }

    @Test
    @Config(qualifiers = "night")
    fun showsGettingStartedThenTheStartScreenInDark() {
        assertShowsStartScreen()
        assertTrue(backgroundLuminance() < 0.5f)
    }

    private fun assertShowsStartScreen() {
        compose.waitUntil(10000) {
            (compose.activity.application as WhalesharkApp).shell.machines.value != null
        }
        compose.onNodeWithText("Connect your computer").assertIsDisplayed()
        for (tag in listOf("start-scan", "start-add")) compose
            .onNodeWithTag(tag)
            .assertIsDisplayed()
        compose.onNodeWithTag("start-later").performClick()
        compose.onNodeWithText("Welcome to Whaleshark").assertIsDisplayed()
        for (tag in listOf("add", "start-scan")) compose
            .onNodeWithTag(tag)
            .performScrollTo()
            .assertIsDisplayed()
    }

    private fun backgroundLuminance() =
        compose.onRoot().captureToImage().toPixelMap()[1, 1].luminance()
}
