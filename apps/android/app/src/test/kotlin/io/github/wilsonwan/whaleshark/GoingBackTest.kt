package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class GoingBackTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun offers(edit: Boolean = true, goBack: String? = "files", copy: Boolean = true) =
        buildJsonObject {
            put("edit", edit)
            if (goBack != null) put("goBack", goBack)
            put("copy", copy)
        }

    private suspend fun TestScope.show(
        offers: JsonObject? = offers(),
        rowAt: (Int) -> JsonObject = { row(it) },
        setup: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            open(4, rowAt) {
                drop()
                if (offers != null) goesBack(offers)
                capabilities("images", "files", "steer")
                setup()
                connect()
            }
        settle()
        await(hasText("message 4"))
        settle()
        return fake
    }

    private fun TestScope.hold(message: String) {
        text(message).performTouchInput { longClick() }
        settle()
    }

    private fun TestScope.choose(entry: String) {
        tag(entry).performClick()
        repeat(3) { settle() }
    }

    private val box
        get() = tag("message")

    private val controls
        get() = checkNotNull(sessions.composer)

    @Test
    fun theMenuOfAnOwnMessageHoldsWhatCanBeDone() = runTest {
        show()
        hold("message 3")
        for (entry in listOf("Copy", "Edit and send again", "Go back to here")) text(entry)
            .assertIsDisplayed()
        text("Also undoes the changes to files").assertIsDisplayed()
        text("New session from here").assertIsDisplayed()
    }

    @Test
    fun whatTheAgentCannotDoIsLeftOut() = runTest {
        show(offers(edit = false, goBack = "conversation", copy = false))
        hold("message 3")
        text("Go back to here").assertIsDisplayed()
        text("The files stay as they are").assertIsDisplayed()
        text("Edit and send again").assertDoesNotExist()
        text("New session from here").assertDoesNotExist()
    }

    @Test
    fun anOlderServerLeavesOnlyCopy() = runTest {
        val fake = show(offers = null)
        hold("message 3")
        text("Copy").assertIsDisplayed()
        text("Go back to here").assertDoesNotExist()
        assertEquals(0, fake.params("sessions.points").size)
    }

    @Test
    fun aScreenReaderFindsTheEntriesOnTheMessage() = runTest {
        show()
        val actions =
            compose
                .onAllNodes(
                    SemanticsMatcher.keyIsDefined(SemanticsActions.CustomActions) and
                        hasAnyDescendant(hasText("message 3"))
                )
                .onLast()
                .fetchSemanticsNode()
                .config[SemanticsActions.CustomActions]
        assertEquals(
            listOf("Copy", "Edit and send again", "Go back to here", "New session from here"),
            actions.map { it.label },
        )
    }

    @Test
    fun editingPutsTheWordsInTheBoxAndKeepsWhatWasWritten() = runTest {
        val fake = show()
        box.performTextInput("half a thought")
        hold("message 2")
        choose("message-edit")
        box.assertTextContains("message 2")
        tag("replaces").assertIsDisplayed()
        text("message 4").assertIsDisplayed()
        hold("message 3")
        choose("message-edit")
        box.assertTextContains("message 3")
        tag("stop-replacing").performClick()
        settle()
        box.assertTextContains("half a thought")
        tag("replaces").assertDoesNotExist()
        assertEquals(0, fake.params("sessions.send").size)
        assertEquals(0, fake.params("sessions.goBack").size)
    }

    @Test
    fun theChangedMessageTakesThePlaceOfTheOldOne() = runTest {
        val fake = show()
        box.performTextInput("half a thought")
        hold("message 2")
        choose("message-edit")
        box.performTextReplacement("better words")
        tag("send").performClick()
        repeat(3) { settle() }
        val sent = fake.params("sessions.send").single()
        assertEquals("u2", sent.getValue("replaces").jsonPrimitive.content)
        assertEquals("better words", sent.getValue("text").jsonPrimitive.content)
        await(hasText("better words"))
        text("message 1").assertExists()
        text("message 3").assertDoesNotExist()
        box.assertTextContains("half a thought")
        tag("replaces").assertDoesNotExist()
    }

    @Test
    fun aChangedMessageDoesNotWaitForTheRunningTurn() = runTest {
        val fake = show { play("s", Turn.QUESTION) }
        hold("message 2")
        choose("message-edit")
        tag("send").performClick()
        repeat(3) { settle() }
        val sent = fake.params("sessions.send").single()
        assertNull(sent["delivery"])
        assertEquals("u2", sent.getValue("replaces").jsonPrimitive.content)
    }

    @Test
    fun theFilesOfTheMessageGoAgain() = runTest {
        val file = buildJsonObject {
            put("id", "file-1")
            put("kind", "file")
            put("name", "notes.txt")
            put("size", 5)
            put("mediaType", JsonNull)
        }
        val fake =
            show(
                rowAt = { i ->
                    if (i == 4) JsonObject(row(i) + ("attachments" to JsonArray(listOf(file))))
                    else row(i)
                }
            )
        hold("message 4")
        choose("message-edit")
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
        tag("send").performClick()
        repeat(3) { settle() }
        val sent = fake.params("sessions.send").single()
        assertEquals(JsonPrimitive(true), sent["again"])
        assertEquals(JsonArray(listOf(JsonPrimitive("file-1"))), sent["attachments"])
    }

    @Test
    fun goingBackTakesTheMessagesAwayAndUndoBringsThemBack() = runTest {
        val fake = show()
        hold("message 3")
        choose("message-go-back")
        assertEquals("u3", fake.params("sessions.goBack").single()["item"]!!.jsonPrimitive.content)
        await(hasText("Went back"))
        text("message 2").assertExists()
        text("message 4").assertDoesNotExist()
        box.assertTextContains("message 3")
        tag("undo-went-back").performClick()
        repeat(3) { settle() }
        await(hasText("message 4"))
        tag("went-back").assertDoesNotExist()
        assertTrue(controls.draft.empty)
    }

    @Test
    fun undoLeavesWordsThatWereChanged() = runTest {
        show()
        box.performTextInput("mine")
        hold("message 3")
        choose("message-go-back")
        assertEquals("mine\n\nmessage 3", controls.draft.text)
        box.performTextInput("!")
        val changed = controls.draft.text
        tag("undo-went-back").performClick()
        repeat(3) { settle() }
        assertEquals(changed, controls.draft.text)
    }

    @Test
    fun goingBackToTheFirstMessageLeavesOnlyTheLine() = runTest {
        show()
        hold("message 1")
        choose("message-go-back")
        await(hasText("Went back"))
        text("No messages yet.").assertDoesNotExist()
    }

    @Test
    fun aNewMessageEndsTheUndo() = runTest {
        show()
        hold("message 3")
        choose("message-go-back")
        await(hasText("Went back"))
        tag("send").performClick()
        repeat(3) { settle() }
        tag("went-back").assertDoesNotExist()
    }

    private val lost = buildJsonObject {
        putJsonArray("paths") { add("notes/plan.md") }
        put("more", 2)
        put("token", "4c1f0a")
    }

    @Test
    fun filesTheAgentDidNotChangeAreNamedFirst() = runTest {
        val fake = show { lostFiles = lost }
        hold("message 3")
        choose("message-go-back")
        text("Some changes are not from the agent").assertIsDisplayed()
        text("notes/plan.md").assertIsDisplayed()
        text("and 2 more").assertIsDisplayed()
        tag("went-back").assertDoesNotExist()
        tag("change-files").performClick()
        repeat(3) { settle() }
        assertEquals(JsonPrimitive("4c1f0a"), fake.params("sessions.goBack").last()["confirmed"])
        await(hasText("Went back"))
        fake.lostFiles = lost
        tag("undo-went-back").performClick()
        repeat(3) { settle() }
        tag("keep-files").performClick()
        repeat(3) { settle() }
        assertEquals(JsonPrimitive(true), fake.params("sessions.undoGoBack").last()["keepFiles"])
        await(hasText("message 4"))
    }

    @Test
    fun leavingTheQuestionChangesNothing() = runTest {
        val fake = show { lostFiles = lost }
        hold("message 3")
        choose("message-go-back")
        compose.runOnUiThread { sessions.goingBack("s").dismissQuestion() }
        settle()
        tag("lost-files").assertDoesNotExist()
        assertEquals(1, fake.params("sessions.goBack").size)
        text("message 4").assertExists()
        assertTrue(controls.draft.empty)
    }

    @Test
    fun aRefusalIsSaidAtTheBox() = runTest {
        val fake = show()
        fake.failNext("sessions.goBack", "session_busy", "Another session works in this folder.")
        hold("message 3")
        choose("message-go-back")
        text("Another session works in this folder.").assertIsDisplayed()
        text("message 4").assertExists()
        assertTrue(controls.draft.empty)
    }

    private suspend fun TestScope.loseTheReplyFor(message: String, fake: FakeMachine) {
        fake.hold("sessions.goBack")
        hold(message)
        choose("message-go-back")
        fake.drop()
        settle()
        text("The connection was lost. The outcome is unknown.").assertIsDisplayed()
        fake.connect()
        repeat(4) { settle() }
    }

    @Test
    fun theWordsComeToTheBoxAlsoWhenTheReplyIsLost() = runTest {
        val fake = show()
        box.performTextInput("mine")
        loseTheReplyFor("message 3", fake)
        await(hasText("Went back"))
        assertEquals("mine\n\nmessage 3", controls.draft.text)
        text("The connection was lost. The outcome is unknown.").assertDoesNotExist()
        assertEquals(1, fake.params("sessions.goBack").size)
    }

    @Test
    fun theWordsOfTheFirstMessageComeToTheBoxAlsoWhenTheReplyIsLost() = runTest {
        val fake = show()
        loseTheReplyFor("message 1", fake)
        await(hasText("Went back"))
        assertEquals("message 1", controls.draft.text)
    }

    @Test
    fun theWordsAlsoComeWhenTheServerGoesBackAfterTheReconnect() = runTest {
        val fake = show()
        fake.stall("sessions.goBack")
        loseTheReplyFor("message 3", fake)
        assertTrue(controls.draft.empty)
        val connection = checkNotNull(sessions.connection)
        sessions.actions.goingBack.goBack(connection, "s", "u3", null)
        delay(3.seconds)
        repeat(3) { settle() }
        assertEquals("message 3", controls.draft.text)
    }

    @Test
    fun anEarlierMessageThatIsChangedMeanwhileStays() = runTest {
        val fake = show()
        fake.hold("sessions.goBack")
        hold("message 2")
        choose("message-edit")
        hold("message 3")
        choose("message-go-back")
        fake.drop()
        settle()
        box.performTextReplacement("better words")
        fake.connect()
        repeat(4) { settle() }
        assertEquals("better words", controls.draft.text)
        tag("stop-replacing").performClick()
        settle()
        assertEquals("message 3", controls.draft.text)
    }

    @Test
    fun theWordsOfAnEditStayWhenItsMessageLeft() = runTest {
        val fake = show()
        fake.hold("sessions.goBack")
        hold("message 4")
        choose("message-edit")
        hold("message 3")
        choose("message-go-back")
        fake.drop()
        settle()
        box.performTextReplacement("better words")
        fake.connect()
        repeat(4) { settle() }
        tag("replaces").assertDoesNotExist()
        assertEquals("better words\n\nmessage 3", controls.draft.text)
    }

    @Test
    fun aMessageThatWasSentAgainInOtherWordsDoesNotComeToTheBox() = runTest {
        val fake = show()
        fake.stall("sessions.goBack")
        loseTheReplyFor("message 3", fake)
        hold("message 3")
        choose("message-edit")
        box.performTextReplacement("better words")
        tag("send").performClick()
        repeat(3) { settle() }
        assertEquals(
            "u3",
            fake.params("sessions.send").single()["replaces"]!!.jsonPrimitive.content,
        )
        delay(5.seconds)
        repeat(3) { settle() }
        assertTrue(controls.draft.empty)
    }

    @Test
    fun theWordsAlsoComeWhenAChangedMessageIsRefused() = runTest {
        val fake = show()
        fake.hold("sessions.goBack")
        hold("message 4")
        choose("message-edit")
        hold("message 3")
        choose("message-go-back")
        fake.drop()
        settle()
        box.performTextReplacement("better words")
        tag("send").performClick()
        settle()
        fake.connect()
        repeat(4) { settle() }
        assertEquals(1, fake.params("sessions.send").size)
        tag("replaces").assertDoesNotExist()
        assertEquals("better words\n\nmessage 3", controls.draft.text)
    }

    @Test
    fun theWordsAlsoComeWhenGoingBackFurtherIsRefused() = runTest {
        val fake = show()
        fake.stall("sessions.goBack")
        loseTheReplyFor("message 3", fake)
        fake.failNext("sessions.goBack", "session_busy", "Another session works in this folder.")
        hold("message 2")
        choose("message-go-back")
        settle()
        assertTrue(controls.draft.empty)
        val connection = checkNotNull(sessions.connection)
        sessions.actions.goingBack.goBack(connection, "s", "u3", null)
        delay(3.seconds)
        repeat(3) { settle() }
        assertEquals("message 3", controls.draft.text)
    }

    @Test
    fun aMessageThatStayedDoesNotComeToTheBox() = runTest {
        val fake = show()
        fake.stall("sessions.goBack")
        loseTheReplyFor("message 3", fake)
        text("message 4").assertExists()
        assertTrue(controls.draft.empty)
    }

    @Test
    fun aNewSessionOpensFromTheMessage() = runTest {
        val fake = show()
        hold("message 3")
        choose("message-new-session")
        assertEquals("u3", fake.params("sessions.copy").single()["item"]!!.jsonPrimitive.content)
        assertTrue(openedSessions.single().startsWith("copy-"))
        assertTrue(controls.draft.empty)
    }
}
