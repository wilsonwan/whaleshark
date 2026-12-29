package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import androidx.activity.ComponentDialog
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.shadows.ShadowDialog

/** The sheet with the task of a suggested thread. */
class SuggestionSheetTest : SuggestionFixture() {
    private val task = "Build The cart."

    private suspend fun TestScope.sheet(
        prepare: suspend FakeMachine.() -> Unit = { suggestions() }
    ) =
        shop(prepare = prepare).also {
            openChat()
            press("suggestion-${id("cart")}")
            tag("suggestion-sheet").assertExists()
        }

    private fun reads(text: String) = tag("suggestion-task").assertTextEquals(text)

    private fun TestScope.write(text: String) {
        if (!shows("suggestion-field")) press("change-task")
        tag("suggestion-field").performTextReplacement(text)
        settle()
    }

    private fun written(text: String) = tag("suggestion-field").assert(hasText(text))

    private fun FakeMachine.tasks() =
        sent("changeTask").map { it.getValue("task").jsonPrimitive.content }

    private fun savedOnce() {
        assertEquals("Task saved", outcome())
        tag("suggestion-outcome")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
    }

    @Test
    fun theWholeTaskIsRead() = runTest {
        val long = "First line\n\n" + "A sentence of the task. ".repeat(100)
        sheet { suggestions(planned(cart, long), planned(pay)) }
        reads(long)
        compose
            .onNode(
                hasText("Keeps what the person wants to buy.") and hasTestTag("suggestion-about")
            )
            .assertExists()
        for (button in listOf("start-suggestion", "change-task", "put-away")) tag(button)
            .assertIsDisplayed()
            .assertIsEnabled()
        press("close-suggestion")
        gone("suggestion-sheet")
    }

    @Test
    fun invisibleCharactersAreShownWithoutChangingWhatIsSaved() = runTest {
        val original = "The\u200bcart\n\nKeep the total."
        val fake = sheet { suggestions(planned(cart, original)) }
        reads("Thehidden character U+200Bcart\n\nKeep the total.")
        press("change-task")
        tag("suggestion-field").assertTextContains(revealHidden(original).text)
        val next = "The\u200bcart\n\nShow the total. 🌱\u2060"
        write(next)
        tag("suggestion-field").assertTextContains(revealHidden(next).text)
        press("save-task")
        val call = fake.sent("changeTask").single()
        assertEquals(JsonPrimitive(original), call["ifUnchanged"])
        assertEquals(JsonPrimitive(next), call["task"])
        reads(revealHidden(next).text)
    }

    @Test
    fun copyingTheTaskKeepsItsLineBreaksAndOriginalCharacters() = runTest {
        val original = "\nA\u200bcart 🌱\u2060\n\nhidden character U+200B\n"
        sheet { suggestions(planned(cart, original)) }
        val shown =
            tag("suggestion-task").fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertEquals(revealHidden(original).text, shown.text)
        assertEquals(original, selectionText(listOf(shown)))
        val end = shown.text.indexOf("\n\n")
        assertEquals("A\u200bcart 🌱\u2060", selectionText(listOf(shown.subSequence(1, end))))
        assertEquals("\n", selectionText(listOf(shown.subSequence(0, 1))))
    }

    private suspend fun TestScope.checkTaskCopy(original: String, copy: () -> Unit) {
        sheet { suggestions(planned(cart, original)) }
        tag("suggestion-task").performTouchInput {
            down(Offset(4f, centerY))
            advanceEventTime(1000)
            for (step in 1..4) moveTo(Offset(right * step / 4, centerY), 100)
            up()
        }
        awaits { shows("copy-selection") }
        copy()
        settle()
        val clipboard = compose.activity.getSystemService(ClipboardManager::class.java)
        assertEquals(original, clipboard.primaryClip!!.getItemAt(0).text.toString())
    }

    @Test
    fun theCopyButtonTakesTheCharacterBehindTheMark() = runTest {
        checkTaskCopy("Cart \u200b total") { press("copy-selection") }
    }

    @Test
    fun ctrlCTakesTheCharacterBehindTheMark() = runTest {
        checkTaskCopy("Pay \u200b today") {
            tag("suggestion-task").performKeyInput {
                keyDown(Key.CtrlLeft)
                pressKey(Key.C)
                keyUp(Key.CtrlLeft)
            }
        }
    }

