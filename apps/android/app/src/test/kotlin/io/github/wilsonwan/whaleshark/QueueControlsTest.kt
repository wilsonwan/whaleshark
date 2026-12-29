package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class QueueControlsTest : ConversationFixture() {
    private fun tag(id: String) = compose.onNodeWithTag(id)

    private val send
        get() = tag("send")

    private val message
        get() = tag("message")

    private val polite =
        SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)

    private suspend fun TestScope.workingSession(
        phone: PhoneSettings,
        vararg extraCapabilities: String,
    ): FakeMachine {
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) { content() }
        }
        val fake =
            open(0) {
                drop()
                keepsSettings()
                connect()
                capabilities("steer", *extraCapabilities)
                setQueue("s", emptyList())
                play("s", Turn.APPROVAL)
            }
        compose.collapseRequest()
        return fake
    }

    @Test
    fun holdingSendOfflineDoesNotOfferStop() = runTest {
        val fake = workingSession(PhoneSettings())
        fake.drop()
        settle()
        message.performTextReplacement("later")
        val actions =
            send
                .assertIsEnabled()
                .fetchSemanticsNode()
                .config
                .getOrNull(SemanticsActions.CustomActions)
        assertFalse(actions.orEmpty().any { it.label == "Stop the agent" })
        send.performTouchInput { longClick() }
        text("Stop the agent").assertDoesNotExist()
    }

    private fun assertStopStandsBesideSend() {
        val stop = tag("stop").assertIsDisplayed().getUnclippedBoundsInRoot()
        val sends = send.assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(48.dp, stop.width)
        assertEquals(48.dp, stop.height)
        assertEquals(sends.left, stop.right)
        assertEquals(sends.top, stop.top)
    }

    @Test
    fun stopStaysBesideSendAndKeepsTheWords() = runTest {
        val fake =
            open(0) {
                capabilities("steer")
                change(conversation(state = "working"))
                setQueue("s", emptyList())
            }
        settle()
        tag("stop").assertIsEnabled()
        send.assertDoesNotExist()
        message.performClick().performTextReplacement("half a thought")
        assertStopStandsBesideSend()
        compose.runOnIdle { focusManager.clearFocus() }
        message.assertIsNotFocused()
        assertStopStandsBesideSend()
        send.assertIsEnabled()
        fake.drop()
        settle()
        assertStopStandsBesideSend()
        tag("stop").assertIsNotEnabled()
        fake.connect()
        settle()
        val stopping = fake.hold("sessions.stop")
        tag("stop").assertIsEnabled().performClick()
        settle()
        tag("stop").assertIsNotEnabled()
        stopping.complete(Unit)
        settle()
        assertEquals(1, fake.params("sessions.stop").size)
        fake.change(conversation())
        settle()
        assertTrue(fake.params("sessions.send").isEmpty())
        message.assertTextContains("half a thought")
        tag("stop").assertDoesNotExist()
        send.assertContentDescriptionEquals("Send").assertIsEnabled()
    }

    @Test
    fun stopStaysBesideSaveWhileAWaitingMessageIsChanged() = runTest {
        open(0) {
            drop()
            features = listOf(QUEUE_EDITS)
            connect()
            change(conversation(state = "working"))
            setQueue("s", listOf(queued()))
        }
        settle()
        tag("edit-one").performClick()
        settle()
        message.assertTextContains("next")
        send.assertContentDescriptionEquals("Save")
        assertStopStandsBesideSend()
        message.performTextReplacement("")
        send.assertDoesNotExist()
        tag("stop").assertIsEnabled()
    }

    @Test
    fun returnWaitsForCommandsEvenWhenTheServerCannotListSkills() = runTest {
        val fake = workingSession(PhoneSettings(), "commands")
        fake.commands = commandReply("review")
        val gate = fake.hold("sessions.commands")
        message.performClick().performTextInput("/re")
        settle()
        send.assertIsEnabled()
        message.performKeyInput { pressKey(Key.Enter) }
        settle()
        message.assertIsFocused().assertTextContains("/re")
        assertTrue(fake.params("sessions.send").isEmpty())
        tag("suggestions-loading").assertExists()
        gate.complete(Unit)
        settle()
        tag("suggestion-0").assertTextContains("/review")
    }

    @Test
    fun returnFollowsSendWhileWorkingAndShiftReturnStartsANewLine() = runTest {
        val phone = PhoneSettings()
        val fake = workingSession(phone)
        message.performClick().performTextInput("now")
        message.performKeyInput {
            keyDown(Key.ShiftLeft)
            pressKey(Key.Enter)
            keyUp(Key.ShiftLeft)
        }
        message.assertTextContains("now\n")
        message.performKeyInput { pressKey(Key.Enter) }
        settle()
        compose.runOnIdle { phone.waitForEnd(true) }
        message.performClick().performTextInput("later")
        message.performKeyInput { pressKey(Key.Enter) }
        settle()
        assertEquals(
            listOf("steer", "queue"),
            fake.params("sessions.send").map { it["delivery"]!!.jsonPrimitive.content },
        )
    }

    @Test
    fun sendWaitsAndHoldingItCanStillTellTheAgentAtOnce() = runTest {
        val phone = PhoneSettings()
        val fake = workingSession(phone)
        message.performTextReplacement("later")
        send.assertContentDescriptionEquals("Send now")
        compose.runOnIdle { phone.waitForEnd(true) }
        send.assertContentDescriptionEquals("Send when done").performClick()
        settle()
        message.performTextReplacement("now")
        send.performTouchInput { longClick() }
        text("Send now").performClick()
        settle()
        assertEquals(
            listOf("queue", "steer"),
            fake.params("sessions.send").map { it["delivery"]!!.jsonPrimitive.content },
        )
    }

    @Test
    fun steerLongPressAndAccessibleAlternativeStayIndependentOfStopAndTheRequest() = runTest {
        val phone = PhoneSettings().apply { waitForEnd(true) }
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) { content() }
        }
        val fake =
            open(0) {
                capabilities("steer")
                setQueue("s", emptyList())
                play("s", Turn.APPROVAL)
            }
        tag("request").assertExists()
        compose.collapseRequest()
        tag("stop").assertIsEnabled()
        send.assertDoesNotExist()
        message.performTextReplacement("first")
        send.assertContentDescriptionEquals("Send now").assertIsEnabled()
        tag("stop").assertIsEnabled()
        send.performTouchInput { longClick() }
        text("The agent reads it while it works").assertExists()
        text("Send when done").performClick()
        settle()
        await(hasText("first"))
        message.performTextReplacement("second")
        val alternatives = send.fetchSemanticsNode().config[SemanticsActions.CustomActions]
        assertEquals(
            listOf("Send now", "Send when done", "Stop the agent"),
            alternatives.map { it.label },
        )
        val alternative = alternatives[1]
        compose.runOnIdle { assertTrue(alternative.action()) }
        settle()
        message.performTextReplacement("third")
        val held = fake.hold("sessions.send")
        send.performClick()
        settle()
        compose.showRequest()
        tag("choice-0").assertIsEnabled()
        compose.collapseRequest()
        send.assertDoesNotExist()
        message.assertTextContains("").performTextReplacement("newer")
        held.complete(Unit)
        settle()
        message.assertTextContains("newer")
        assertEquals(
            listOf("queue", "queue", "steer"),
            fake.params("sessions.send").map { it["delivery"]!!.jsonPrimitive.content },
        )
        await(hasText("third") and hasText("Waiting for the agent"))
        val entries =
            (sessions.queue.current(sessions.composer!!, sessions.connection!!)
                    as SessionResult.Success)
                .value
        tag("now-${entries.first().id}").assertDoesNotExist()
        fake.takeSteer("s", entries.last().id)
        settle()
        await(hasContentDescription("You: third"))
        compose.onNode(hasText("Waiting for the agent")).assertDoesNotExist()
        val reads = fake.params("agents.list").size
        fake.capabilities()
        send.assertContentDescriptionEquals("Send now").performClick()
        settle()
        message.assertTextContains("newer")
        assertEquals(4, fake.params("sessions.send").size)
        assertEquals(JsonPrimitive("steer"), fake.params("sessions.send").last()["delivery"])
        send.assertContentDescriptionEquals("Send when done")
        assertEquals(reads + 1, fake.params("agents.list").size)
        send.performClick()
        settle()
        assertEquals(JsonPrimitive("queue"), fake.params("sessions.send").last()["delivery"])
        tag("stop").performClick()
        settle()
        await(hasText("Waits until you continue"))
        tag("edit-${entries.first().id}").assertExists()
        message.performTextReplacement("next")
        send.assertContentDescriptionEquals("Send")
    }

    @Test
    fun oldServerHasNoQueueAndAHoldWithoutATurnLeavesDeliveryToTheServer() = runTest {
        val fake =
            open(0) {
                change(
                    conversation(state = "working").sessionData {
                        putJsonObject("hold") {
                            put("until", 123)
                            put("reason", "waiting")
                        }
                    }
                )
            }
        send.assertDoesNotExist()
        assertTrue(fake.params("sessions.queue").isEmpty())
        message.performTextReplacement("start")
        fake.setQueue("s", emptyList())
        settle()
        send.assertContentDescriptionEquals("Send when done")
        val alternatives = send.fetchSemanticsNode().config[SemanticsActions.CustomActions]
        assertEquals(listOf("Stop the agent"), alternatives.map { it.label })
        compose.runOnIdle { assertTrue(alternatives.single().action()) }
        tag("cancel").performClick()
        send.performClick()
        settle()
        await(hasContentDescription("You: start"))
        assertEquals(
            listOf(sendMessage("s", "start", Delivery.QUEUE).params),
            fake.params("sessions.send"),
        )
        assertTrue(fake.params("sessions.stop").isEmpty())
    }

    @Test
    fun aDeliveredRowLeavesTheQueueBeforeTheRefreshReturns() = runTest {
        val second = queued("two", "Later")
        val fake = open(0) { setQueue("s", listOf(queued("one", "First"), second)) }
        await(hasTestTag("edit-one"))
        val refresh = fake.hold("sessions.queue")
        fake.setQueue("s", listOf(second))
        settle()
        fake.publish(
            "s",
            buildJsonObject {
                put("id", "one")
                put("seq", 1)
                put("rev", 1)
                put("time", 1)
                put("kind", "user")
                put("text", "First")
            },
        )
        await(hasContentDescription("You: First"))
        tag("edit-two").assertExists()
        tag("edit-one").assertDoesNotExist()
        refresh.complete(Unit)
        settle()
        tag("edit-two").assertExists()
    }

    @Test
    fun retryShowsTheQueueInAListThatScrollsAndFollowsServerChanges() = runTest {
        val first = queued(text = "check\u202e", files = true)
        val next = queued("two", "abc", "later")
        val last = queued("last", "now", "steer")
        val more = queued("extra", "later")
        val fake =
            open(0) {
                failNext("sessions.queue", "internal", "unavailable")
                setQueue("s", listOf(first, next, last, more))
                play("s", Turn.FAILURE)
            }
        text("unavailable").assert(polite)
        await(hasTestTag("timeline"))
        settle()
        assertEquals(listOf(markRead("s", 1).params), fake.params("sessions.markRead"))
        val calls = fake.calls.size
        tag("retry-queue").performClick()
        settle()
        assertEquals(listOf("sessions.queue"), fake.calls.drop(calls).map { it.method })
        await(
            hasText("Choose an agent that takes these attachments or remove them.") and
                hasTestTag("edit-one")
        )
        await(hasText("abc") and hasText("Waiting"))
        await(hasText("now") and hasText("Waiting for the agent"))
        tag("edit-two").assertDoesNotExist()
        tag("remove-last").assertDoesNotExist()
        tag("now-last").assertDoesNotExist()
        val list = tag("waiting")
        assertTrue(list.getUnclippedBoundsInRoot().height <= 196.dp)
        list.performScrollToKey("extra")
        tag("edit-extra").assertIsDisplayed()
        fake.setQueue("s", listOf(last.changed { put("kind", "follow-up") }, first))
        settle()
        await(hasTestTag("edit-last"))
        assertTrue(
            tag("edit-last").getUnclippedBoundsInRoot().top <
                tag("edit-one").getUnclippedBoundsInRoot().top
        )
        fake.setQueue("s", emptyList())
        settle()
        tag("waiting").assertDoesNotExist()
        assertTrue(fake.params("sessions.unqueue").isEmpty())
    }

    @Test
    fun attachmentOnlyEditExposesNamesSizesAndRemovalAndAnAccessibleRevision() = runTest {
        val entry = queued(text = "", files = true)
        val fake =
            open(1) {
                capabilities("files")
                setQueue("s", listOf(entry))
            }
        tag("now-one").assertIsNotEnabled()
        tag("edit-one").performClick()
        settle()
        send.assertIsNotEnabled()
        text("Choose an agent that takes these attachments or remove them.").assert(polite)
        text("ahidden character U+202E.png").assertExists()
        compose.onNodeWithContentDescription("Remove ahidden character U+202E.png").performClick()
        val held = fake.hold("sessions.send")
        send.assertIsEnabled().performClick()
        settle()
        compose.onNodeWithContentDescription("Remove log").assertDoesNotExist()
        held.complete(Unit)
        settle()
        await(hasContentDescription("You: File · log · 12 bytes"))
        assertEquals(
            listOf(sendMessage("s", "", attachments = listOf("A")).params),
            fake.params("sessions.send"),
        )
        fake.publish("s", row(1, 3).changed { put("attachments", entry.getValue("attachments")) })
        settle()
        await(
            hasContentDescription(
                "You: message 3\nImage · ahidden character U+202E.png · 1234 bytes\nFile · log · 12 bytes"
            )
        )
        text("message 1").assertDoesNotExist()
    }

    @Test
    fun aLongMessageIsOneLineAndTheRefreshedRowCanStillBeRemoved() = runTest {
        val attached = queued(files = true).getValue("attachments").jsonArray.first()
        val entry =
            queued(text = "1\n2\n3\n4").changed {
                put("attachments", JsonArray(listOf(attached)))
            }
        val fake = open(0) { setQueue("s", listOf(entry)) }
        await(hasText("1 2 3 4") and hasTestTag("edit-one"))
        fake.setQueue("s", listOf(entry))
        settle()
        fake.failNext("sessions.unqueue", "already_sent", "refused")
        tag("remove-one").performClick()
        settle()
        text("That message was already sent to the agent.").assert(polite)
        tag("remove-one").performClick()
        settle()
        assertEquals(2, fake.params("sessions.unqueue").size)
        tag("waiting").assertDoesNotExist()
    }

    @Test
    fun rotationWhileRemovingAndSendingKeepsOneReservedDraft() = runTest {
        val app = compose.activity.application as ScriptedApp
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.setQueue("s", listOf(queued()))
        val scope = backgroundScope
        val worker = StandardTestDispatcher(testScheduler)
        app.sessions = { _, project -> MachineSessions(fake, "office", scope, project, worker) }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        await(hasTestTag("search"))
        await(hasTestTag("session-s"))
        tag("session-s").performClick()
        settle()
        await(hasTestTag("now-one"))
        val removing = fake.hold("sessions.unqueue")
        val sending = fake.hold("sessions.send")
        tag("now-one").performClick()
        settle()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("message"))
        message.assertIsNotEnabled()
        removing.complete(Unit)
        settle()
        compose.activityRule.scenario.recreate()
        await(hasTestTag("message"))
        message.assertIsNotEnabled()
        tag("stop").assertIsEnabled()
        sending.complete(Unit)
        settle()
        message.assertIsEnabled().assertTextContains("")
        assertEquals(listOf(unqueueMessage("s", "one").params), fake.params("sessions.unqueue"))
        assertEquals(
            listOf(sendMessage("s", "next", Delivery.START).params),
            fake.params("sessions.send"),
        )
    }

    @Test
    fun changingAQueuedMessageOpensTheKeyboardAndSavesItInItsPlace() = runTest {
        val fake =
            open(0) {
                drop()
                features = listOf(QUEUE_EDITS)
                connect()
                setQueue("s", listOf(queued(), queued("two", "second")))
                play("s", Turn.QUESTION)
            }
        compose.collapseRequest()
        tag("edit-one").performClick()
        settle()
        message.assertIsEnabled().assertIsFocused().assertTextContains("next")
        await(hasText("You are changing it below"))
        tag("remove-one").assertDoesNotExist()
        tag("edit-two").assertIsNotEnabled()
        message.performKeyInput { pressKey(Key.Enter) }
        settle()
        message.assertTextContains("next\n")
        assertTrue(fake.params("sessions.editQueued").isEmpty())
        message.performTextReplacement("changed")
        send.assertContentDescriptionEquals("Save").performClick()
        settle()
        await(hasText("changed") and hasTestTag("edit-one"))
        assertTrue(fake.params("sessions.send").isEmpty())
        assertTrue(fake.params("sessions.unqueue").isEmpty())
        tag("edit-two").performClick()
        settle()
        tag("stop-editing").performClick()
        settle()
        message.assertTextContains("")
        tag("edit-one").assertIsEnabled()
    }

    @Test
    fun aServerWithoutChangesInPlaceStillGivesTheKeyboardWithTheMessage() = runTest {
        open(0) { setQueue("s", listOf(queued())) }
        tag("edit-one").performClick()
        settle()
        message.assertIsEnabled().assertIsFocused().assertTextContains("next")
        tag("waiting").assertDoesNotExist()
    }

    @Test
    fun aSubagentsReportIsOneLineThatCanOnlyBeRemoved() = runTest {
        fun word(id: String, rest: String) =
            queued(id, "Subagent \"Collect the opening hours\" (ac8d0959) $rest").changed {
                putJsonObject("from") { put("session", "ac8d0959") }
            }
        val fake =
            open(0) {
                setQueue(
                    "s",
                    listOf(
                        word("r", "ended its turn: done. The following report comes from"),
                        word("q", "is waiting for an answer to question 7. Use subagent_read"),
                    ),
                )
            }
        await(hasText("Report of Collect the opening hours is waiting"))
        await(hasText("Question of Collect the opening hours is waiting"))
        for (action in listOf("edit", "now")) tag("$action-r").assertDoesNotExist()
        tag("remove-r").performClick()
        settle()
        assertEquals(listOf(unqueueMessage("s", "r").params), fake.params("sessions.unqueue"))
        tag("remove-r").assertDoesNotExist()
    }
}
