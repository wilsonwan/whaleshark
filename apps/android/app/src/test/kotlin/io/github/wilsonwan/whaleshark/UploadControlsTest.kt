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
        send.assertIsNotEnabled()
        compose.onNodeWithTag("stop").assertIsEnabled()
        compose.onNodeWithTag("choice-0").assertIsEnabled()
        compose
            .onNode(
                hasText("File · ahidden character U+202E · 1 bytes") and
                    hasText("Uploading 1 of 1 bytes")
            )
            .assertExists()
        gate.complete(Unit)
        settle()
        text("Too many uploads at once. Try again when one finishes.").assert(polite)
        text("Remove the attachments that failed").assert(polite)
        send.assertIsNotEnabled()
        text("Try again").performClick()
        settle()
        text("Attachment ready").assert(polite)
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
        text("Queue instead").performClick()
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
        text("Attachment ready").assertDoesNotExist()
    }
}