    @Test
    fun theLastTaskAndUnsentWordsStayOnThePhoneWhileDisconnected() = runTest {
        val fake = sheet()
        reads(task)
        fake.drop()
        settle()
        reads(task)
        for (button in listOf("put-away", "change-task", "start-suggestion")) tag(button)
            .assertIsNotEnabled()
        fake.connect()
        settle()
        write("A draft.")
        fake.drop()
        settle()
        written("A draft.")
        tag("save-task").assertIsNotEnabled()
        tag("start-suggestion").assertIsNotEnabled()
        fake.connect()
        settle()
        written("A draft.")
        tag("save-task").assertIsEnabled()
        assertTrue(fake.tasks().isEmpty())
        assertTrue(fake.starts().isEmpty())
    }

    @Test
    fun aThreadWithoutATaskSaysSo() = runTest {
        sheet { suggestions(planned(cart, "")) }
        assertTrue(has(NO_TASK))
        press("change-task")
        written("")
        tag("save-task").assertIsNotEnabled()
        tag("start-suggestion").assertIsEnabled()
    }

    @Test
    fun readingThatTakesLongOrFailsSaysSo() = runTest {
        lateinit var held: CompletableDeferred<Unit>
        val fake = sheet {
            suggestions()
            failNext("missions.get", "failed", "The disk is full.")
            held = hold("missions.get")
        }
        assertTrue(has("Loading the task…"))
        held.complete(Unit)
        settle()
        assertTrue(has("The disk is full."))
        press("read-task-again")
        reads(task)
        assertEquals(2, fake.reads())
    }

    @Test
    fun aChangedTaskIsSaved() = runTest {
        val fake = sheet()
        press("change-task")
        tag("suggestion-field").assertIsFocused()
        written(task)
        tag("save-task").assertIsNotEnabled()
        val next = "Build the cart well."
        write(next)
        press("save-task")
        reads(next)
        savedOnce()
        assertEquals(
            Missions.changeTask(id("shop"), id("cart"), next, task).params,
            fake.sent("changeTask").single(),
        )
        assertEquals(emptyList<List<String>>(), fake.starts())
        tag("suggestion-sheet").assertExists()
    }

    @Test
    fun startSavesFirst() = runTest {
        val fake = sheet()
        write("Build the cart well.")
        val held = fake.hold("missions.changeTask")
        press("start-suggestion")
        assertEquals(listOf("Build the cart well."), fake.tasks())
        assertTrue(fake.starts().isEmpty())
        held.complete(Unit)
        settle()
        assertEquals(listOf(listOf("cart")), fake.starts())
        gone("suggestion-sheet")
        gone("suggestion-outcome")
        fake.change(listed(cart, "working", session = "one"))
        pass(500)
        assertEquals("Started the thread The cart", outcome())
    }

    @Test
    fun aPauseDuringASavePreventsTheStart() = runTest {
        val fake = sheet()
        write("Build the cart well.")
        val held = fake.hold("missions.changeTask")
        press("start-suggestion")
        fake.change(
            fake.missions.add(
                "shop",
                "New shop",
                session = "chat",
                parts = listOf(planned(cart, "Build the cart well.")),
                pausedAt = 5,
            )
        )
        settle()
        held.complete(Unit)
        settle()
        assertEquals(listOf("Build the cart well."), fake.tasks())
        assertTrue(fake.starts().isEmpty())
        tag("start-suggestion").assertIsNotEnabled()
        reads("Build the cart well.")
    }

    @Test
    fun anotherTaskArrivingBeforeTheSaveReplyDoesNotStartSilently() = runTest {
        val fake = sheet()
        write("Mine.")
        val held = fake.hold("missions.changeTask")
        press("start-suggestion")
        fake.elsewhere("Theirs.")
        settle()
        held.complete(Unit)
        settle()
        assertTrue(has(CHANGED_ELSEWHERE))
        assertTrue(fake.starts().isEmpty())
        written("Mine.")
        press("take-other")
        reads("Theirs.")
    }

    @Test
    fun anUnchangedTaskOnlyStarts() = runTest {
        val fake = sheet()
        press("change-task")
        press("start-suggestion")
        assertEquals(emptyList<String>(), fake.tasks())
        assertEquals(listOf(listOf("cart")), fake.starts())
    }

    @Test
    fun aRefusedSaveStartsNothingAndKeepsTheWords() = runTest {
        val fake = sheet()
        write("Build the cart well.")
        fake.failNext("missions.changeTask", "failed", "The disk is full.")
        press("start-suggestion")
        assertEquals(emptyList<List<String>>(), fake.starts())
        assertTrue(has("The disk is full."))
        written("Build the cart well.")
        fake.failNext("missions.startThreads", "failed", "The folder is gone.")
        press("start-suggestion")
        assertFalse(has("The disk is full."))
        assertTrue(has("The folder is gone."))
        tag("suggestion-sheet").assertExists()
        reads("Build the cart well.")
    }

