package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import java.text.DateFormat
import java.time.Duration
import java.util.Date
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.shadows.ShadowSystemClock

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class PlusSheetTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun TestScope.tap(value: String) {
        tag(value).performClick()
        settle()
    }

    private val shared
        get() = (compose.activity.application as WhalesharkApp).shared

    private val prompts
        get() = shared.prompts

    @Before
    fun asInTheApp() {
        val keeper = PromptKeeper()
        around = { content ->
            CompositionLocalProvider(
                LocalSharers provides Sharers(shared, false),
                LocalPromptKeeper provides keeper,
            ) {
                content()
                WindowLayers { keeper.Show() }
            }
        }
    }

    private val box
        get() = tag("message").fetchSemanticsNode().config[SemanticsProperties.EditableText].text

    private fun TestScope.removeBothAndRestoreSecond(first: String, second: String) {
        tap("remove-$first")
        tap("remove-$second")
        tag("undo-$first").assertContentDescriptionEquals("Undo removal of Review, row 1")
        compose.onNodeWithContentDescription("Undo removal of Review, row 2").performClick()
        settle()
        tag("remove-$second").assertContentDescriptionEquals("Remove Review, row 2")
        tag("undo-$first").performClick()
        settle()
        tag("remove-$first").assertContentDescriptionEquals("Remove Review, row 1")
    }

    @Test
    fun pendingPromptNamesSurviveEarlierExpiry() = runTest {
        for (id in listOf("a", "b", "c")) prompts.save("Review", "Check $id", id)
        open(1)
        settle()
        tap("attach")
        tap("add-prompt")
        tap("remove-a")
        compose.mainClock.advanceTimeBy(1000)
        tap("remove-b")
        compose.mainClock.advanceTimeBy(1000)
        tap("remove-c")
        compose.mainClock.advanceTimeBy(4200)
        settle()
        tag("undo-a").assertDoesNotExist()
        tag("undo-b").assertContentDescriptionEquals("Undo removal of Review, row 2")
        compose.onNodeWithContentDescription("Undo removal of Review, row 3").performClick()
        settle()
        assertEquals("c", prompts.all.value.single().id)
    }

    @Test
    fun pendingKeptNamesSurviveEarlierExpiry() = runTest {
        open(1)
        settle()
        for (body in listOf("notes", "changes")) {
            tag("message").performTextReplacement("Review\n$body")
            tap("attach")
            tap("keep-message")
        }
        tap("attach")
        tap("kept-messages")
        val (first, second) = checkNotNull(sessions.composer).input.kept
        tap("remove-${first.at}")
        advanceTimeBy(1000)
        tap("remove-${second.at}")
        advanceTimeBy(5200)
        settle()
        tag("undo-${first.at}").assertDoesNotExist()
        tag("undo-${second.at}").assertContentDescriptionEquals("Undo removal of Review, row 2")
    }

    @Test
    fun duplicateFirstLinesKeepDistinctActions() = runTest {
        open(1)
        settle()
        for (body in listOf("Review\nnotes", "Review \nchanges")) {
            tag("message").performTextReplacement(body)
            tap("attach")
            tap("keep-message")
        }
        tap("attach")
        tap("kept-messages")
        val input = checkNotNull(sessions.composer).input
        val (first, second) = input.kept
        removeBothAndRestoreSecond(first.at.toString(), second.at.toString())
        assertEquals(listOf(first, second), input.kept)
    }

    @Test
    fun duplicatePromptNamesKeepDistinctActions() = runTest {
        prompts.save("Review", "Check notes", "a")
        prompts.save("Review", "Check changes", "b")
        open(1)
        settle()
        tap("attach")
        tap("add-prompt")
        removeBothAndRestoreSecond("a", "b")
        assertEquals(listOf("a", "b"), prompts.all.value.map { it.id })
    }

    @Test
    fun keepAndSwapFromTheBoxWithAFreshUndoPeriodForEachRemoval() = runTest {
        val machine = open(1)
        settle()
        tap("attach")
        tag("keep-message").assertDoesNotExist()
        tag("kept-messages").assertDoesNotExist()
        tap("close-sheet")
        tag("message").performTextReplacement("First\nMore")
        tap("attach")
        tag("keep-message").assertTextContains("Keep for later")
        tap("keep-message")
        assertEquals("", box)
        val at = checkNotNull(sessions.composer).input.kept.single().at
        val date = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
        tag("message").performTextReplacement("Second")
        tap("attach")
        tag("kept-messages").assertTextContains("Kept messages (1)")
        tap("kept-messages")
        tag("kept-$at").assertTextContains("First").assertTextContains("${date.format(Date(at))}")
        tap("remove-$at")
        tag("kept-$at").assertDoesNotExist()
        compose.activityRule.scenario.recreate()
        showConversation(machine)
        settle()
        tag("undo-$at").assertContentDescriptionEquals("Undo removal of First")
        advanceTimeBy(3500)
        compose.mainClock.advanceTimeBy(3500)
        tap("undo-$at")
        tap("remove-$at")
        advanceTimeBy(3500)
        compose.mainClock.advanceTimeBy(3500)
        tap("undo-$at")
        tap("kept-$at")
        assertEquals("First\nMore", box)
        tap("attach")
        tap("kept-messages")
        text("Second").assertIsDisplayed()
    }

    @Test
    fun removedKeptMessageExpiresAfterLeavingTheConversation() = runTest {
        open(1)
        settle()
        tag("message").performTextReplacement("First")
        tap("attach")
        tap("keep-message")
        val input = checkNotNull(sessions.composer).input
        val row = input.kept.single()
        tap("attach")
        tap("kept-messages")
        tap("remove-${row.at}")
        visible.value = false
        sessions.selected.value = null
        settle()
        assertTrue(row in input.removedKept)
        assertFalse(input.showKept)
        advanceTimeBy(7000)
        compose.mainClock.advanceTimeBy(7000)
        settle()
        assertTrue(input.removedKept.isEmpty())
    }

    @Test
    fun compactSheetOnlyFocusesForWriting() = runTest {
        prompts.save("Review", "Check this", "review")
        open(1) { capabilities("commands") }
        settle()
        tap("attach")
        tap("add-prompt")
        tap("close-sheet")
        tag("compact-model").assertIsDisplayed()
        tag("message").assertIsNotFocused()
        tap("attach")
        tap("add-project-file")
        tag("message").assertIsNotFocused().assertTextContains("@")
        tag("model").assertIsDisplayed()
        tap("attach")
        tap("add-skill")
        tag("message").assertIsFocused()
        assertTrue(box.endsWith("/"))
        compose.runOnIdle { focusManager.clearFocus() }
        tap("attach")
        tap("add-prompt")
        tap("prompt-review")
        tag("message").assertIsFocused()
        assertTrue(box.endsWith("Check this"))
    }

    @Test
    fun theSheetHasLargeButtonsForFilesAndRowsForTheRest() = runTest {
        open(1) { capabilities("images", "files", "commands") }
        settle()
        tap("attach")
        for (source in listOf("camera", "photo", "file")) tag("attach-$source").assertIsDisplayed()
        for (row in listOf("project-file", "skill", "prompt")) tag("add-$row").assertIsDisplayed()
        text("Permissions").assertDoesNotExist()
    }

    @Test
    fun aFileOfTheProjectAndSkillsAreListedAtTheCaret() = runTest {
        val machine = open(1) { capabilities("commands") }
        settle()
        tag("message").performTextReplacement("Read")
        tap("attach")
        tap("add-project-file")
        assertEquals("Read @", box)
        tag("suggestions").assertExists()
        assertEquals(1, machine.params("files.find").size)
        tag("message").performTextReplacement("Read")
        tap("attach")
        tap("add-skill")
        assertEquals("Read /", box)
        assertEquals(1, machine.params("sessions.commands").size)
    }

    @Test
    fun aTextIsSavedChosenChangedAndRemoved() = runTest {
        val machine = open(1)
        settle()
        tag("message").performTextReplacement("Look for mistakes")
        tap("attach")
        tap("add-prompt")
        tag("new-prompt").assertTextContains("Save the text in the box")
        tap("new-prompt")
        tag("prompt-name").assertTextContains("Look for mistakes").performTextReplacement("Review")
        tap("save-prompt")
        val original = prompts.all.value.single()
        val id = original.id
        tag("prompt-$id").assertTextContains("Review")
        tap("remove-$id")
        assertTrue(prompts.all.value.isEmpty())
        compose.activityRule.scenario.recreate()
        showConversation(machine)
        settle()
        tap("undo-$id")
        assertEquals(original, prompts.all.value.single())
        tap("change-$id")
        tag("prompt-text").performTextReplacement("Look for mistakes\nand slow parts")
        tap("save-prompt")
        tap("prompt-$id")
        assertEquals("Look for mistakes\nLook for mistakes\nand slow parts", box)
        tag("prompts").assertDoesNotExist()
    }

    @Test
    fun rotatingDoesNotRestartTheTimeToUndoARemovedPrompt() = runTest {
        prompts.save("Review", "Look for mistakes", "review")
        val machine = open(1)
        settle()
        tap("attach")
        tap("add-prompt")
        tap("remove-review")
        ShadowSystemClock.advanceBy(Duration.ofSeconds(4))
        compose.activityRule.scenario.recreate()
        showConversation(machine)
        settle()
        tag("undo-review").assertContentDescriptionEquals("Undo removal of Review")
        compose.mainClock.advanceTimeBy(3000)
        settle()
        tag("undo-review").assertDoesNotExist()
        assertTrue(prompts.all.value.isEmpty())
    }

    @Test
    fun aPromptThatIsWrittenStaysWhenTheSheetClosesAndBackDropsIt() = runTest {
        prompts.save("Review", "Look for mistakes", "kept")
        open(1)
        settle()
        fun openPrompts() {
            tap("attach")
            tap("add-prompt")
        }
        fun closeSheet() {
            compose
                .onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.Dismiss))
                .performSemanticsAction(SemanticsActions.Dismiss)
            settle()
            tag("prompts-back").assertDoesNotExist()
        }
        openPrompts()
        tap("change-kept")
        tag("prompt-text").performTextReplacement("Look for slow parts")
        closeSheet()
        openPrompts()
        tag("prompt-text").assertTextContains("Look for slow parts")
        tap("prompts-back")
        tap("change-kept")
        tag("prompt-text").assertTextContains("Look for mistakes")
        closeSheet()
        openPrompts()
        tag("prompt-kept").assertExists()
        tap("new-prompt")
        tag("prompt-text").performTextInput("Read every file")
        tag("prompt-name").performTextInput("Read")
        closeSheet()
        openPrompts()
        tap("save-prompt")
        tag("prompts").assertExists()
        assertEquals(listOf("Read", "Review"), prompts.all.value.map { it.name })
    }

    @Test
    fun anOwnMessageBecomesAPromptAndAKeyIsRefused() = runTest {
        open(1)
        settle()
        val own = "message 1"
        text(own).performTouchInput { longClick() }
        settle()
        tap("keep-prompt")
        tag("prompt-text").performTextReplacement("Use ghp_" + "a1B2".repeat(9))
        tap("save-prompt")
        text("This looks like it has a key in it. Take the key out to save the prompt.")
            .assertIsDisplayed()
        tag("prompt-text").performTextReplacement(own)
        tap("save-prompt")
        assertEquals(own, prompts.all.value.single().name)
        tag("prompt-text").assertDoesNotExist()
    }

    @Test
    fun aMessageThatCanBeChangedAlsoBecomesAPrompt() = runTest {
        open(1) {
            drop()
            goesBack(
                buildJsonObject {
                    put("edit", true)
                    put("copy", true)
                }
            )
            connect()
        }
        settle()
        val own = "message 1"
        await(hasText(own))
        settle()
        text(own).performTouchInput { longClick() }
        settle()
        tag("message-edit").assertIsDisplayed()
        tap("keep-prompt")
        tap("save-prompt")
        assertEquals(own, prompts.all.value.single().name)
    }

    @Test
    fun withoutAConnectionPromptsStillWorkAndFilesSayWhyNot() = runTest {
        val machine = open(1) { capabilities("files", "commands") }
        settle()
        machine.drop()
        settle()
        tap("attach")
        tag("add-project-file").assertDoesNotExist()
        tag("add-skill").assertDoesNotExist()
        tag("add-prompt").assertExists()
        tap("attach-file")
        text("Files can be attached when test is connected.").assertExists()
    }
}
