package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FirstScreenTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val version = File("../version.txt").readText().trim()

    @Test
    @Config(qualifiers = "notnight")
    fun showsTheNameAndVersionInLight() {
        assertShowsNameAndVersion()
        assertTrue(backgroundLuminance() > 0.5f)
    }

    @Test
    @Config(qualifiers = "night")
    fun showsTheNameAndVersionInDark() {
        assertShowsNameAndVersion()
        assertTrue(backgroundLuminance() < 0.5f)
    }

    private fun assertShowsNameAndVersion() {
        compose.onNodeWithText("Whaleshark").assertIsDisplayed()
        compose.onNodeWithText(version, substring = true).assertIsDisplayed()
    }

    private fun backgroundLuminance() =
        compose.onRoot().captureToImage().toPixelMap()[1, 1].luminance()
}