    @Test
    fun aTaskThatIsTooLongIsSaidAndNotCut() = runTest {
        val fake = sheet()
        write("🌱".repeat(3_599))
        gone("suggestion-length")
        write("🌱".repeat(3_600))
        tag("suggestion-length").assertTextEquals("3,600 of 4,000 characters")
        write("🌱".repeat(4_000))
        tag("suggestion-length").assertTextEquals("4,000 of 4,000 characters")
        tag("save-task").assertIsEnabled()
        write("🌱".repeat(4_001))
        assertTrue(has("The task is too long. It has 4,001 characters and may have 4,000."))
        for (button in listOf("save-task", "start-suggestion")) tag(button).assertIsNotEnabled()
        written("🌱".repeat(4_001))
        write(" ")
        tag("save-task").assertIsNotEnabled()
        assertEquals(emptyList<String>(), fake.tasks())
    }

    private suspend fun FakeMachine.elsewhere(text: String) =
        change(
            missions.plan(
                "shop",
                part("cart", cart.second, "next", detail = text, updatedAt = 50),
                planned(pay),
                planned(mail),
            )
        )

    @Test
    fun aTaskChangedElsewhereShowsAtOnce() = runTest {
        val fake = sheet()
        fake.elsewhere("Another task.")
        settle()
        reads("Another task.")
        press("change-task")
        written("Another task.")
        fake.elsewhere("A newer task.")
        settle()
        written("A newer task.")
        gone("keep-mine")
        tag("save-task").assertIsNotEnabled()
        write("With changes.")
        press("save-task")
        assertEquals(
            JsonPrimitive("A newer task."),
            fake.sent("changeTask").single()["ifUnchanged"],
        )
    }

    @Test
    fun twoChangesAreNeverMixed() = runTest {
        val fake = sheet()
        write("Mine.")
        fake.elsewhere("Another task.")
        settle()
        assertTrue(has(CHANGED_ELSEWHERE))
        written("Mine.")
        gone("save-task")
        gone("start-suggestion")
        press("keep-mine")
        assertEquals(listOf("Mine."), fake.tasks())
        assertFalse("ifUnchanged" in fake.sent("changeTask").single())
        reads("Mine.")
        savedOnce()
        assertEquals(emptyList<List<String>>(), fake.starts())
    }

    @Test
    fun theOtherChangeCanBeTaken() = runTest {
        val fake = sheet()
        write("Mine.")
        fake.missions.plan(
            "shop",
            part("cart", cart.second, "next", detail = "Another task.", updatedAt = 50),
        )
        fake.failNext("missions.changeTask", "conflict", "It is another one now.")
        press("save-task")
        assertTrue(has(CHANGED_ELSEWHERE))
        gone("suggestion-outcome")
        assertFalse(has("It is another one now."))
        written("Mine.")
        press("take-other")
        reads("Another task.")
        assertEquals(1, fake.tasks().size)
    }

    @Test
    fun aConflictCanBeReadAgainWithoutLosingTheDraft() = runTest {
        val fake = sheet()
        write("Mine.")
        fake.missions.plan("shop", planned(cart, "Another task."))
        fake.failNext("missions.changeTask", "conflict", "It has changed.")
        fake.failNext("missions.get", "failed", "The disk is full.")
        press("start-suggestion")
        assertTrue(has(CHANGED_ELSEWHERE))
        assertTrue(has("The disk is full."))
        tag("take-other").assertIsNotEnabled()
        written("Mine.")
        press("read-task-again")
        written("Mine.")
        press("take-other")
        reads("Another task.")
        assertTrue(fake.starts().isEmpty())
    }

    @Test
    fun changesAreNotLostByClosing() = runTest {
        val fake = sheet()
        press("change-task")
        press("close-suggestion")
        gone("suggestion-sheet")
        press("suggestion-${id("cart")}")
        write("Mine.")
        press("close-suggestion")
        assertTrue(has("Discard your changes?"))
        assertTrue(has("Keep writing"))
        press("cancel")
        written("Mine.")
        compose.activityRule.scenario.recreate()
        settle()
        written("Mine.")
        press("close-suggestion")
        press("confirm")
        gone("suggestion-sheet")
        assertEquals(emptyList<String>(), fake.tasks())
        press("suggestion-${id("cart")}")
        reads(task)
    }

