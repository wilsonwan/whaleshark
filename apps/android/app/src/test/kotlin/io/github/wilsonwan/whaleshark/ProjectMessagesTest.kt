package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.File
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

private const val NAME = "The website"
private const val TITLE = "Allow messages between this project and “$NAME”?"

/** The request to write to another project, and the switch that allows such messages at all. */
@Config(qualifiers = "w400dp-h900dp")
class ProjectMessagesTest : MissionCardFixture() {
    private fun message(
        words: String = "The new address is live.\nYou can link to it now.",
        project: String = "website",
        title: String = NAME,
    ): JsonObject {
        val example = example(385).getValue("details").jsonObject
        return JsonObject(
            example +
                mapOf(
                    "title" to JsonPrimitive("Allow messages between this project and “$title”?"),
                    "subject" to
                        JsonObject(
                            example.getValue("subject").jsonObject +
                                ("input" to JsonPrimitive(words))
                        ),
                    "message" to
                        buildJsonObject {
                            put("mission", id(project))
                            put("title", title)
                        },
                )
        )
    }

    private suspend fun FakeMachine.both(allowed: Boolean? = true, archivedAt: Long? = null) {
        features = features + SAY_INSTEAD
        if (allowed != null) features = features + MISSION_MESSAGES
        missions(
            missions.add(
                "shop",
                "New shop",
                session = "chat",
                archivedAt = archivedAt,
                projectMessages = allowed,
            )
        )
        missions(missions.add("website", NAME, session = "mine"))
    }

    private suspend fun TestScope.asked(
        details: JsonObject = message(),
        draft: String? = null,
    ): FakeMachine {
        val fake = open(listOf(ask(1, "Tell the website about it"))) { both() }
        openChat()
        if (draft != null) tag("message").performTextInput(draft)
        fake.asks("chat", null, details)
        rest()
        tag("request").assertIsDisplayed()
        return fake
    }

    private fun panelText(value: String, substring: Boolean = false) =
        compose.onNode(
            hasText(value, substring = substring) and hasAnyAncestor(hasTestTag("request"))
        )

    private fun links() =
        compose
            .onNodeWithText(TITLE)
            .fetchSemanticsNode()
            .config[SemanticsProperties.Text]
            .single()
            .let { title ->
                title.getLinkAnnotations(0, title.length).map {
                    title.text.substring(it.start, it.end) to it.item as LinkAnnotation.Clickable
                }
            }

    @Test
    fun theCardShowsTheMessageAndItsThreeAnswers() = runTest {
        val fake = asked()
        panelText(TITLE).assertIsDisplayed()
        panelText("Message").assertIsDisplayed()
        panelText("The new address is live.\nYou can link to it now.").assertIsDisplayed()
        panelText("What is shared stays in both projects, even if you archive one of them.")
            .assertIsDisplayed()
        panelText("Message to", substring = true).assertDoesNotExist()
        for ((index, label) in listOf("Allow once", "Always allow", "Deny").withIndex()) {
            tag("choice-$index").assertTextContains(label).assertHeightIsAtLeast(48.dp)
        }
        tag("choice-1").performClick()
        settle()
        assertEquals(
            "always",
            fake.answers("chat").single().getValue("choice").jsonPrimitive.content,
        )
        settle()
        compose.onNodeWithText("You allowed messages with $NAME for good").assertExists()
    }

    @Test
    fun theNameLeadsToTheOtherProjectAndTheDraftStays() = runTest {
        val fake = asked(draft = "Say it kindly")
        val (words, link) = links().single()
        assertEquals(NAME, words)
        compose.runOnUiThread { link.linkInteractionListener!!.onClick(link) }
        settle()
        tag("request").assertDoesNotExist()
        systemBack()
        settle()
        openChat()
        tag("request").assertIsDisplayed()
        assertTrue(fake.answers("chat").isEmpty())
        tag("choice-2").performClick()
        settle()
        tag("message").assertTextContains("Say it kindly")
    }

    @Test
    fun aProjectThatIsNotHereIsOnlyAName() = runTest {
        asked(message(project = "elsewhere"))
        assertTrue(links().isEmpty())
    }

    @Test
    fun wordsThatLookLikeCodeStayAsTheyAre() = runTest {
        val words = "{\"text\": \"**now**\"}\n# Not a heading\n[a](https://x.example)"
        asked(message(words))
        panelText(words).assertIsDisplayed()
    }

