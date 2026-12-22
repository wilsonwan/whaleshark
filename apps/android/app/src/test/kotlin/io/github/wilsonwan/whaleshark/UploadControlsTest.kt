package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class UploadControlsTest : ConversationFixture() {
    private val polite =
        SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)

    @Test
    fun progressAndFailureBlockSendButLeaveStopAndAnswersAvailable() = runTest {
        val fake =
            open(0) {
                capabilities("files", "steer")
                setQueue("s", emptyList())
                play("s", Turn.APPROVAL)
            }
        val input = sessions.composer!!.input
        val gate = fake.hold("attachments.upload")
        fake.failNext("attachments.upload", "too_many_uploads", "busy")
        input.add(picked("a\u202e"))
        settle()
        await(hasText("Waiting for uploads"))
        val send = compose.onNodeWithTag("send")
        send.assertDoesNotExist()
        compose.onNodeWithTag("choice-0").assertIsEnabled()
        compose.collapseRequest()
        send.assertIsNotEnabled()
        val alternatives = send.fetchSemanticsNode().config[SemanticsActions.CustomActions]
        assertTrue("Stop the agent" in alternatives.map { it.label })
        compose
            .onNode(hasText("ahidden character U+202E") and hasText("Uploading 1 B of 1 B"))
            .assert(polite)
        gate.complete(Unit)
        settle()
        text("Too many uploads at once. Try again when one finishes.").assert(polite)
        text("Remove the attachments that failed").assert(polite)
        send.assertDoesNotExist()
        compose.onNodeWithContentDescription("Try again").performClick()
        settle()
        compose.onNodeWithText("Attachment ready", substring = true).assert(polite)
        send.assertIsEnabled().performClick()
        settle()
        assertEquals(JsonPrimitive("steer"), fake.params("sessions.send").single()["delivery"])
        assertEquals(
            JsonArray(listOf(JsonPrimitive("upload-2"))),
            fake.params("sessions.send").single()["attachments"],
        )
        input.add(picked("file"))
        settle()
        send.performTouchInput { longClick() }
        text("Send when done").performClick()
        settle()
        assertEquals(JsonPrimitive("queue"), fake.params("sessions.send").last()["delivery"])
        assertEquals(
            JsonArray(listOf(JsonPrimitive("upload-3"))),
            fake.params("sessions.send").last()["attachments"],
        )
    }

    @Test
    fun editAndSendNowWaitForTheDraftToBeEmpty() = runTest {
        val fake =
            open(0) {
                capabilities("files")
                setQueue("s", listOf(queued()))
            }
        val gate = fake.hold("attachments.upload")
        sessions.composer!!.input.add(picked("file"))
        settle()
        await(hasTestTag("edit-one"))
        for (tag in listOf("edit-one", "now-one")) compose.onNodeWithTag(tag).assertIsNotEnabled()
        compose.onNodeWithContentDescription("Remove file").performClick()
        gate.complete(Unit)
        settle()
        for (tag in listOf("edit-one", "now-one")) compose.onNodeWithTag(tag).assertIsEnabled()
        compose.onNodeWithText("Attachment ready", substring = true).assertDoesNotExist()
    }
}