    @Test
    fun backDraggingAndAPressOutsideAllAskBeforeDiscarding() = runTest {
        val fake = sheet()
        write("Still writing.")
        fun keep() {
            settle()
            assertTrue(has("Discard your changes?"))
            tag("confirm").assertTextEquals("Discard")
            tag("cancel").assertTextEquals("Keep writing")
            press("cancel")
            written("Still writing.")
        }
        compose.runOnUiThread {
            val dialog = ShadowDialog.getLatestDialog() as ComponentDialog
            dialog.onBackPressedDispatcher.onBackPressed()
        }
        keep()
        compose
            .onNode(hasText("The cart") and isHeading() and hasAnyAncestor(isDialog()))
            .performTouchInput { swipeDown(startY = centerY, endY = centerY + 500f) }
        keep()
        compose.onNode(isDialog()).performTouchInput { click(Offset(8f, 8f)) }
        keep()
        assertTrue(fake.tasks().isEmpty())
        assertTrue(fake.starts().isEmpty())
    }

    /** Lets Android end the app, and waits for what the person wrote. */
    private fun TestScope.endsAndReturns(text: String) {
        val run = appRun
        try {
            endApp()
            settle()
            loaded("suggestion-field")
            written(text)
            tag("save-task").assertIsEnabled()
        } finally {
            appRun = run
        }
    }

    @Test
    fun nothingIsLostWhenThePhoneIsTurnedOrAndroidEndsTheApp() = runTest {
        sheet()
        write("Mine.")
        for (turned in listOf("w900dp-h400dp-land", "w360dp-h640dp-port")) {
            RuntimeEnvironment.setQualifiers(turned)
            compose.activityRule.scenario.recreate()
            settle()
            written("Mine.")
        }
        endsAndReturns("Mine.")
    }

    @Test
    fun theOverviewKeepsWhatWasWrittenToo() = runTest {
        shop()
        openChat()
        go("project-overview")
        tag("overview-list").performScrollToNode(hasTestTag("thread-${id("cart")}"))
        press("thread-${id("cart")}")
        write("Mine.")
        endsAndReturns("Mine.")
        press("close-suggestion")
        press("confirm")
        gone("suggestion-sheet")
    }

    @Test
    fun whatHappensToTheThreadShowsWhileTheSheetIsOpen() = runTest {
        val fake = sheet()
        fake.change(listed(cart, "queued"))
        settle()
        tag("suggestion-stand").assert(hasAnyChild(hasText(STARTS_LATER)))
        tag("put-away").assertIsEnabled()
        gone("start-suggestion")
        fake.change(listed(cart, "queued", starting = true))
        settle()
        assertTrue(has("Starting"))
        gone("put-away")
        reads(task)
        fake.change(listed(cart, "working", session = "one"))
        settle()
        assertTrue(has("It has started."))
        reads(task)
        press("open-thread")
        assertTrue(has("Session one"))
    }

    @Test
    fun aDraftGoesWithItsThreadWhenANewerCardTakesItOver() = runTest {
        val fake = sheet()
        write("Keep the cart for one year.")
        fake.publish("chat", say(4, "One change."), suggests(5, cart))
        fake.change(listed(cart, card = 5))
        settle()
        written("Keep the cart for one year.")
        press("start-suggestion")
        gone("suggestion-sheet")
        assertEquals(listOf("Keep the cart for one year."), fake.tasks())
        assertEquals(listOf(listOf("cart")), fake.starts())
        find("suggestion-${id("cart")}")
        row("cart").assert(hasAnyAncestor(hasTestTag("item-l5")))
        assertTrue(said("cart").endsWith(", starting"))
    }

    @Test
    fun wordsAreKeptWhenTheThreadStartsElsewhere() = runTest {
        val fake = sheet()
        write("Mine.")
        fake.change(listed(cart, "working", session = "one"))
        settle()
        gone("suggestion-field")
        tag("suggestion-written").assertTextEquals("Mine.")
        press("open-thread")
        assertTrue(has("Discard your changes?"))
        press("confirm")
        assertTrue(has("Session one"))
    }

    @Test
    fun aThreadIsPutAwayAndBroughtBack() = runTest {
        val fake = sheet()
        press("put-away")
        fake.change(listed(cart, "archived"))
        settle()
        assertTrue(has("Put away. It will not start."))
        gone("start-suggestion")
        assertEquals(1, fake.sent("changeThread").size)
        press("bring-back")
        fake.change(listed(cart))
        settle()
        tag("start-suggestion").assertIsEnabled()
        reads(task)
    }

