package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.ColourThemes
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

class ColourChoiceTest : ShellFixture() {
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

    private fun assertBackground(dark: Boolean, name: String) {
        val expected = ColourThemes(light = name, dark = name)[dark][ColorTokens.bgSheet]
        val image = tag("conversation").captureToImage().asAndroidBitmap()
        assertEquals(name, expected.toArgb(), image.getPixel(2, image.height / 2))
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
        assertBackground(dark, name)
        compose.runOnIdle { app.shared[setting] = "Original" }
        assertBackground(dark, "Original")
        tag("message").assertTextContains("Add a reminder for high tide")
        compose.runOnIdle { app.shared[setting] = name }
        flush()
        tag("message").assertTextContains("Add a reminder for high tide")
        assertBackground(dark, name)
    }
}
