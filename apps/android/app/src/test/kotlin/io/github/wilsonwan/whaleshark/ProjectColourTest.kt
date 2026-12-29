package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.test.captureToImage
import io.github.wilsonwan.whaleshark.protocol.MISSION_LOOKS
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@Config(
    qualifiers = "w400dp-h900dp-notnight-xhdpi",
    shadows = [ShadowNativeHardwareRenderer::class],
)
class ProjectColourTest : ProjectListFixture() {
    /** How many pixels of the page have the colour in the light look. */
    private fun drawn(name: String, token: ColorToken): Int {
        val image = tag(name).captureToImage().asAndroidBitmap()
        val pixels = IntArray(image.width * image.height)
        image.getPixels(pixels, 0, image.width, 0, 0, image.width, image.height)
        return pixels.count { it == token.light.toArgb() }
    }

    private fun assertDrawn(name: String, token: ColorToken) =
        assertTrue("${token.cssName} in $name", drawn(name, token) > 20)

    private fun assertNotDrawn(name: String, token: ColorToken) =
        assertEquals(0, drawn(name, token))

    private fun said(text: String, from: Boolean = false) = buildJsonObject {
        put("kind", "user")
        put("id", "u")
        put("seq", 1)
        put("rev", 1)
        put("time", now)
        put("text", text)
        if (from) put("automatic", "schedule")
    }

    private suspend fun TestScope.garden(color: String?, from: Boolean = false): FakeMachine {
        val words = listOf(said("Plant the beans along the whole fence.", from))
        val fake =
            open(said = mapOf("chat-garden" to words, "garden-beans" to words)) {
                features += MISSION_LOOKS
                three()
                project("garden", "Garden for the street", icon = "\uD83C\uDF3B", color = color)
                project("letters", "Letters to the city", color = color)
            }
        fake.change(chat("garden", now - 2 * AN_HOUR, "beans"))
        settle()
        return fake
    }

    @Test
    fun theListShowsTheColourOnTheIconOrBehindTheEmoji() = runTest {
        val fake = garden("green")
        assertDrawn(row("letters"), ColorTokens.lookGreen)
        assertNotDrawn(row("letters"), ColorTokens.lookGreenSoft)
        assertDrawn(row("garden"), ColorTokens.lookGreenSoft)
        assertNotDrawn(row("shop"), ColorTokens.lookGreen)
        change(fake, fake.missions.add("letters", session = "chat-letters", color = "pink"))
        assertDrawn(row("letters"), ColorTokens.lookPink)
        assertNotDrawn(row("letters"), ColorTokens.lookGreen)
    }

    @Test
    fun ownMessagesInTheChatTakeTheColour() = runTest {
        val fake = garden("green")
        press(row("garden"))
        assertDrawn("conversation", ColorTokens.lookGreenSoft)
        change(fake, fake.missions.add("garden", session = "chat-garden", color = "teal"))
        assertDrawn("conversation", ColorTokens.lookTealSoft)
        assertNotDrawn("conversation", ColorTokens.lookGreenSoft)
        change(fake, fake.missions.add("garden", session = "chat-garden", color = "salmon"))
        assertNotDrawn("conversation", ColorTokens.lookTealSoft)
        assertDrawn("conversation", ColorTokens.accentSoft)
    }

    @Test
    fun soDoThoseInTheSessionOfAThread() = runTest {
        garden("green")
        press(row("garden"))
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", "garden-beans"))) }
        settle()
        assertDrawn("conversation", ColorTokens.lookGreenSoft)
    }

    @Test
    fun aMessageThatThePersonDidNotWriteDoesNot() = runTest {
        garden("green", from = true)
        press(row("garden"))
        assertNotDrawn("conversation", ColorTokens.lookGreenSoft)
    }

    @Test
    fun everyColourHasItsOwnTokens() {
        for (color in MissionColor.entries) for (end in listOf("", "-soft")) assertNotNull(
            ColorTokens.entries.find { it.cssName == "--look-${color.wire}$end" }
        )
    }
}