    @Test
    fun aThreadThatTheProjectDroppedSaysSo() = runTest {
        val fake = shop(threads = emptyList())
        openChat()
        press("suggestion-${id("cart")}")
        fake.change(fake.missions.plan("shop", planned(pay), planned(mail)))
        settle()
        assertTrue(has("$NOT_SUGGESTED."))
        gone("start-suggestion")
    }

    @Test
    fun aLongTaskLeavesItsActionsInViewEvenOnAShortScreen() = runTest {
        sheet { suggestions(planned(cart, "A line of the task.\n".repeat(60))) }
        RuntimeEnvironment.setQualifiers("w560dp-h300dp-land")
        compose.activityRule.scenario.recreate()
        settle()
        for (button in listOf("put-away", "change-task", "start-suggestion")) tag(button)
            .assertIsDisplayed()
        press("change-task")
        for (button in listOf("put-away", "save-task", "start-suggestion")) tag(button)
            .assertIsDisplayed()
    }

    @Test
    fun everyButtonIsReachedOnALowScreenWithLargeText() = runTest {
        sheet { suggestions(planned(cart, "A sentence of the task. ".repeat(60))) }
        RuntimeEnvironment.setFontScale(2f)
        RuntimeEnvironment.setQualifiers("w640dp-h280dp-land")
        compose.activityRule.scenario.recreate()
        settle()
        val buttons = listOf("put-away", "change-task", "start-suggestion", "close-suggestion")
        for (button in buttons) tag(button).performScrollTo().assertIsDisplayed()
        tag("change-task").performScrollTo()
        press("change-task")
        tag("suggestion-field").performScrollTo().assertIsDisplayed()
        for (button in listOf("put-away", "save-task", "start-suggestion")) tag(button)
            .reach()
            .assertIsDisplayed()
    }

    @Test
    fun aPauseKeepsTheWords() = runTest {
        val fake = sheet()
        write("Mine.")
        fake.change(
            fake.missions.add(
                "shop",
                "New shop",
                session = "chat",
                parts = listOf(planned(cart), planned(pay), planned(mail)),
                pausedAt = 5,
            )
        )
        settle()
        written("Mine.")
        for (button in listOf("save-task", "start-suggestion", "put-away")) tag(button)
            .assertIsNotEnabled()
        compose.onAllNodesWithTag("project-resume").onLast().performClick()
        settle()
        tag("save-task").assertIsEnabled()
    }

    @Test
    fun theOverviewOpensTheTaskToo() = runTest {
        val search = planned("search" to "The search")
        val fake =
            shop(
                threads =
                    listOf(listed(cart, why = "The folder is gone."), listed(mail, "archived"))
            ) {
                suggestions(planned(cart), search)
            }
        go("place-MISSIONS", "project-${id("shop")}", "project-overview")
        fun open(name: String) {
            tag("overview-list").performScrollToNode(hasTestTag("thread-${id(name)}"))
            press("thread-${id(name)}")
        }
        assertTrue(has("The folder is gone."))
        open("cart")
        reads(task)
        tag("start-suggestion").assertTextEquals("Try again")
        press("close-suggestion")
        open("search")
        reads("Build The search.")
        press("close-suggestion")
        tag("overview-list").performScrollToNode(hasTestTag("threads-ARCHIVED"))
        press("threads-ARCHIVED")
        assertTrue(has(PUT_AWAY_LINE))
        open("mail")
        assertTrue(has("Bring it back to read its task."))
        assertTrue(has("Says when the order comes."))
        press("bring-back")
        assertEquals(JsonPrimitive(false), fake.sent("changeThread").single()["dismissed"])
        fake.change(listed(mail))
        fake.change(fake.missions.plan("shop", planned(cart), search, planned(mail)))
        settle()
        reads("Build The mail after an order.")
        tag("start-suggestion").assertIsEnabled()
        press("put-away")
        assertEquals(JsonPrimitive(true), fake.sent("changeThread").last()["dismissed"])
        fake.change(listed(mail, "archived"))
        fake.change(fake.missions.plan("shop", planned(cart), search))
        settle()
        assertTrue(has("Put away. It will not start."))
        press("close-suggestion")
        tag("overview-list").performScrollToNode(hasTestTag("threads-ARCHIVED"))
        open("mail")
        tag("bring-back").assertIsEnabled()
        assertTrue(fake.starts().isEmpty())
    }
}
