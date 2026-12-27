package io.github.wilsonwan.whaleshark

import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class RequestInTheBoxTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun FakeMachine.answers() = params("sessions.answer").size

    @Test
    fun aNewRequestOpensWhileThePersonWritesAndGivesTheTextBack() = runTest {
        val machine = open(3)
        tag("message").performClick().performTextInput("half a thought")
        machine.play("s", Turn.APPROVAL)
        settle()
        tag("request").assertIsDisplayed()
        tag("message").assertDoesNotExist()
        tag("record").assertDoesNotExist()
        compose.collapseRequest()
        tag("message").assertTextContains("half a thought").assertIsFocused()
        compose.showRequest()
        tag("choice-0").performClick()
        settle()
        tag("request").assertDoesNotExist()
        tag("request-line").assertDoesNotExist()
        tag("message").assertTextContains("half a thought")
        await(hasTestTag("record"))
        assertEquals(1, machine.answers())
    }

    @Test
    fun aTapMeantForTheBoxDoesNotAnswer() = runTest {
        val machine = open(3) { play("s", Turn.APPROVAL) }
        settle()
        compose.collapseRequest()
        val line = tag("request-line")
        compose.mainClock.autoAdvance = false
        try {
            line.performClick()
            compose.mainClock.advanceTimeBy(ANSWER_DELAY - 200)
            tag("choice-0").performClick()
            compose.mainClock.advanceTimeBy(100)
            testScheduler.runCurrent()
            assertEquals(0, machine.answers())
            compose.mainClock.advanceTimeBy(ANSWER_DELAY)
            tag("choice-0").performClick()
            compose.mainClock.advanceTimeBy(100)
        } finally {
            compose.mainClock.autoAdvance = true
        }
        settle()
        assertEquals(1, machine.answers())
    }

    private fun touch(node: SemanticsNodeInteraction, flags: Int) {
        val target = node.fetchSemanticsNode()
        val view = (target.root as ViewRootForTest).view
        val finger = MotionEvent.PointerProperties().apply { id = 0 }
        val place =
            MotionEvent.PointerCoords().apply {
                x = target.boundsInWindow.center.x
                y = target.boundsInWindow.center.y
                pressure = 1f
                size = 1f
            }
        val start = SystemClock.uptimeMillis()
        compose.runOnUiThread {
            for ((index, action) in
                listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP).withIndex()) {
                val event =
                    MotionEvent.obtain(
                        start,
                        start + index * 20,
                        action,
                        1,
                        arrayOf(finger),
                        arrayOf(place),
                        0,
                        0,
                        1f,
                        1f,
                        0,
                        0,
                        InputDevice.SOURCE_TOUCHSCREEN,
                        flags,
                    )
                view.dispatchTouchEvent(event)
                event.recycle()
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun aTapThroughTheWindowOfAnotherAppDoesNotAnswer() = runTest {
        val machine = open(3) { play("s", Turn.APPROVAL) }
        settle()
        touch(tag("choice-0"), MotionEvent.FLAG_WINDOW_IS_OBSCURED)
        settle()
        assertEquals(0, machine.answers())
        text("Another app covers this request. Close it to answer.").assertExists()
        touch(tag("choice-0"), 0)
        settle()
        assertEquals(1, machine.answers())
    }

    @Test
    fun aRequestIsPutAwayAndTakenBackByDragging() = runTest {
        open(3) { play("s", Turn.QUESTION) }
        settle()
        tag("written-0").performTextInput("later")
        tag("request-top").performTouchInput { swipeDown(startY = centerY, endY = centerY + 300) }
        tag("request").assertDoesNotExist()
        tag("request-line").assertIsDisplayed().performTouchInput {
            swipeUp(startY = centerY, endY = centerY - 300)
        }
        tag("request").assertIsDisplayed()
        tag("written-0").assertTextContains("later")
    }

    @Test
    fun aRequestPutAwaySaysWhatIsAskedAndCannotBeAnsweredThere() = runTest {
        open(3) { play("s", Turn.APPROVAL) }
        settle()
        compose.collapseRequest()
        val line = tag("request-line").fetchSemanticsNode()
        val name = line.config[SemanticsProperties.ContentDescription].single()
        assertTrue(name, name.startsWith("Run this command?"))
        tag("choice-0").assertDoesNotExist()
        for (word in listOf("Allow", "Deny")) compose
            .onNode(hasText(word, substring = true) and hasClickAction())
            .assertDoesNotExist()
    }

    @Test
    @Config(fontScale = 2f)
    fun aRequestPutAwayWrapsLargeText() = runTest {
        open(3) { play("s", Turn.APPROVAL) }
        settle()
        compose.collapseRequest()
        val words =
            compose.onNode(
                hasText("Run this command?", substring = true) and
                    hasAnyAncestor(hasTestTag("request-line")),
                useUnmergedTree = true,
            )
        val layouts = mutableListOf<TextLayoutResult>()
        words.performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            assertTrue(it(layouts))
        }
        assertFalse(layouts.single().hasVisualOverflow)
    }

    @Test
    fun theNextRequestTakesThePlaceOfTheAnsweredOne() = runTest {
        val machine =
            open(3) {
                play("s", Turn.APPROVAL)
                play("s", Turn.QUESTION)
                play("s", Turn.TRUST)
            }
        settle()
        val count = compose.onNodeWithTag("request-count", useUnmergedTree = true)
        count.assertTextEquals("1 of 3")
        tag("choice-0").performClick()
        settle()
        tag("written-0").assertExists()
        count.assertTextEquals("1 of 2")
        tag("dismiss-request").performClick()
        settle()
        tag("trust-folder").assertExists()
        count.assertDoesNotExist()
        assertEquals(2, machine.answers())
    }

    @Test
    fun anOpenQuestionCanBeAnsweredAfterReturningToLatest() = runTest {
        val machine = open(300)
        machine.play("s", Turn.QUESTION)
        settle()
        tag("written-0").performTextInput("README.md")
        assertTrue(machine.params("timeline.fetch").isEmpty())
        machine.publish("s", *(302..360).map { row(it) }.toTypedArray())
        settle()
        val store = checkNotNull(sessions.timeline.value)
        assertTrue(store.loadTo(40))
        assertTrue(store.snapshot.value.detached)
        store.returnToLatest()
        settle()
        assertTrue(store.snapshot.value.items.none { it.seq == 301L })
        tag("send-answer").performClick()
        settle()
        assertEquals(1, machine.answers())
    }

    @Test
    fun halfAnswersOutliveThePage() = runTest {
        open(3) { play("s", Turn.QUESTION) }
        settle()
        tag("written-0").performTextInput("half written")
        compose.runOnIdle { visible.value = false }
        settle()
        compose.runOnIdle { visible.value = true }
        settle()
        await(hasTestTag("written-0"))
        tag("written-0").assertTextContains("half written")
    }

    @Test
    fun aHalfAnswerStandsInTheMessageBoxWhenItsQuestionClosesElsewhere() = runTest {
        val machine = open(3) { play("s", Turn.QUESTION) }
        settle()
        tag("written-0").performTextInput("half written")
        machine.change(FakeMachine.session("s"))
        settle()
        assertEquals("half written", checkNotNull(sessions.composer).draft.text)
        text("The question no longer waits for an answer. What you wrote is in the box.")
            .assertExists()
        assertNull(checkNotNull(sessions.composer).failure)
        tag("message").performTextInput("!")
        settle()
        text("The question no longer waits for an answer. What you wrote is in the box.")
            .assertDoesNotExist()
    }

    @Test
    fun aSavedActivityHoldsHalfAnswers() {
        val answers = (compose.activity.application as ScriptedApp).answers
        val key = AnswerKey("m", "s", "e", "r", 1)
        val question = Question("Which?", null, emptyList(), false, true)
        val asked = RequestDetails.Questions(listOf(question))
        answers.keep(key, asked, listOf(Response().write("half written", false)))
        val state = Bundle()
        compose.runOnIdle {
            InstrumentationRegistry.getInstrumentation()
                .callActivityOnSaveInstanceState(compose.activity, state)
        }
        assertTrue(state.containsText("half written"))
    }

    @Test
    fun anAnsweredRequestIsOneLineThatOpensToWhatWasAsked() = runTest {
        val machine = open(3) { play("s", Turn.APPROVAL) }
        settle()
        tag("choice-0").performClick()
        settle()
        await(hasTestTag("record"))
        val line = tag("record").fetchSemanticsNode()
        val name = line.config[SemanticsProperties.ContentDescription].single()
        assertTrue(name, name.startsWith("Allowed · ") || name.startsWith("Denied · "))
        tag("record").performClick()
        tag("record-sheet").assertIsDisplayed()
        assertEquals(1, machine.answers())
    }
}
