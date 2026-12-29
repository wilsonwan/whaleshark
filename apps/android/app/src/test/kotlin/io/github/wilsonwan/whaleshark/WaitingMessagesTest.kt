package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class WaitingMessagesTest : ConversationFixture() {
    private fun tag(id: String) = compose.onNodeWithTag(id)

    private fun FakeMachine.order() = waiting("s").map { it.getValue("id").jsonPrimitive.content }

    private suspend fun TestScope.openRunning(
        vararg entries: JsonObject,
        steer: Boolean = true,
        quick: Boolean = false,
    ): FakeMachine {
        val fake =
            open(0) {
                drop()
                features = listOf(QUEUE_EDITS, QUEUE_ACTIONS, QUEUE_ACTION_REVISIONS, HELD_MESSAGES)
                if (quick) features += QUICK_REPLIES
                connect()
                if (steer) capabilities("steer", "files", "images") else capabilities()
                setQueue("s", entries.toList())
                play("s", Turn.QUESTION)
            }
        compose.collapseRequest()
        await(hasTestTag("waiting"))
        return fake
    }

    @Test
    fun pendingQueueNamesSurviveDisconnection() = runTest {
        val fake = openRunning(queued("a", "again"), queued("b", "again"))
        tag("remove-b").performClick()
        settle()
        tag("remove-a").performClick()
        settle()
        fake.drop()
        settle()
        tag("undo-b").assertContentDescriptionEquals("Undo removal of message 2, again")
        tag("undo-a").assertContentDescriptionEquals("Undo removal of message 1, again")
    }

    @Test
    fun anOldServersWaitingMessagesDisappearAfterAMove() = runTest {
        val fake = openRunning(queued("a", "later"))
        tag("stop").performClick()
        settle()
        tag("edit-a").assertExists()
        fake.change(
            FakeMachine.session("s").sessionData {
                put("archivedAt", 100)
                putJsonObject("queue") {
                    put("count", 1)
                    put("version", 1)
                }
                putJsonObject("move") {
                    put("computer", "22222222-2222-4222-8222-222222222222")
                    put("name", "Home")
                    put("session", "there")
                    put("step", "done")
                }
            }
        )
        settle()
        tag("waiting").assertDoesNotExist()
    }

    @Test
    fun waitingMessagesShowWhenAnotherSessionSentThem() = runTest {
        val away = "away-from:3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b:other"
        openRunning(
            queued("a", "first").changed { putJsonObject("from") { put("session", "child") } },
            queued("b", "second").changed { putJsonObject("from") { put("session", away) } },
        )
        tag("edit-a").assertTextContains("From another session")
        tag("edit-b").assertTextContains("From a session on another computer")
    }

    @Test
    fun theQuickReplyFollowsTheMessageAndFailureLeavesDeliveryAlone() = runTest {
        val fake = openRunning(queued("a", "first"), queued("b", "second"), quick = true)
        tag("now-b").performClick()
        settle()
        assertEquals(JsonPrimitive(true), fake.params("sessions.sendQueued").single()["quickReply"])
        suspend fun reply(message: String, text: String, complete: Boolean) {
            fake.quickReply("s", message, text, complete)
            settle()
        }
        reply("b", "Checking", false)
        await(hasText("second") and hasText("Quick reply · Checking"))
        fake.takeSteer("s", "b")
        settle()
        val under = hasAnyAncestor(hasTestTag("item-b"))
        await(under and hasText("Quick reply · Checking"))
        reply("b", "All clear", true)
        await(under and hasText("Quick reply · All clear"))
        text("Quick reply · Checking").assertDoesNotExist()
        tag("now-a").performClick()
        settle()
        reply("a", "Partial", false)
        await(hasText("Quick reply · Partial"))
        reply("a", "", true)
        text("Quick reply · Partial").assertDoesNotExist()
        await(hasText("first") and hasText("Quick reply unavailable"))
        fake.takeSteer("s", "a")
        settle()
        await(hasContentDescription("You: first"))
        await(hasAnyAncestor(hasTestTag("item-a")) and hasText("Quick reply unavailable"))
        compose.onNode(under and hasText("Quick reply · All clear")).assertExists()
        assertEquals(2, fake.params("sessions.sendQueued").size)
    }

    @Test
    fun aQuickReplyBelowAWaitingMessageHasOnlyTheNamesOfThreads() = runTest {
        val fake = openRunning(queued("a", "first"), quick = true)
        tag("now-a").performClick()
        settle()
        fake.quickReply("s", "a", "[Price list](thread:${"p".repeat(22)}) is done", true)
        settle()
        val reply = hasText("Quick reply · Price list is done")
        await(hasText("first") and reply)
        val line = compose.onNode(reply).fetchSemanticsNode().config[SemanticsProperties.Text]
        assertTrue(line.all { it.getLinkAnnotations(0, it.length).isEmpty() })
    }

    @Test
    fun namedActionsRestoreTheRightMessages() = runTest {
        val fake = openRunning(queued("a", "first"), queued("b", "second"))
        fun action(name: String) = compose.onNodeWithContentDescription(name).assertHasClickAction()
        action("Send now, message 1, first")
        action("Send now, message 2, second")
        action("Remove message 1, first").performClick()
        settle()
        action("Remove message 2, second").performClick()
        settle()
        assertTrue(fake.order().isEmpty())
        action("Undo removal of message 2, second").performClick()
        settle()
        assertEquals(listOf("b"), fake.order())
        action("Undo removal of message 1, first").performClick()
        settle()
        assertEquals(listOf("a", "b"), fake.order())
    }

    @Test
    fun namedActionsDistinguishIdenticalMessages() = runTest {
        openRunning(queued("a", "again"), queued("b", "again"))
        tag("remove-a").assertContentDescriptionEquals("Remove message 1, again")
        tag("remove-b").assertContentDescriptionEquals("Remove message 2, again")
    }

    private val three = arrayOf(queued("a", "first"), queued("b", "second"), queued("c", "third"))

    private fun top(id: String) = tag(id).getUnclippedBoundsInRoot().top

    private suspend fun TestScope.loseRemovalReply(): FakeMachine {
        val fake = openRunning(*three)
        val reply = fake.hold("sessions.unqueue")
        tag("remove-b").performClick()
        settle()
        assertEquals(listOf("a", "c"), fake.order())
        tag("undo-b").performClick()
        settle()
        fake.drop()
        settle()
        reply.complete(Unit)
        return fake
    }

    @Test
    fun aHeldMessageDoesNotPromiseAutomaticDelivery() = runTest {
        openRunning(JsonObject(three[0] + ("held" to JsonPrimitive(true))))
        tag("remove-a").assertExists()
        text("Waits until it is done").assertDoesNotExist()
        tag("stop").performClick()
        settle()
        tag("remove-a").assertExists()
        text("Waits until you continue").assertDoesNotExist()
    }

    @Test
    fun expiredUndoKeepsFileReuseWhenSendingFromTheBox() = runTest {
        val row =
            JsonObject(queued(files = true) + ("reused" to JsonArray(listOf(JsonPrimitive("A")))))
        val fake = openRunning(row)
        tag("remove-one").performClick()
        settle()
        fake.failNext("sessions.restoreQueued", "not_found", "too late")
        tag("undo-one").performClick()
        settle()
        tag("send").performClick()
        settle()
        assertEquals(JsonPrimitive(true), fake.params("sessions.send").single()["again"])
    }

    @Test
    fun aHeldMessageShowsHowToSendItAndRemovalUsesItsRevision() = runTest {
        val row =
            JsonObject(
                three[0] + mapOf("held" to JsonPrimitive(true), "revision" to JsonPrimitive(2))
            )
        val fake = openRunning(row)
        await(hasText("Delivery uncertain. Use Send now to retry."))
        tag("remove-a").performClick()
        settle()
        assertEquals(JsonPrimitive(2), fake.params("sessions.unqueue").single()["revision"])
    }

    @Test
    fun undoRemainsAvailableAfterLosingTheRemovalReply() = runTest {
        val fake = openRunning(*three)
        val reply = fake.hold("sessions.unqueue")
        tag("remove-b").performClick()
        settle()
        fake.drop()
        settle()
        reply.complete(Unit)
        tag("undo-b").performClick()
        settle()
        fake.connect()
        settle()
        assertEquals(listOf("a", "b", "c"), fake.order())
    }

    @Test
    fun undoWhileOfflineAfterConfirmedRemovalWaitsForReconnect() = runTest {
        val fake = openRunning(*three)
        tag("remove-b").performClick()
        settle()
        fake.drop()
        settle()
        tag("undo-b").performClick()
        settle()
        fake.connect()
        settle()
        assertEquals(listOf("a", "b", "c"), fake.order())
        assertTrue(sessions.composer!!.draft.empty)
    }

    private suspend fun TestScope.loseRestoreReply(): FakeMachine {
        val fake = openRunning(*three)
        val reply = fake.hold("sessions.restoreQueued")
        tag("remove-b").performClick()
        settle()
        tag("undo-b").performClick()
        settle()
        assertEquals(listOf("a", "b", "c"), fake.order())
        fake.drop()
        settle()
        reply.complete(Unit)
        return fake
    }

    @Test
    fun aLostRestoreReplyDoesNotDuplicateTheNextTurn() = runTest {
        val fake = loseRestoreReply()
        fake.setQueue("s", listOf(three[0], three[2]))
        fake.publish(
            "s",
            row(5).changed {
                put("id", "b")
                put("text", "second")
            },
        )
        fake.connect()
        settle()
        assertTrue(sessions.composer!!.draft.empty)
    }

    @Test
    fun aLostRestoreReplyDoesNotDuplicateTheMessage() = runTest {
        val fake = loseRestoreReply()
        fake.connect()
        settle()
        tag("edit-b").assertExists()
        assertTrue(sessions.composer!!.draft.empty)
    }

    @Test
    fun undoAfterALostRemovalReplyKeepsAnExpiredMessageInTheBox() = runTest {
        val fake = loseRemovalReply()
        fake.failNext("sessions.restoreQueued", "not_found", "too late")
        fake.connect()
        settle()
        tag("message").assertTextContains("second")
    }

    @Test
    fun undoAfterALostRemovalReplyRestoresTheMessageOnReconnect() = runTest {
        val fake = loseRemovalReply()
        fake.connect()
        settle()
        assertEquals(listOf("a", "b", "c"), fake.order())
        tag("edit-b").assertExists()
    }

    @Test
    fun aRemovedMessageBecomesUndoInItsOwnPlaceAndReturnsThere() = runTest {
        val fake = openRunning(*three)
        val place = top("remove-b")
        tag("remove-b").performClick()
        settle()
        assertEquals(listOf("a", "c"), fake.order())
        assertEquals(place, top("undo-b"))
        text("Removed").assertExists()
        assertTrue(top("undo-b") > top("edit-a") && top("undo-b") < top("edit-c"))
        tag("undo-b").performClick()
        settle()
        assertEquals(listOf("a", "b", "c"), fake.order())
        assertEquals(
            listOf(restoreQueuedMessage("s", "b").params),
            fake.params("sessions.restoreQueued"),
        )
        tag("edit-b").assertExists()
    }

    @Test
    fun undoEndsByItselfAfterAFewSeconds() = runTest {
        openRunning(*three)
        tag("remove-c").performClick()
        settle()
        testScheduler.advanceTimeBy(5000)
        settle()
        tag("undo-c").assertExists()
        testScheduler.advanceTimeBy(2000)
        settle()
        tag("undo-c").assertDoesNotExist()
        tag("remove-c").assertDoesNotExist()
        tag("edit-b").assertExists()
    }

    @Test
    fun aMessageThatCannotReturnGoesToTheBoxAfterWhatIsThere() = runTest {
        val fake = openRunning(*three)
        tag("message").performTextReplacement("mine")
        tag("remove-a").performClick()
        settle()
        fake.failNext("sessions.restoreQueued", "not_found", "too late")
        tag("undo-a").performClick()
        settle()
        tag("message").assertTextContains("mine\n\nfirst")
        text("The message could not go back to its place. It is in the box.").assertExists()
        tag("edit-a").assertDoesNotExist()
    }

    @Test
    fun aRefusedRemovalShowsTheMessageAgainAndSaysWhy() = runTest {
        val fake = openRunning(*three)
        fake.failNext("sessions.unqueue", "already_sent", "refused")
        tag("remove-a").performClick()
        settle()
        tag("undo-a").assertDoesNotExist()
        tag("remove-a").assertExists()
        text("That message was already sent to the agent.").assertExists()
    }

    @Test
    fun sendNowGoesIntoTheTurnOnlyWhereTheAgentTakesIt() = runTest {
        val fake = openRunning(*three)
        tag("now-b").performClick()
        settle()
        assertEquals(
            listOf(sendQueuedMessage("s", "b", 0).params),
            fake.params("sessions.sendQueued"),
        )
        await(hasText("second") and hasText("Waiting for the agent"))
        tag("now-b").assertDoesNotExist()
        assertTrue(fake.params("sessions.unqueue").isEmpty())
        fake.capabilities()
        fake.drop()
        fake.connect()
        settle()
        tag("edit-a").assertExists()
        tag("now-a").assertDoesNotExist()
    }

    @Test
    fun aLongPressMovesAMessageAndATapAfterItStillEdits() = runTest {
        val fake = openRunning(*three, queued("d", "fourth"))
        tag("edit-c").performTouchInput {
            down(center)
            advanceEventTime(viewConfiguration.longPressTimeoutMillis + 100)
            repeat(12) {
                moveBy(androidx.compose.ui.geometry.Offset(0f, -height / 5f))
                advanceEventTime(32)
            }
            up()
        }
        settle()
        assertEquals(listOf("c", "a", "b", "d"), fake.order())
        assertEquals(1, fake.params("sessions.moveQueued").size)
        assertTrue(top("edit-c") < top("edit-a"))
        assertEquals(top("waiting"), top("edit-c"))
        assertNull(sessions.composer!!.editing)
        tag("edit-c").performClick()
        settle()
        assertEquals("c", sessions.composer!!.editing)
    }

    @Test
    fun aScreenReaderMovesAMessageOneUpOrDown() = runTest {
        val fake = openRunning(*three)
        fun actions(id: String) =
            tag("edit-$id").fetchSemanticsNode().config.getOrElse(SemanticsActions.CustomActions) {
                emptyList()
            }
        assertEquals(listOf("Move down"), actions("a").map { it.label })
        assertEquals(listOf("Move up", "Move down"), actions("b").map { it.label })
        compose.runOnIdle { actions("b").last().action() }
        settle()
        assertEquals(listOf("a", "c", "b"), fake.order())
        compose.runOnIdle { actions("c").first().action() }
        settle()
        assertEquals(listOf("c", "a", "b"), fake.order())
    }

    @Test
    fun aChangedMessageShowsWhatSavingAgainWillReplace() = runTest {
        val fake = openRunning(queued(text = "Read the notes"))
        tag("edit-one").performClick()
        settle()
        tag("message").performTextReplacement("Read the notes on Friday")
        val changed = queued(text = "Read the notes on Monday").changed { put("revision", 1) }
        val rows = listOf(changed) + (1..6).map { queued("row-$it", "Later $it") }
        fake.setQueue("s", rows)
        settle()
        fake.failNext("sessions.editQueued", "conflict", "Message changed.")
        tag("send").performClick()
        settle()
        tag("message").assertTextContains("Read the notes on Friday")
        compose.onNodeWithText("Read the notes on Monday").assertIsDisplayed()
        val warning = compose.onNodeWithText("Save again to replace this message.")
        warning.assertIsDisplayed()
        val longer = rows + queued("last", "Last")
        fake.setQueue("s", longer)
        settle()
        warning.assertIsDisplayed()
        tag("waiting").performScrollToIndex(longer.lastIndex)
        settle()
        warning.assertIsNotDisplayed()
        val newer = queued(text = "Read the notes on Tuesday").changed { put("revision", 2) }
        fake.setQueue("s", listOf(newer) + longer.drop(1))
        settle()
        warning.assertIsDisplayed()
        compose.onNodeWithText("Read the notes on Tuesday").assertIsDisplayed()
        tag("send").performClick()
        settle()
        assertEquals(JsonPrimitive(2), fake.params("sessions.editQueued").last()["revision"])
    }

    @Test
    fun anEditKeepsThePlaceAndWhatWasBeingWritten() = runTest {
        val fake = openRunning(*three)
        tag("message").performTextReplacement("mine")
        tag("edit-b").performClick()
        settle()
        tag("message").assertTextContains("second").performTextReplacement("changed")
        tag("send").assertContentDescriptionEquals("Save").performClick()
        settle()
        assertEquals(listOf("a", "b", "c"), fake.order())
        await(hasText("changed") and hasTestTag("edit-b"))
        tag("message").assertTextContains("mine")
        assertNull(sessions.composer!!.editing)
    }

    @Test
    fun anOlderServerOffersNeitherOrderNorUndo() = runTest {
        val fake = open(0) { setQueue("s", three.toList()) }
        await(hasTestTag("edit-b"))
        assertFalse(SemanticsActions.CustomActions in tag("edit-b").fetchSemanticsNode().config)
        tag("remove-b").performClick()
        settle()
        assertEquals(listOf("a", "c"), fake.order())
        tag("undo-b").assertDoesNotExist()
    }
}
