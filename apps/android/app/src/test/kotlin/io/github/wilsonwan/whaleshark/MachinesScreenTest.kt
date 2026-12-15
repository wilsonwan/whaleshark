package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MachinesScreenTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    @Config(qualifiers = "notnight")
    fun showsTheEmptyListInLight() {
        assertShowsEmptyList()
        assertTrue(backgroundLuminance() > 0.5f)
    }

    @Test
    @Config(qualifiers = "night")
    fun showsTheEmptyListInDark() {
        assertShowsEmptyList()
        assertTrue(backgroundLuminance() < 0.5f)
    }

    private fun assertShowsEmptyList() {
        compose.waitUntil(10000) {
            (compose.activity.application as WhalesharkApp).shell.machines.value != null
        }
        compose.onNodeWithText("Connections").assertIsDisplayed()
        compose.onNodeWithText("No connections yet. Add one to start.").assertIsDisplayed()
    }

    private fun backgroundLuminance() =
        compose.onRoot().captureToImage().toPixelMap()[1, 1].luminance()
}
