package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ProjectChoicesTest {
    private val opus = NewSessionAgent("claudecode", "opus", null, true)

    private fun entity(more: JsonObject) =
        readProject(
            Fields(
                JsonObject(
                    buildJsonObject {
                        put("name", "shop-web")
                        put("path", "/code/shop-web")
                    } + more
                ),
                "data",
            )
        )

    @Test
    fun aProjectCarriesWhatWasChosenForItAndNothingElse() {
        val chosen = buildJsonObject {
            putJsonObject("startAgent") {
                put("agent", "claudecode")
                put("model", "opus")
                put("thinkingLevel", JsonNull)
                put("fast", true)
            }
            put("startMode", "a-later-mode")
            put("icon", LETTER_ICON)
        }
        val project = entity(chosen)
        assertEquals(opus, project.startAgent)
        assertEquals("a-later-mode", project.startMode)
        assertEquals(LETTER_ICON, project.icon)
        val plain = entity(JsonObject(emptyMap()))
        assertNull(plain.startAgent)
        assertNull(plain.startMode)
        assertNull(plain.icon)
    }

    @Test
    fun titleInstructionsHaveTheSameByteAndControlLimitsOnBothScopes() {
        val most = "🌊".repeat(499) + "\n\té"
        for (text in listOf(most, "", "\t \n", "  Short titles.  ")) {
            val value = text.ifBlank { "" }
            val change = changeSettings(SettingsChange(titleInstructions = text)).params
            val choice = setProjectTitleInstructions("p", text).params
            assertEquals(buildJsonObject { put("titleInstructions", value) }, change)
            assertEquals(JsonPrimitive("p"), choice["project"])
            assertEquals(change, JsonObject(choice - "project"))
            assertEquals(value, entity(change).titleInstructions)
        }
        assertNull(entity(JsonObject(emptyMap())).titleInstructions)
        for (bad in listOf(most + "x", " ".repeat(2001), "a\u0000", "\r", "\u0085")) {
            assertThrows(IllegalArgumentException::class.java) {
                setProjectTitleInstructions("p", bad)
            }
            assertThrows(IllegalArgumentException::class.java) {
                changeSettings(SettingsChange(titleInstructions = bad))
            }
            assertThrows(JsonReadException::class.java) {
                entity(buildJsonObject { put("titleInstructions", bad) })
            }
        }
    }

    @Test
    fun howTextsAreWrittenIsReadAndSentWithItsRules() {
        fun read(style: String) =
            entity(
                    buildJsonObject {
                        putJsonObject("gitText") {
                            put("style", style)
                            put("rules", "Start with TEA:")
                        }
                    }
                )
                .gitText
        for (style in listOf(null) + GitTextStyle.entries) {
            val text = ProjectGitText(style, "Start with TEA:")
            assertEquals(text, read(style?.wire ?: "inherit"))
            assertEquals(
                read(style?.wire ?: "inherit"),
                entity(JsonObject(setProjectGitText("p", text).params - "project")).gitText,
            )
        }
        assertNull(read("a-later-style"))
        assertNull(entity(JsonObject(emptyMap())).gitText)
        val most = "é".repeat(1000)
        setProjectGitText("p", ProjectGitText(null, most))
        for (bad in listOf(most + "a", "a\u0000")) {
            assertThrows(IllegalArgumentException::class.java) {
                setProjectGitText("p", ProjectGitText(null, bad))
            }
            assertThrows(IllegalArgumentException::class.java) {
                changeSettings(SettingsChange(gitTextRules = bad))
            }
        }
    }

    @Test
    fun eachChoiceIsSentAloneAndNullTakesItBack() {
        val agent = setProjectAgent("p", opus).params
        assertEquals(setOf("project", "startAgent"), agent.keys)
        assertEquals(JsonNull, setProjectAgent("p", null).params["startAgent"])
        assertEquals(
            JsonPrimitive("ask"),
            setProjectMode("p", PermissionMode.ASK).params["startMode"],
        )
        assertEquals(JsonNull, setProjectMode("p", null).params["startMode"])
        assertEquals(JsonPrimitive("a/b.png"), setProjectIcon("p", "a/b.png").params["icon"])
        assertEquals(JsonNull, setProjectIcon("p", null).params["icon"])
    }

    @Test
    fun readsThePicturesThatMayBeTheIcon() {
        fun answer(data: String) = buildJsonObject {
            putJsonArray("icons") {
                addJsonObject {
                    put("path", "public/logo.png")
                    put("version", "v1")
                    put("type", "image/png")
                    put("data", data)
                }
            }
        }
        val bytes = byteArrayOf(1, 2, 3)
        val read =
            SessionMethods.projectIcons.result(answer(Base64.getEncoder().encodeToString(bytes)))
        assertEquals("public/logo.png", read.single().path)
        assertArrayEquals(bytes, read.single().data)
        assertThrows(JsonReadException::class.java) {
            SessionMethods.projectIcons.result(answer("not base64!"))
        }
    }
}
