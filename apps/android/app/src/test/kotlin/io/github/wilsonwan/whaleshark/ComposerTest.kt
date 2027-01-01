package io.github.wilsonwan.whaleshark

import android.Manifest
import android.view.KeyEvent
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class ComposerTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private val message
        get() = tag("message")

    private val send
        get() = tag("send")

    private val stop
        get() = tag("stop")

    private val resume
        get() = tag("resume")

    @Test
    fun piStatusLinesYieldToTheQuestionAndReturnWithTheLatestText() = runTest {
        fun status(first: String) =
            FakeMachine.session("s", agent = "pi").sessionData {
                putJsonArray("piStatus") {
                    add(first)
                    add("Two files")
                }
            }
        val fake = open(0) { change(status("Checking")) }
        await(hasText("Checking"))
        val second = text("Two files").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertTrue(
            second.top >= text("Checking").assertIsDisplayed().getUnclippedBoundsInRoot().bottom
        )
        assertTrue(second.bottom <= message.getUnclippedBoundsInRoot().top)
        fake.play("s", Turn.QUESTION)
        settle()
        await(hasText("Which file?"))
        fake.change(
            status("Finishing").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("id", "r-1")
                    put("kind", "question")
                    put("at", 1)
                    put("seq", 1)
                }
            }
        )
        settle()
        text("Finishing").assertDoesNotExist()
        compose.collapseRequest()
        await(hasText("Finishing"))
        fake.change(status("Finished"))
        await(hasText("Finished"))
        fake.change(FakeMachine.session("s", agent = "pi"))
        settle()
        text("Two files").assertDoesNotExist()
    }

    private fun end(seq: Int, outcome: String, stoppedBy: String? = null) = buildJsonObject {
        put("kind", "turn-end")
        put("id", "end-$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", seq)
        put("outcome", outcome)
        if (stoppedBy != null) put("stoppedBy", stoppedBy)
    }

    private fun restart(seq: Int, recovering: Boolean) = buildJsonObject {
        put("kind", "notice")
        put("id", "notice-$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", seq)
        put("text", if (recovering) "Continuing after the restart." else "The computer restarted.")
        if (recovering) put("startsTurn", true)
    }

    @Test
    fun stopThenResumeSendsOnceWithoutTakingTheQueueOrALaterDraftOnAnOlderServer() = runTest {
        val waiting = listOf(queued(), queued("two", "And then"))
        val fake =
            open(1) {
                setQueue("s", waiting)
                play("s", Turn.QUESTION)
            }
        compose.collapseRequest()
        stop.assertIsEnabled().performClick()
        settle()
        await(hasTestTag("resume"))
        assertTrue(fake.features.isEmpty())
        assertEquals(1, fake.params("sessions.stop").size)
        await(hasText("Stopped"))
        resume
            .assertContentDescriptionEquals("Resume")
            .assertHeightIsEqualTo(48.dp)
            .assertWidthIsEqualTo(48.dp)
        message.performClick().performKeyInput { pressKey(Key.Enter) }
        settle()
        assertTrue(fake.params("sessions.send").isEmpty())
        val start = fake.stall("sessions.send")
        val reply = fake.hold("sessions.send")
        resume.performTouchInput {
            advanceEventTime(1000)
            click()
        }
        settle()
        resume.assertIsNotEnabled().performClick()
        assertEquals(1, fake.params("sessions.send").size)
        start.complete(Unit)
        settle()
        stop.assertIsEnabled()
        resume.assertDoesNotExist()
        message.performTextInput("New draft")
        reply.complete(Unit)
        settle()
        assertEquals(
            sendMessage("s", "Continue where you stopped.", Delivery.START).params,
            fake.params("sessions.send").single(),
        )
        assertEquals(waiting, fake.waiting("s"))
        assertTrue(fake.params("sessions.unqueue").isEmpty())
        message.assertTextContains("New draft").assertIsFocused()
        await(hasText("Continue where you stopped."))
        send.assertIsEnabled()
        message.performTextClearance()
        stop.assertIsEnabled()
        resume.assertDoesNotExist()
    }

    @Test
    fun anInterruptedTurnKeepsTheReasonAndCanBeRetriedAfterARefusal() = runTest {
        val fake =
            open(
                3,
                {
                    when (it) {
                        1 -> row(1)
                        2 -> end(2, "interrupted")
                        else -> restart(3, false)
                    }
                },
            ) {
                change(conversation(state = "stopped"))
            }
        await(hasTestTag("resume"))
        await(hasText("The computer restarted."))
        text("Interrupted").assertExists()
        fake.failNext("sessions.send", "internal", "Try in a moment.")
        resume.performClick()
        settle()
        text("Try in a moment.")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        message.assertTextContains("")
        resume.assertIsEnabled().performClick()
        settle()
        assertEquals(
            List(2) { sendMessage("s", GO_ON_TEXT, Delivery.START).params },
            fake.params("sessions.send"),
        )
        text("Try in a moment.").assertDoesNotExist()
        resume.assertDoesNotExist()
    }

    @Test
    fun automaticRecoveryCancelsAPressAndPauseAndArchiveNeverOfferResume() = runTest {
        val fake = open(1, { end(1, "interrupted") }) { change(conversation(state = "stopped")) }
        await(hasTestTag("resume"))
        resume.performTouchInput { down(center) }
        fake.publish("s", restart(2, true))
        settle()
        resume.performTouchInput { up() }
        settle()
        resume.assertDoesNotExist()
        text("Interrupted").assertExists()
        fake.publish("s", end(3, "stopped", stoppedBy = "pause"))
        settle()
        text("Stopped by the pause").assertExists()
        resume.assertDoesNotExist()
        fake.publish("s", end(4, "stopped", stoppedBy = "restart"))
        settle()
        text("Cut off by the restart").assertExists()
        resume.assertIsEnabled()
        fake.publish("s", end(5, "stopped"))
        settle()
        resume.assertIsEnabled()
        fake.drop()
        settle()
        resume.assertDoesNotExist()
        fake.connect()
        settle()
        await(hasTestTag("resume"))
        fake.archive("s")
        settle()
        resume.assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun aProjectPausedAfterAnEarlierStopCannotBeContinuedFromTheBox() = runTest {
        val fake =
            open(1, { end(1, "stopped") }) {
                change(missions.add("shop", session = "s"))
                change(
                    conversation(state = "stopped").sessionData {
                        putJsonObject("mission") {
                            put("id", ScriptedMissions.id("shop"))
                            put("part", JsonNull)
                        }
                    }
                )
            }
        await(hasTestTag("resume"))
        val project = fake.missions.add("shop", session = "s")
        fake.change(project.sessionData { put("pausedAt", 10) })
        settle()
        resume.assertDoesNotExist()
        fake.change(project)
        settle()
        resume.assertIsEnabled()
        fake.change(FakeMachine.project(archived = true))
        settle()
        resume.assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun onlyTheLatestLiveTurnWithoutAnOpenRequestCanResume() {
        fun last(vararg parts: ItemContent, detached: Boolean = false) =
            TimelineSnapshot(
                    items =
                        parts.mapIndexed { i, part ->
                            TimelineItem("i$i", i + 1L, i + 1L, 0, part, encodedBytes = 0)
                        },
                    current = true,
                    detached = detached,
                )
                .resumableEnd()
        val stopped = ItemContent.TurnEnd(TurnOutcome.STOPPED, null)
        val ask =
            ItemContent.Request(
                "r",
                RequestDetails.Approval(
                    "List files",
                    null,
                    ApprovalSubject.Command("ls"),
                    emptyList(),
                ),
                RequestOutcome.OPEN,
                null,
                null,
                null,
            )
        assertEquals(
            "i0",
            last(
                stopped,
                ask.copy(outcome = RequestOutcome.CANCELLED),
                ItemContent.Notice("Later"),
            ),
        )
        assertNull(last(stopped, detached = true))
        assertNull(last(stopped, ask))
        assertNull(last(ask, stopped))
        assertNull(last(stopped, ItemContent.User("New work")))
        assertNull(last(stopped, ItemContent.User("Continuing", automatic = "restart")))
        assertNull(last(stopped, ItemContent.TurnEnd(TurnOutcome.FAILED, "Busy")))
    }

    @Test
    fun resumePrecedesVoiceButYieldsToTextAttachmentsQuotesEditingAndDictation() = runTest {
        shadowOf(compose.activity.application).grantPermissions(Manifest.permission.RECORD_AUDIO)
        open(2, { if (it == 1) row(1) else end(2, "stopped") }) {
            drop()
            features = listOf("dictation")
            connect()
            change(conversation(state = "stopped"))
        }
        sessions.microphone = TestMicrophone()
        val controls = checkNotNull(sessions.composer)
        await(hasTestTag("resume"))
        tag("talk").assertDoesNotExist()
        message.performClick().performTextInput("Next")
        send.assertIsEnabled()
        resume.assertDoesNotExist()
        message.performTextClearance()
        resume.assertIsEnabled()
        val file = Attachment("img", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
        compose.runOnIdle { controls.draft = Draft(attachments = listOf(file)) }
        resume.assertDoesNotExist()
        compose.runOnIdle {
            controls.draft = Draft(excerpts = listOf(Excerpt(ExcerptKind.QUOTE, "Reply", "Here")))
        }
        resume.assertDoesNotExist()
        compose.runOnIdle {
            controls.draft = Draft()
            controls.editSent("u1", ItemContent.User("message 1"))
        }
        message.performTextClearance()
        resume.assertDoesNotExist()
        compose.runOnIdle { controls.stopEditing() }
        resume.assertIsEnabled()
        tag("dictate").performClick()
        settle()
        tag("cancel-dictation").assertExists()
        resume.assertDoesNotExist()
        tag("cancel-dictation").performClick()
        settle()
        resume.assertIsEnabled()
    }

    @Test
    fun physicalReturnSendsOnceAndLeavesTheFieldFocusedWhileSoftReturnInsertsALine() = runTest {
        val fake = open(0)
        message.performClick().performTextInput("First")
        fun enter(repeat: Int = 0, flags: Int = 0, action: Int = KeyEvent.ACTION_DOWN) {
            compose.runOnIdle {
                compose.activity.window.callback.dispatchKeyEvent(
                    KeyEvent(0, 0, action, KeyEvent.KEYCODE_ENTER, repeat, 0, -1, 0, flags)
                )
            }
            settle()
        }
        enter(repeat = 1)
        enter(action = KeyEvent.ACTION_UP)
        message.assertTextContains("First")
        val input = checkNotNull(sessions.composer).input
        compose.runOnIdle { input.change(TextFieldValue("First", TextRange(5), TextRange(0, 5))) }
        enter()
        assertEquals(TextRange(0, 5), input.value.composition)
        compose.runOnIdle { input.moveCaret(5) }
        enter(flags = KeyEvent.FLAG_SOFT_KEYBOARD)
        message.assertIsFocused().assertTextContains("First\n")
        assertTrue(fake.params("sessions.send").isEmpty())
        message.performTextInput("Second")
        enter()
        enter(repeat = 1)
        enter(action = KeyEvent.ACTION_UP)
        message.assertIsFocused().assertTextContains("")
        assertEquals(JsonPrimitive("First\nSecond"), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun bothReturnKeysRespectTheChoiceShiftAndTheSharedSendShortcuts() = runTest {
        val phone = PhoneSettings()
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) { content() }
        }
        val fake =
            open(0) {
                drop()
                keepsSettings()
                connect()
                capabilities("steer")
                setQueue("s", emptyList())
                play("s", Turn.APPROVAL)
            }
        compose.collapseRequest()
        message.performClick().performTextInput("First")
        message.performKeyInput {
            keyDown(Key.ShiftLeft)
            pressKey(Key.NumPadEnter)
            keyUp(Key.ShiftLeft)
        }
        message.assertTextContains("First\n")
        message.performTextInput("line")
        message.performKeyInput { pressKey(Key.NumPadEnter) }
        settle()
        message.assertIsFocused()
        assertEquals(JsonPrimitive("steer"), fake.params("sessions.send").single()["delivery"])
        compose.runOnIdle {
            phone.returnKey("newline")
            phone.waitForEnd(true)
        }
        message.performTextInput("A")
        message.performKeyInput { pressKey(Key.Enter) }
        message.assertTextContains("A\n")
        message.performKeyInput { pressKey(Key.NumPadEnter) }
        message.assertTextContains("A\n\n")
        message.performKeyInput {
            keyDown(Key.ShiftLeft)
            pressKey(Key.Enter)
            keyUp(Key.ShiftLeft)
        }
        message.assertTextContains("A\n\n\n")
        message.performTextInput("B")
        message.performKeyInput {
            keyDown(Key.CtrlLeft)
            pressKey(Key.NumPadEnter)
            keyUp(Key.CtrlLeft)
        }
        settle()
        message.assertIsFocused().performTextInput("C")
        message.performKeyInput {
            keyDown(Key.MetaLeft)
            pressKey(Key.Enter)
            keyUp(Key.MetaLeft)
        }
        settle()
        message.assertIsFocused()
        assertEquals(
            listOf("First\nline" to "steer", "A\n\n\nB" to "queue", "C" to "queue"),
            fake.params("sessions.send").map {
                it.getValue("text").jsonPrimitive.content to
                    it.getValue("delivery").jsonPrimitive.content
            },
        )
    }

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
                CompositionLocalProvider(
                    LocalSaveableStateRegistry provides registry,
                    io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors provides
                        io.github.wilsonwan.whaleshark.theme.WhalesharkColors(false),
                ) {
                    DraftField(
                        composer.input,
                        androidx.compose.ui.Modifier,
                        true,
                        "Message",
                    )
                    WrittenAnswer(
                        androidx.compose.ui.text.input.TextFieldValue("private answer"),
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
