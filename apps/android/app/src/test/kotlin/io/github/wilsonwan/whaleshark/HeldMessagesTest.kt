package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class HeldMessagesTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private val held
        get() = sessions.drafts.outbox[DraftKey("test", "s")]

    private suspend fun TestScope.openWithKeys(setup: suspend FakeMachine.() -> Unit = {}) =
        open(3) {
            drop()
            features = listOf(MESSAGE_KEYS, QUEUE_EDITS, QUEUE_ACTIONS)
            connect()
            setup()
        }

    private fun TestScope.send(text: String) {
        tag("message").performTextReplacement(text)
        tag("send").assertIsEnabled().performClick()
        settle()
    }

    @Test
    fun pendingUnsentNamesSurviveEarlierExpiry() = runTest {
        val machine = openWithKeys()
        machine.drop()
        settle()
        send("again")
        send("again")
        val (first, second) = held.map { it.key }
        tag("remove-$first").performClick()
        settle()
        advanceTimeBy(1000)
        tag("remove-$second").performClick()
        settle()
        advanceTimeBy(5200)
        settle()
        tag("undo-$first").assertDoesNotExist()
        tag("undo-$second")
            .assertContentDescriptionEquals("Undo removal of unsent message 2, again")
    }

    @Test
    fun aWaitingEditCannotBeStoppedWhileSaving() = runTest {
        val machine = openWithKeys()
        machine.drop()
        settle()
        send("old")
        tag("edit-${held.single().key}").performClick()
        settle()
        val key = DraftKey("test", "s")
        tag("stop-editing").assertIsEnabled()
        compose.runOnIdle { sessions.drafts.beginSend(key) }
        settle()
        tag("stop-editing").assertIsNotEnabled()
        compose.runOnIdle { sessions.drafts.finishSend(key) }
        settle()
        tag("stop-editing").assertIsEnabled()
    }

    @Test
    fun withoutAConnectionAMessageWaitsAboveTheBoxAndGoesOutByItself() = runTest {
        val machine = openWithKeys()
        tag("offline").assertDoesNotExist()
        machine.drop()
        settle()
        tag("offline").assertTextContains("Waiting for connection").assertIsDisplayed()
        send("one")
        send("two")
        tag("message").assertTextContains("")
        text("Not sent yet").assertIsDisplayed()
        val (one, two) = held.map { it.key }
        tag("edit-$one").assertTextContains("one")
        tag("remove-$two")
            .assertContentDescriptionEquals("Remove unsent message 2, two")
            .performClick()
        settle()
        tag("undo-$two")
            .assertContentDescriptionEquals("Undo removal of unsent message 2, two")
            .performClick()
        settle()
        tag("edit-$two").performClick()
        settle()
        tag("message").assertTextContains("two")
        send("two, changed")
        tag("message").assertTextContains("")
        tag("edit-${held.last().key}").assertTextContains("two, changed")
        tag("remove-${held.last().key}").performClick()
        settle()
        machine.connect()
        settle()
        tag("offline").assertDoesNotExist()
        text("Not sent yet").assertDoesNotExist()
        assertEquals(1, machine.params("sessions.send").size)
        await(hasTestTag("timeline") and hasAnyDescendant(hasText("one")))
    }

    @Test
    fun aMessageShowsAtOnceWhileASlowServerTakesIt() = runTest {
        val machine = openWithKeys()
        val gate = machine.stall("sessions.send")
        send("slow")
        val key = held.single().key
        compose.mainClock.advanceTimeBy(300)
        settle()
        tag("sending-$key").assertIsDisplayed()
        text("slow").assertIsDisplayed()
        text("Sending…").assertIsDisplayed()
        tag("held").assertDoesNotExist()
        machine.drop()
        settle()
        text("Sending…").assertDoesNotExist()
        text("Not sent yet").assertIsDisplayed()
        gate.complete(Unit)
        machine.connect()
        settle()
        compose.onAllNodesWithText("slow").assertCountEquals(1)
        tag("sending-$key").assertDoesNotExist()
        assertEquals(2, machine.params("sessions.send").size)
    }

    @Test
    fun aMessageThatMayNotHaveArrivedIsOnlySentAgainByThePerson() = runTest {
        val machine = openWithKeys()
        machine.drop()
        settle()
        send("unsure")
        sessions.drafts.outbox.change(DraftKey("test", "s")) { all ->
            all.map { it.copy(state = UnsentState.UNSURE) }
        }
        machine.connect()
        settle()
        assertTrue(machine.params("sessions.send").isEmpty())
        text("May not have arrived").assertExists()
        tag("again-${held.single().key}")
            .assertContentDescriptionEquals("Send again, unsent message 1, unsure")
            .performClick()
        settle()
        assertEquals(1, machine.params("sessions.send").size)
        tag("held").assertDoesNotExist()
    }

    @Test
    fun filesCannotBeAttachedWithoutAConnectionAndTheAppSaysSo() = runTest {
        val machine = openWithKeys { capabilities("files") }
        machine.drop()
        settle()
        tag("message").performClick()
        tag("attach").performClick()
        settle()
        tag("attach-file").performClick()
        settle()
        text("Files can be attached when test is connected.").assertExists()
    }

    @Test
    fun whatAllRowsWaitForIsSaidOnce() = runTest {
        openWithKeys {
            setQueue("s", listOf(queued("a", "first"), queued("b", "second")))
            play("s", Turn.QUESTION)
        }
        compose.collapseRequest()
        await(hasTestTag("waiting"))
        compose.onAllNodesWithText("Waits until it is done").assertCountEquals(1)
        tag("edit-a").assertTextEquals("first")
    }
}
