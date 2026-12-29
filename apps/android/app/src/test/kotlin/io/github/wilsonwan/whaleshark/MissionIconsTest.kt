package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import io.github.wilsonwan.whaleshark.theme.missionPictures
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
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
    qualifiers = "w400dp-h400dp-notnight-xhdpi",
    shadows = [ShadowNativeHardwareRenderer::class],
)
class MissionIconsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val cases =
        Json.parseToJsonElement(
                checkNotNull(javaClass.getResource("/mission-icon-cases.json")).readText()
            )
            .jsonObject

    private fun of(list: String) = cases.getValue(list).jsonArray.map { it.jsonObject }

    private fun JsonObject.text(key: String) = get(key)?.jsonPrimitive?.content

    @Test
    fun aNameLeadsWhereItLeadsInEveryApp() {
        for (case in of("names")) {
            val name = checkNotNull(case.text("name"))
            val looks = missionLookFor(name)
            assertEquals(name, case.text("label"), missionPicture(looks.icon)?.label)
            assertEquals(name, case.text("color"), looks.color?.wire)
        }
    }

    @Test
    fun aSearchFindsWhatItFindsInEveryApp() {
        for (case in of("searches")) assertEquals(
            case.text("query"),
            case.getValue("labels").jsonArray.map { it.jsonPrimitive.content },
            searchMissionPictures(checkNotNull(case.text("query"))).map { it.label },
        )
    }

    @Test
    fun onlyAnEmojiWithTheMarkOfTextIsALineIcon() {
        for (picture in missionPictures) {
            assertEquals(picture, missionPicture(picture.stored))
            assertNull(missionPicture(picture.stored.dropLast(1)))
        }
        assertNull(missionPicture("\u2764\uFE0F"))
        assertNull(missionPicture("\uD83C\uDFF4\uFE0E"))
        val rocket = missionLookFor("Rocket").icon
        assertEquals("Moon trip", projectName(rocket, "Moon trip"))
        assertEquals("\uD83D\uDE80 Moon trip", projectName("\uD83D\uDE80", "Moon trip"))
        assertEquals("Moon trip", projectName("", "Moon trip"))
    }

    @Test
    fun aLineIsDrawnInTheColourAndAnEmojiOnIt() {
        val emoji = "\uD83C\uDF35"
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    Row {
                        for ((name, icon) in
                            listOf(
                                "none" to "",
                                "line" to missionLookFor("tea").icon,
                                "own" to emoji,
                            )) Box(Modifier.testTag(name)) {
                            MissionIcon(icon, MissionColor.GREEN)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        fun drawn(name: String, token: ColorToken): Boolean {
            val image = compose.onNodeWithTag(name).captureToImage().asAndroidBitmap()
            val pixels = IntArray(image.width * image.height)
            image.getPixels(pixels, 0, image.width, 0, 0, image.width, image.height)
            return pixels.count { it == token.light.toArgb() } > 20
        }
        for (name in listOf("none", "line")) {
            assertTrue(name, drawn(name, ColorTokens.lookGreen))
            assertTrue(name, !drawn(name, ColorTokens.lookGreenSoft))
        }
        assertTrue(drawn("own", ColorTokens.lookGreenSoft))
        for (name in listOf("none", "line")) compose
            .onNode(hasText("", substring = true) and hasAnyAncestor(hasTestTag(name)))
            .assertDoesNotExist()
    }
}
