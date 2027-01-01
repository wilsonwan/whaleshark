package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import io.github.wilsonwan.whaleshark.sessions.*
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class GoingBackTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun offers(
        edit: Boolean = true,
        goBack: String? = "files",
        copy: Boolean = true,
        filesStay: String? = null,
    ) = buildJsonObject {
        put("edit", edit)
        if (goBack != null) put("goBack", goBack)
        put("copy", copy)
        if (filesStay != null) put("filesStay", filesStay)
    }

    private suspend fun TestScope.show(
        offers: JsonObject? = offers(),
        count: Int = 4,
        rowAt: (Int) -> JsonObject = { row(it) },
        setup: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            open(count, rowAt) {
                drop()
                if (offers != null) goesBack(offers)
                capabilities("images", "files", "steer")
                setup()
                connect()
            }
        settle()
        await(hasText("message $count"))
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

    private suspend fun TestScope.receiveFreshStart(fake: FakeMachine) {
        val agent = buildJsonObject {
            put("id", "fake")
            put("name", "Fake")
        }
        fake.publish(
            "s",
            buildJsonObject {
                put("kind", "agent-switch")
                put("id", "fresh")
                put("seq", 5)
                put("rev", 5)
                put("time", 1)
                put("from", agent)
                put("to", agent)
                put("handover", "Started the agent anew without a summary.")
                put("leftOut", 0)
            },
        )
        settle()
        await(hasText("Started the agent anew"))
    }

    @Test
    fun startingAnewTakesAwayEarlierChoices() = runTest {
        val fake = show()
        receiveFreshStart(fake)
        val requests = fake.params("sessions.points").size
        fake.failNext("sessions.points", "session_busy", "Not now")
        fake.publish("s", row(6))
        settle()
        await(hasText("message 6"))
        repeat(3) { settle() }
        assertTrue(fake.params("sessions.points").size > requests)
        hold("message 3")
        text("Copy").assertIsDisplayed()
        text("Go back to here").assertDoesNotExist()
    }

    @Test
    fun whatTheAgentCannotDoIsLeftOut() = runTest {
        val fake = show(offers(edit = false, goBack = "conversation", copy = false))
        hold("message 3")
        text("Go back to here").assertIsDisplayed()
        text("The files stay as they are").assertIsDisplayed()
        text("Edit and send again").assertDoesNotExist()
        text("New session from here").assertDoesNotExist()
        choose("message-go-back")
        assertEquals(JsonPrimitive(true), fake.params("sessions.goBack").single()["keepFiles"])
    }

    private suspend fun TestScope.saysWhyTheFilesStay(filesStay: String, line: String) {
        val fake = show(offers(goBack = "conversation", filesStay = filesStay))
        hold("message 3")
        text(line).assertIsDisplayed()
        tag("message-go-back").assertIsEnabled().assert(hasText(line))
        choose("message-go-back")
        assertEquals(JsonPrimitive(true), fake.params("sessions.goBack").single()["keepFiles"])
        await(hasText("Went back"))
    }

    @Test
    fun aFolderWithoutARepositoryIsWhyTheFilesStay() = runTest {
        saysWhyTheFilesStay(
            "no-repository",
            "The files stay as they are: this folder is not in a Git repository",
        )
    }

    @Test
    fun anOldMessageIsWhyTheFilesStay() = runTest {
        saysWhyTheFilesStay(
            "too-old",
            "The files stay as they are: copies are kept for the last 30 days and 50 turns",
        )
    }

    @Test
    fun aMissingCopyIsWhyTheFilesStay() = runTest {
        saysWhyTheFilesStay(
            "not-kept",
            "The files stay as they are: there is no copy of them from before this message",
        )
    }

    @Test
    fun anotherFolderIsWhyTheFilesStay() = runTest {
        saysWhyTheFilesStay(
            "other-folder",
            "The files stay as they are: the session worked in another folder then",
        )
    }

    @Test
    fun changedTrustIsWhyTheFilesStay() = runTest {
        saysWhyTheFilesStay(
            "trust-changed",
            "The files stay as they are: the trust in this folder has changed since",
        )
    }

    @Test
    fun aReasonThatThisAppDoesNotKnowIsLeftOut() = runTest {
        saysWhyTheFilesStay("on-the-moon", "The files stay as they are")
    }

    @Test
    fun theReasonTakesMoreRowsAndNotAWiderMenu() = runTest {
        val fake = show(offers(goBack = "conversation"))
        hold("message 3")
        val before = tag("message-go-back").getBoundsInRoot()
        tag("message-copy").performClick()
        settle()
        fake.goesBack(offers(goBack = "conversation", filesStay = "too-old"))
        fake.publish("s", row(5))
        await(hasText("message 5"))
        repeat(3) { settle() }
        hold("message 3")
        val after = tag("message-go-back").getBoundsInRoot()
        assertEquals(before.width, after.width)
        assertTrue(after.height > before.height)
    }

    @Test
    @Config(qualifiers = "w320dp-h800dp-mdpi", fontScale = 2f)
    fun theReasonIsNotCutOffWithLargeText() = runTest {
        show(offers(goBack = "conversation", filesStay = "too-old"))
        hold("message 3")
        val line = "The files stay as they are: copies are kept for the last 30 days and 50 turns"
        text(line).assertIsDisplayed()
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(line, useUnmergedTree = true).performSemanticsAction(
            SemanticsActions.GetTextLayoutResult
        ) {
            assertTrue(it(layouts))
        }
        assertFalse(layouts.single().hasVisualOverflow)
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
    fun choosingTheSameMessageAgainKeepsTheEdit() = runTest {
        show()
        hold("message 2")
        choose("message-edit")
        box.performTextReplacement("better words")
        hold("message 2")
        choose("message-edit")
        assertEquals("better words", controls.draft.text)
        assertEquals("u2", controls.replacing)
    }

    @Test
    fun switchingMessagesKeepsChangedWordsWithTheEarlierDraft() = runTest {
        show()
        box.performTextInput("half a thought")
        hold("message 2")
        choose("message-edit")
        box.performTextReplacement("better words")
        hold("message 3")
        choose("message-edit")
        box.assertTextContains("message 3")
        tag("stop-replacing").performClick()
        settle()
        assertEquals("better words\n\nhalf a thought", controls.draft.text)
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

    private suspend fun TestScope.showWithFile(
        fileOnly: Boolean = false,
        count: Int = 4,
        fileAt: Int = 4,
        setup: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val file = buildJsonObject {
            put("id", "file-1")
            put("kind", "file")
            put("name", "notes.txt")
            put("size", 5)
            put("mediaType", JsonNull)
        }
        return show(
            count = count,
            rowAt = { i ->
                val message = row(i) + ("attachments" to JsonArray(listOf(file)))
                when {
                    fileOnly && i == 3 -> JsonObject(message + ("text" to JsonPrimitive("")))
                    !fileOnly && i == fileAt -> JsonObject(message)
                    else -> row(i)
                }
            },
            setup = setup,
        )
    }

    private suspend fun TestScope.editWithFile(): FakeMachine {
        val fake = showWithFile { features += "start-anew" }
        hold("message 4")
        choose("message-edit")
        return fake
    }

    @Test
    fun startingAnewKeepsTheWordsAndFilesWithoutReplacingTheMessage() = runTest {
        val fake = editWithFile()
        box.performTextReplacement("better words")
        val connection = checkNotNull(sessions.connection)
        fake.failNext("sessions.switchAgent", "session_busy", "Not now")
        controls.startAnew(connection, "fake", false)
        repeat(3) { settle() }
        assertEquals("u4", controls.replacing)
        controls.startAnew(connection, "fake", false)
        repeat(3) { settle() }
        sendNewMessage(fake)
    }

    @Test
    fun startingAnewOnTheDesktopKeepsTheEditedWordsAndFileOnThePhone() = runTest {
        val fake = editWithFile()
        box.performTextReplacement("better words")
        receiveFreshStart(fake)
        sendNewMessage(fake)
    }

    private fun TestScope.sendNewMessage(fake: FakeMachine) {
        tag("replaces").assertDoesNotExist()
        tag("send").performClick()
        repeat(3) { settle() }
        val sent = fake.params("sessions.send").single()
        assertNull(sent["replaces"])
        assertEquals(JsonPrimitive("better words"), sent["text"])
        assertEquals(JsonArray(listOf(JsonPrimitive("file-1"))), sent["attachments"])
        assertEquals(JsonPrimitive(true), sent["again"])
    }

    @Test
    fun theFilesOfTheMessageGoAgain() = runTest {
        val fake = showWithFile()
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
    fun goingBackFromADistantResultShowsTheSurvivingEnd() = runTest {
        show(
            count = 240,
            rowAt = { i ->
                if (i !in 41..239) row(i)
                else
                    row(i).changed {
                        put("kind", "agent")
                        put("author", "Agent")
                        put("model", "model-${i % 2}")
                        put("streaming", false)
                    }
            },
        )
        sessions.place = SessionPlace("s", "u40", 40)
        repeat(12) { settle() }
        await(hasText("message 40"))
        val store = sessions.timeline.value!!
        assertTrue(store.snapshot.value.detached)
        assertEquals(240L, store.snapshot.value.newerUntil)
        hold("message 40")
        choose("message-go-back")
        box.assertTextContains("message 40")
        val state = store.snapshot.value
        assertEquals(39L, state.items.last().seq)
        assertTrue(state.current && !state.detached && !state.loadingOlder)
        assertNull(state.newerUntil)
        await(hasText("Went back"))
        text("message 39").assertIsDisplayed()
    }

    @Test
    fun goingBackTakesTheMessagesAwayAndUndoBringsThemBack() = runTest {
        val fake = show()
        hold("message 3")
        choose("message-go-back")
        val sent = fake.params("sessions.goBack").single()
        assertEquals("u3", sent.getValue("item").jsonPrimitive.content)
        assertNull(sent["keepFiles"])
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
    fun undoWaitsUntilTheSessionIsUnarchived() = runTest {
        val fake = show()
        hold("message 3")
        choose("message-go-back")
        tag("undo-went-back").assertIsEnabled()
        fake.archive("s")
        settle()
        tag("undo-went-back").assertIsNotEnabled()
        text("Unarchive to undo.").assertIsDisplayed()
        fake.archive("s", false)
        settle()
        tag("undo-went-back").assertIsEnabled()
        choose("undo-went-back")
        await(hasText("message 4"))
        tag("went-back").assertDoesNotExist()
    }

    @Test
    fun undoRemovesTheOldestListedMessageAndItsFile() = runTest {
        undoOldestListed(lost = false)
    }

    @Test
    fun undoRemovesTheOldestListedMessageAfterALostReply() = runTest {
        undoOldestListed(lost = true)
    }

    @Test
    fun undoRemovesTheOldestListedMessageWhenTheRunningTurnIsFilteredOut() = runTest {
        undoOldestListed(lost = false, running = true)
    }

    private suspend fun TestScope.undoOldestListed(lost: Boolean, running: Boolean = false) {
        val fake =
            showWithFile(count = 51, fileAt = 2) {
                if (running) goesBack(offers(), runningItem = "u51")
            }
        box.performTextInput("mine")
        timeline.performScrollToKey("u2")
        settle()
        if (lost) loseTheReplyFor("message 2", fake)
        else {
            hold("message 2")
            choose("message-go-back")
        }
        await(hasText("Went back"))
        assertEquals("mine\n\nmessage 2", controls.draft.text)
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
        choose("undo-went-back")
        assertEquals("mine", controls.draft.text)
        assertTrue(controls.draft.attachments.isEmpty())
        timeline.performScrollToKey("u2")
        settle()
        text("message 2").assertExists()
        compose.onNodeWithContentDescription("notes.txt", substring = true).assertExists()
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
    fun filesWithUncertainAuthorshipAreNamedFirst() = runTest {
        val fake = show { lostFiles = lost }
        hold("message 3")
        choose("message-go-back")
        text("Whaleshark cannot tell who made these changes").assertIsDisplayed()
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
        fake.archive("s")
        settle()
        tag("lost-files").assertDoesNotExist()
        fake.archive("s", false)
        settle()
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
    fun undoRemovesTheReturnedMessageEvenWhenItsReplyIsLost() = runTest {
        val fake = showWithFile()
        box.performTextInput("mine")
        hold("message 4")
        choose("message-go-back")
        assertEquals("mine\n\nmessage 4", controls.draft.text)
        fake.hold("sessions.undoGoBack")
        choose("undo-went-back")
        fake.drop()
        settle()
        fake.connect()
        repeat(4) { settle() }
        await(hasText("message 4"))
        assertEquals("mine", controls.draft.text)
        assertTrue(controls.draft.attachments.isEmpty())
        text("The connection was lost. The outcome is unknown.").assertDoesNotExist()
    }

    @Test
    fun aLostUndoReplyFindsTheRestoredMessageBeyondTheLatestPoints() = runTest {
        val fake = showWithFile(count = 51, fileAt = 1)
        box.performTextInput("mine")
        timeline.performScrollToKey("u2")
        settle()
        hold("message 2")
        choose("message-go-back")
        await(hasText("message 1"))
        hold("message 1")
        choose("message-go-back")
        assertEquals("mine\n\nmessage 1", controls.draft.text)
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
        fake.hold("sessions.undoGoBack")
        choose("undo-went-back")
        fake.drop()
        settle()
        fake.connect()
        repeat(4) { settle() }
        await(hasText("message 51"))
        assertEquals("mine", controls.draft.text)
        assertTrue(controls.draft.attachments.isEmpty())
    }

    @Test
    fun undoKeepsLineBreaksAndIndentationAlreadyInTheBox() = runTest {
        showWithFile(fileOnly = true)
        val draft = "Check these files:\n\n    "
        box.performTextInput(draft)
        hold("message 4")
        choose("message-go-back")
        choose("undo-went-back")
        assertEquals(draft, controls.draft.text)
        compose.onNodeWithContentDescription("notes.txt", substring = true).performTouchInput {
            longClick()
        }
        settle()
        choose("message-go-back")
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
        choose("undo-went-back")
        assertEquals(draft, controls.draft.text)
        assertTrue(controls.draft.attachments.isEmpty())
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
    fun switchingAwayFromTheSameMessageTwiceKeepsItsFileOnce() = runTest {
        showWithFile()
        for (words in listOf("first edit", "second edit")) {
            hold("message 4")
            choose("message-edit")
            box.performTextReplacement(words)
            hold("message 3")
            choose("message-edit")
        }
        choose("stop-replacing")
        assertEquals("second edit\n\nfirst edit", controls.draft.text)
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
        assertTrue(controls.draft.sendable)
    }

    @Test
    fun undoKeepsIdenticalWordsAfterTheReturnedParagraphIsDeleted() = runTest {
        show()
        box.performTextInput("message 4")
        compose.onNode(hasText("message 4") and !hasTestTag("message")).performTouchInput {
            longClick()
        }
        settle()
        choose("message-go-back")
        assertEquals("message 4\n\nmessage 4", controls.draft.text)
        box.performTextReplacement("message 4")
        choose("undo-went-back")
        assertEquals("message 4", controls.draft.text)
    }

    @Test
    fun undoKeepsAPasteThatReplacedTheReturnedParagraph() = runTest {
        show()
        hold("message 4")
        choose("message-go-back")
        box.performTextInputSelection(TextRange(0, "message 4".length))
        box.performTextInput("Only run tests\n\nmessage 4")
        assertEquals("Only run tests\n\nmessage 4", controls.draft.text)
        choose("undo-went-back")
        assertEquals("Only run tests\n\nmessage 4", controls.draft.text)
    }

    @Test
    fun undoOfAFileAloneKeepsTheLineBreaksThatWereTyped() = runTest {
        showWithFile(fileOnly = true)
        compose.onNodeWithContentDescription("notes.txt", substring = true).performTouchInput {
            longClick()
        }
        settle()
        choose("message-go-back")
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
        box.performTextInput("mine\n\n")
        hold("message 2")
        choose("message-edit")
        choose("undo-went-back")
        choose("stop-replacing")
        assertEquals("mine\n\n", controls.draft.text)
        assertTrue(controls.draft.attachments.isEmpty())
    }

    @Test
    fun undoRemovesTheReturnedWordsAndFileAfterEditingOnlyThePrefix() = runTest {
        showWithFile()
        box.performTextInput("mine")
        hold("message 4")
        choose("message-go-back")
        box.performTextReplacement("ours\n\nmessage 4")
        hold("message 2")
        choose("message-edit")
        choose("undo-went-back")
        choose("stop-replacing")
        assertEquals("ours", controls.draft.text)
        assertTrue(controls.draft.attachments.isEmpty())
    }

    @Test
    fun undoLeavesTheCaretInTheWordsThatStay() = runTest {
        show()
        box.performTextInput("mine")
        hold("message 4")
        choose("message-go-back")
        controls.input.moveCaret(1)
        choose("undo-went-back")
        assertEquals("mine", controls.draft.text)
        assertEquals(1, controls.input.value.selection.start)
    }

    @Test
    fun goingBackToAnEditedMessageKeepsItsFileOnceEvenAfterUndo() = runTest {
        showWithFile()
        hold("message 4")
        choose("message-edit")
        box.performTextReplacement("better words")
        hold("message 4")
        choose("message-go-back")
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
        assertTrue(controls.draft.sendable)
        choose("undo-went-back")
        assertEquals("better words", controls.draft.text)
        assertEquals(listOf("file-1"), controls.draft.attachments.map { it.id })
    }

    @Test
    fun undoKeepsAnEditWithTheSameWordsAsAClearedMessage() = runTest {
        show()
        hold("message 4")
        choose("message-go-back")
        box.performTextClearance()
        hold("message 2")
        choose("message-edit")
        box.performTextReplacement("message 4")
        hold("message 3")
        choose("message-edit")
        choose("undo-went-back")
        choose("stop-replacing")
        assertEquals("message 4", controls.draft.text)
    }

    @Test
    fun aLostReplyKeepsAnEditOlderThanTheListedMessages() = runTest {
        val fake = show()
        hold("message 1")
        choose("message-edit")
        box.performTextReplacement("better words")
        fake.answers("sessions.points") {
            buildJsonObject {
                putJsonArray("points") {
                    for (id in listOf("u2", "u3")) add(
                        JsonObject(offers() + ("item" to JsonPrimitive(id)))
                    )
                }
            }
        }
        loseTheReplyFor("message 4", fake)
        assertEquals("u1", controls.replacing)
        assertEquals("better words", controls.draft.text)
        choose("stop-replacing")
        assertEquals("message 4", controls.draft.text)
    }

    @Test
    fun undoLeavesTheCaretInAnEarlierEdit() = runTest {
        show()
        hold("message 2")
        choose("message-edit")
        controls.input.moveCaret(3)
        hold("message 4")
        choose("message-go-back")
        assertEquals(3, controls.input.value.selection.start)
        choose("undo-went-back")
        assertEquals(3, controls.input.value.selection.start)
    }

    @Test
    fun goingBackKeepsAnEditOfAnEarlierMessage() = runTest {
        show()
        hold("message 2")
        choose("message-edit")
        box.performTextReplacement("better words")
        hold("message 4")
        choose("message-go-back")
        await(hasText("Went back"))
        assertEquals("better words", controls.draft.text)
        tag("replaces").assertIsDisplayed()
        tag("stop-replacing").performClick()
        settle()
        assertEquals("message 4", controls.draft.text)
    }

    @Test
    fun goingBackKeepsChangedWordsWhenTheEditedMessageLeaves() = runTest {
        show()
        hold("message 4")
        choose("message-edit")
        box.performTextReplacement("better words")
        hold("message 3")
        choose("message-go-back")
        await(hasText("Went back"))
        tag("replaces").assertDoesNotExist()
        assertEquals("better words\n\nmessage 3", controls.draft.text)
    }

    @Test
    fun undoTakesBackOnlyTheWordsSetAsideDuringAnEdit() = runTest {
        show()
        box.performTextInput("mine")
        hold("message 2")
        choose("message-edit")
        box.performTextReplacement("better words\n\nmessage 4")
        hold("message 4")
        choose("message-go-back")
        await(hasText("Went back"))
        choose("undo-went-back")
        assertEquals("better words\n\nmessage 4", controls.draft.text)
        choose("stop-replacing")
        assertEquals("mine", controls.draft.text)
    }

    @Test
    fun aLostReplyLeavesOutAnUnchangedEditOfALaterMessage() = runTest {
        val fake = show()
        hold("message 4")
        choose("message-edit")
        loseTheReplyFor("message 3", fake)
        await(hasText("Went back"))
        assertEquals("message 3", controls.draft.text)
        tag("replaces").assertDoesNotExist()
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
    fun anArchivedFolderKeepsTheMessageActionsExceptStartingANewSession() = runTest {
        val fake = show()
        fake.change(FakeMachine.project(archived = true))
        settle()
        hold("message 3")
        text("New session from here").assertDoesNotExist()
        text("Copy").assertIsDisplayed()
        text("Go back to here").assertIsDisplayed()
        choose("message-edit")
        box.assertTextContains("message 3")
        tag("stop-replacing").performClick()
        fake.change(FakeMachine.project())
        settle()
        hold("message 3")
        text("New session from here").assertIsDisplayed()
    }

    @Test
    fun forkUsesTheLatestCopyPointAndKeepsTheOriginalDraft() = runTest {
        val fake = show()
        box.performClick().performTextInput("Keep /fork")
        settle()
        tag("suggestion-0").assertTextContains("/fork")
        choose("suggestion-0")
        assertEquals("u4", fake.params("sessions.copy").single()["item"]!!.jsonPrimitive.content)
        assertTrue(openedSessions.single().startsWith("copy-"))
        assertEquals("Keep ", controls.draft.text)
        assertTrue(fake.params("sessions.send").isEmpty())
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
