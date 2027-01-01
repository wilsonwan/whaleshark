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
    fun failedSharedFileBlocksSendingAfterRestart() = runTest {
        val fake = open(0) { capabilities("files") }
        val composer = sessions.composer!!
        val input = composer.input
        input.edit("Review this report")
        fake.failNext("attachments.upload", "storage_full", "full")
        input.add(
            PickedFile("report.pdf", 1, false, shared = true) { byteArrayOf(1).inputStream() }
        )
        settle()
        assertTrue(input.draft.chips.single().state is ChipState.Failed)
        val folder = compose.activity.cacheDir
        val files = DraftFiles { folder }
        val key = DraftKey("test", "s")
        val drafts = Drafts(files)
        drafts[key] = input.draft
        assertTrue(drafts.saveCurrent(key))
        composer.draft = Drafts(files).apply { load() }[key]
        settle()
        assertEquals("Review this report", input.draft.text)
        text("report.pdf").assertExists()
        compose.onNodeWithTag("send").assertIsNotEnabled()
        assertFalse(input.draft.sendable)
        compose.onNodeWithTag("retry-attachment-0").assertDoesNotExist()
        compose.onNodeWithContentDescription("Remove report.pdf").performClick()
        settle()
        compose.onNodeWithTag("send").assertIsEnabled()
    }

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
        compose.onNodeWithTag("choice-0").assertIsEnabled()
        compose.collapseRequest()
        send.assertDoesNotExist()
        compose.onNodeWithTag("stop").assertIsEnabled()
        compose
            .onNode(hasText("ahidden character U+202E") and hasText("Uploading 1 B of 1 B"))
            .assert(polite)
        gate.complete(Unit)
        settle()
        compose
            .onNode(
                hasText("Too many uploads at once. Try again when one finishes.", substring = true)
            )
            .assert(polite)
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
