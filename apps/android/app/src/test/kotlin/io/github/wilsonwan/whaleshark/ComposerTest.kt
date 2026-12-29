package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class ComposerTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private val message
        get() = tag("message")

    private val send
        get() = tag("send")

    private val stop
        get() = tag("stop")

    @Test
    fun theSessionComposerReturnsToOneRowWhenFocusLeaves() = runTest {
        open(0) {
            drop()
            features = listOf("dictation")
            connect()
        }
        val mic = tag("dictate")
        message.assertIsNotFocused()
        tag("model").assertDoesNotExist()
        val field = message.getUnclippedBoundsInRoot()
        val control = mic.assertIsDisplayed().getUnclippedBoundsInRoot()
        val plus = tag("attach").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(plus.top, control.top)
        assertTrue(plus.left < field.left && field.right < control.right)
        send.assertDoesNotExist()
        message.performClick().assertIsFocused()
        tag("model").assertIsDisplayed()
        assertTrue(mic.getUnclippedBoundsInRoot().top >= message.getUnclippedBoundsInRoot().bottom)
        compose.runOnIdle { focusManager.clearFocus() }
        message.assertIsNotFocused()
        tag("model").assertDoesNotExist()
        assertEquals(field, message.getUnclippedBoundsInRoot())
        assertEquals(control, mic.getUnclippedBoundsInRoot())
    }

    @Test
    fun sessionControlsFollowTheFieldInBothDirections() = runTest {
        open(0)
        settle()
        tag("compact-model").assertIsDisplayed().performClick()
        compose.dismissSheet("Model")
        message.assertIsNotFocused()
        val clock = compose.mainClock
        clock.autoAdvance = false
        fun position(time: Long): Float {
            clock.advanceTimeBy(time)
            compose.waitForIdle()
            val field = message.getUnclippedBoundsInRoot()
            return field.top.value - tag("attach").getUnclippedBoundsInRoot().top.value
        }
        val closed = position(16)
        message.performClick()
        val first = position(80)
        val second = position(64)
        val opened = position(240)
        assertTrue(
            "$closed $first $second $opened",
            closed > first && first > second && second > opened,
        )
        compose.runOnIdle { focusManager.clearFocus() }
        val back = position(80)
        assertTrue(opened < back && back < closed)
        message.performTouchInput { click(Offset(center.x, 12.dp.toPx())) }
        val reversed = position(128)
        message.assertIsFocused()
        assertTrue("$opened $reversed $back", opened < reversed && reversed < back)
        clock.autoAdvance = true
    }

    @Test
    fun anOverlongEditKeepsThePreviousEditInTheSameFrame() = runTest {
        open(0)
        val edit = message.fetchSemanticsNode().config[SemanticsActions.SetText].action!!
        compose.runOnIdle {
            assertTrue(edit(AnnotatedString("keep")))
            assertTrue(edit(AnnotatedString("a".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH + 1))))
        }
        message.assertTextContains("keep")
        send.assertIsNotEnabled()
        text("Messages are limited to 100,000 characters. You entered 100,001.").assertExists()
    }

    @Test
    fun stopRemainsAvailableUntilAModeChangeReplies() = runTest {
        val machine = open(0) { play("s", Turn.QUESTION) }
        settle()
        compose.collapseRequest()
        val gate = machine.hold("sessions.setMode")
        message.performClick()
        tag("model").performClick()
        tag("sheet-mode").performClick()
        tag("sheet-mode-auto").performClick()
        settle()
        tag("sheet-mode").assertIsNotEnabled()
        compose.dismissSheet("Model")
        stop.assertIsEnabled().performClick()
        settle()
        assertEquals(1, machine.params("sessions.stop").size)
        gate.complete(Unit)
        settle()
    }

    @Test
    @Config(qualifiers = "w720dp-h320dp-land")
    fun aMaximumMarkedReasonAndStopAreReachableInLandscape() = runTest {
        val reason = "\u202e".repeat(ProtocolLimits.MAX_HOLD_REASON_LENGTH)
        val machine =
            open(0) {
                change(
                    FakeMachine.session("s").sessionData {
                        put("state", "working")
                        putJsonObject("hold") {
                            put("reason", reason)
                            put("until", 123456)
                        }
                    }
                )
            }
        val time =
            android.text.format.DateFormat.getTimeFormat(compose.activity)
                .format(java.util.Date(123456))
        val label = text("In the background: ${revealHidden(reason).text} until $time")
        label.assertIsDisplayed()
        val before = label.getUnclippedBoundsInRoot().bottom
        label.performTouchInput { swipeUp() }
        label.assertIsDisplayed()
        assertTrue(label.getUnclippedBoundsInRoot().bottom < before)
        stop.assertIsDisplayed().performClick()
        tag("confirm").performClick()
        settle()
        assertEquals(1, machine.params("sessions.stop").size)
    }

    @Test
    fun aSpokenMessageTakesTheTimelineToItsEnd() = runTest {
        open(40)
        await(hasText("message 40"))
        compose.onNodeWithTag("timeline").performScrollToKey("u5")
        compose.onNodeWithText("message 40").assertIsNotDisplayed()
        compose.runOnIdle { checkNotNull(sessions.composer).spokenSent++ }
        compose.waitForIdle()
        compose.onNodeWithText("message 40").assertIsDisplayed()
    }

    @Test
    fun sendingGoesToTheEndWhileOtherEditsKeepTheReadersPlace() = runTest {
        val machine = open(40)
        await(hasText("message 40"))
        send.assertIsNotEnabled()
        message.performTextReplacement("  \n")
        send.assertIsNotEnabled()
        val one = message.getUnclippedBoundsInRoot().let { it.bottom - it.top }
        val long = (1..30).joinToString("\n")
        message.performTextReplacement(long)
        val height = message.getUnclippedBoundsInRoot().let { it.bottom - it.top }
        assertTrue(height > one)
        message.performTextReplacement("$long\n31")
        assertEquals(height, message.getUnclippedBoundsInRoot().let { it.bottom - it.top })
        assertTrue(machine.params("sessions.send").isEmpty())
        text("message 40").assertIsDisplayed()
        tag("jump-latest").assertDoesNotExist()
        timeline.performScrollToKey("u5")
        message.performTextReplacement("send this")
        send.assertIsEnabled().assertHeightIsAtLeast(48.dp)
        message.performTextReplacement("🦈".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH + 1))
        message.assertTextContains("send this")
        text("Messages are limited to 100,000 characters. You entered 100,001.").assertExists()
        send.assertIsNotEnabled()
        message.performTextReplacement("send this\nnow")
        machine.failNext("sessions.send", "session_busy", "still busy")
        send.performClick()
        settle()
        text("still busy")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        message.assertTextContains("send this\nnow")
        val gate = machine.hold("sessions.send")
        send.performClick()
        send.assertIsNotEnabled()
        settle()
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("text", "send this\nnow")
            },
            machine.params("sessions.send").last(),
        )
        message.performTextReplacement("newer edit")
        gate.complete(Unit)
        settle()
        message.assertTextContains("newer edit")
        stop.assertIsEnabled()
        text("message 40").assertIsDisplayed()
        tag("jump-latest").assertDoesNotExist()
        timeline.performScrollToKey("u5")
        message.performTextReplacement("newer edit\nof two lines")
        text("message 5").assertIsDisplayed()
        machine.drop()
        settle()
        text("message 5").assertIsDisplayed()
        tag("model").assertIsNotEnabled()
        text("Waiting for connection").assertExists()
        message.performTextReplacement("")
        stop.assertIsNotEnabled()
        machine.connect()
        settle()
        machine.failNext("sessions.stop", "internal", "stop failed")
        stop.performClick()
        settle()
        text("stop failed").assertExists()
        stop.performClick()
        settle()
        machine.drop()
        settle()
        message.performTextReplacement("offline")
        message.assertTextContains("offline")
        machine.connect()
        settle()
        send.performClick()
        settle()
        message.assertTextContains("")
        assertEquals(3, machine.params("sessions.send").size)
    }

    @Test
    fun draftAndWrittenTextStayOutOfTheSavedStateRegistry() = runTest {
        open(0)
        val composer = checkNotNull(sessions.composer)
        composer.draft = Draft("private draft")
        val registry = SaveableStateRegistry(null) { true }
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                CompositionLocalProvider(LocalSaveableStateRegistry provides registry) {
                    DraftField(
                        composer.input,
                        androidx.compose.ui.Modifier,
                        true,
                        "Message",
                    )
                    WrittenAnswer(
                        Draft("private answer"),
                        "Your answer",
                        "answer",
                        "Which one?",
                        true,
                    ) {}
                }
            }
        }
        message.assertTextContains("private draft")
        tag("answer").assertTextContains("private answer")
        compose.runOnIdle { assertFalse(registry.performSave().toString().contains("private")) }
    }

    @Test
    fun listRetryModeRefusalRefreshAndBusyProgressFollowTheDirectory() = runTest {
        val machine =
            open(0) {
                failNext("agents.list", "internal", "list failed")
                change(FakeMachine.session("s", mode = "future"))
            }
        text("list failed").assertExists()
        val gate = machine.hold("agents.list")
        tag("retry-agents").performClick()
        settle()
        message.performClick()
        tag("model").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        tag("model").performClick()
        val control = tag("sheet-mode")
        fun shows(mode: String) = control.assertTextEquals("Permissions", mode)
        shows("future")
        control.performClick()
        compose
            .onAllNodesWithText("The agent enforces this mode.", substring = true)
            .assertCountEquals(4)
        machine.failNext("sessions.setMode", "mode_unavailable", "no longer offered")
        val modeGate = machine.hold("sessions.setMode")
        tag("sheet-mode-auto").performClick()
        settle()
        control.assertIsNotEnabled()
        shows("future")
        modeGate.complete(Unit)
        settle()
        compose.onAllNodesWithText("no longer offered").onFirst().assertExists()
        assertEquals(3, machine.params("agents.list").size)
        machine.play("s", Turn.APPROVAL)
        settle()
        control.performClick()
        tag("sheet-mode-accept-edits").performClick()
        settle()
        shows("Accept edits")
        machine.change(FakeMachine.session("s", agent = "unknown"))
        settle()
        control.assertDoesNotExist()
        val session = FakeMachine.session("s")
        machine.change(
            session.changed {
                put("data", JsonObject(session.getValue("data").jsonObject - "mode"))
            }
        )
        settle()
        control.assertDoesNotExist()
    }

    @Test
    fun stopConfirmsChildWork() = runTest {
        val machine =
            open(0) {
                change(FakeMachine.session("s").sessionData { put("state", "working") })
                change(heldChild(5))
            }
        stop.performClick()
        settle()
        assertTrue(machine.params("sessions.stop").isEmpty())
        tag("confirm").assertExists()
        machine.change(heldChild(6))
        settle()
        tag("confirm").assertDoesNotExist()
        stop.performClick()
        tag("confirm").performClick()
        settle()
        assertEquals(1, machine.params("sessions.stop").size)
    }

    @Test
    fun stopConfirmsOnlyTheHoldItShowed() = runTest {
        val reason = "🦈".repeat(ProtocolLimits.MAX_HOLD_REASON_LENGTH - 1) + "\u202e"
        fun held(until: Long) =
            FakeMachine.session("s").sessionData {
                put("state", "working")
                putJsonObject("hold") {
                    put("reason", reason)
                    put("until", until)
                }
            }
        val machine = open(0) { change(held(123456)) }
        val time =
            android.text.format.DateFormat.getTimeFormat(compose.activity)
                .format(java.util.Date(123456))
        text("In the background: ${reason.dropLast(1)}hidden character U+202E until $time")
            .assertExists()
        stop.performClick()
        tag("cancel").performClick()
        stop.performClick()
        machine.change(held(234567))
        settle()
        tag("confirm").assertDoesNotExist()
        stop.performClick()
        machine.drop()
        machine.connect()
        settle()
        tag("confirm").assertDoesNotExist()
        assertTrue(machine.params("sessions.stop").isEmpty())
        stop.performClick()
        tag("confirm").performClick()
        settle()
        assertEquals(1, machine.params("sessions.stop").size)
        machine.change(FakeMachine.session("s"))
        settle()
        compose.onNodeWithText("In the background:", substring = true).assertDoesNotExist()
        machine.play("s", Turn.QUESTION)
        settle()
        compose.collapseRequest()
        stop.performClick()
        settle()
        tag("request").assertDoesNotExist()
        assertEquals(2, machine.params("sessions.stop").size)
    }

    @Test
    fun readsWhileDetachedAndRetriesOnlyTheRead() = runTest {
        val machine = open(1050)
        await(hasText("message 1050"))
        repeat(20) {
            sessions.timeline.value!!.loadOlder()
            testScheduler.runCurrent()
        }
        assertTrue(sessions.timeline.value!!.snapshot.value.detached)
        val gate = machine.hold("timeline.fetch")
        machine.failNext("timeline.fetch", "internal", "cannot read")
        machine.play("s", Turn.APPROVAL)
        settle()
        text("Loading the request…").assertExists()
        gate.complete(Unit)
        settle()
        text("cannot read").assertExists()
        tag("retry-request").performClick()
        settle()
        tag("choice-0").assertIsEnabled()
        machine.drop()
        settle()
        tag("choice-0").assertDoesNotExist()
        machine.connect()
        settle()
        tag("choice-0").assertIsEnabled()
        assertEquals(2, machine.params("timeline.subscribe").size)
        assertTrue(machine.params("sessions.answer").isEmpty())
    }
}