    @Test
    fun hiddenCharactersAreMarkedAndALongMessageLeavesTheButtonsInView() = runTest {
        asked(message("Pay\u202E now\n" + (1..300).joinToString("\n") { "Line $it" }))
        panelText("\u202E", substring = true).assertDoesNotExist()
        tag("request-message-words").assert(hasScrollAction())
        for (index in 0..2) tag("choice-$index").assertIsDisplayed()
    }

    @Test
    fun whatIsSaidInsteadDeniesTheMessage() = runTest {
        val fake = asked()
        tag("instead").performTextInput("Wait until Monday")
        settle()
        tag("send-instead").performClick()
        settle()
        val answer = fake.answers("chat").single()
        assertEquals("deny", answer.getValue("choice").jsonPrimitive.content)
        assertEquals("Wait until Monday", answer.getValue("instead").jsonPrimitive.content)
    }

    @Test
    fun theRecordSaysWhatWasDecided() {
        fun record(label: String?, allows: Boolean, message: Boolean = true): String? {
            val item = example(385)
            val details = item.getValue("details").jsonObject
            val changed =
                item +
                    mapOf(
                        "outcome" to JsonPrimitive("answered"),
                        "choice" to
                            buildJsonObject {
                                put("label", label)
                                put("allows", allows)
                            },
                        "details" to if (message) details else JsonObject(details - "message"),
                    )
            val change =
                readTimelineChange(
                    buildJsonObject {
                        put("session", "s")
                        put("epoch", "e")
                        put("previous", 0)
                        put("seq", 400)
                        putJsonArray("items") { add(JsonObject(changed)) }
                    }
                )
            return (change.items.single().content as ItemContent.Request).messageAnswer()
        }
        assertEquals("You allowed the message to $NAME once", record("Allow once", true))
        assertEquals("You allowed messages with $NAME for good", record("Always allow", true))
        assertEquals("You did not allow the message to $NAME", record("Deny", false))
        assertNull(record("For a week", true))
        assertNull(record("Allow once", true, message = false))
    }

    private fun TestScope.openSettings() {
        openChat()
        go("project-overview")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("overview")))
            .performClick()
        go("project-settings")
        loaded("settings-endless")
    }

    @Test
    fun theSwitchSavesAtOnce() = runTest {
        val fake = open { both() }
        openSettings()
        tag("project-messages").assertIsOn().performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("id", id("shop"))
                put("projectMessages", false)
                putJsonObject("ifUnchanged") { put("projectMessages", true) }
            },
            fake.params("missions.update").single(),
        )
        tag("project-messages").assertIsOff()
        fake.failNext("missions.update", "internal", "The disk is full.")
        tag("project-messages").performClick()
        settle()
        tag("project-messages").assertIsOff()
        tag("setting-problem").assert(hasAnyDescendant(hasText("The disk is full.")))
    }

    @Test
    fun messagesAndOtherSettingsSaveInOrder() = runTest {
        val fake = open { both() }
        openSettings()
        val gate = fake.hold("missions.update")
        go("settings-endless", "project-messages")
        tag("project-messages").assertIsOff()
        assertEquals(JsonPrimitive(true), fake.params("missions.update").single()["endless"])
        gate.complete(Unit)
        settle()
        val calls = fake.params("missions.update")
        assertEquals(2, calls.size)
        assertEquals(JsonPrimitive(false), calls.last()["projectMessages"])
        tag("project-messages").assertIsOff()
        tag("settings-endless").assertIsOn()
    }

    @Test
    fun anOlderServerHasNoSwitch() = runTest {
        open { both(allowed = null) }
        openSettings()
        tag("settings-endless").assertIsDisplayed()
        tag("project-messages").assertDoesNotExist()
    }

    private fun shot(name: String, shown: SemanticsNodeInteraction = compose.onRoot()) {
        val out = File("build/message-screens").apply { mkdirs() }
        val image = shown.captureToImage().asAndroidBitmap()
        out.resolve("$name.png").outputStream().use {
            assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun picturesOfTheCard() = runTest {
        asked()
        shot("card")
    }

    @Test
    @Config(qualifiers = "w400dp-h900dp-night", shadows = [ShadowNativeHardwareRenderer::class])
    fun picturesOfTheCardAtNight() = runTest {
        val fake = asked()
        shot("card-dark")
        fake.elsewhere(
            "chat",
            buildJsonObject {
                put("kind", "approval")
                put("choice", "once")
            },
        )
        settle()
        shot("answered-dark")
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun pictureOfTheSwitch() = runTest {
        open { both() }
        openSettings()
        tag("project-messages").assertIsDisplayed()
        shot("switch", compose.onNode(isDialog()))
    }
}
