package io.github.wilsonwan.whaleshark

import android.os.Looper
import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.ScrollAxisRange
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(
    application = ScriptedApp::class,
    qualifiers = "w400dp-h900dp",
    shadows = [ConversationClock::class],
)
abstract class ConversationFixture {
    @get:Rule val compose = ConversationClock.rule()
    internal lateinit var sessions: MachineSessions
    internal var visualNotes: VisualNotes? = null
    internal lateinit var focusManager: FocusManager
    internal val visible = mutableStateOf(true)
    internal val openedSessions = mutableListOf<String>()
    internal val shownSession = mutableStateOf("s")
    internal val owner = mutableStateOf(Any())
    internal var around: @Composable (@Composable () -> Unit) -> Unit = { it() }

    @Before
    fun loadedStorage() {
        val app = compose.activity.application as ScriptedApp
        compose.waitUntil(10000) {
            shadowOf(Looper.getMainLooper()).idle()
            app.watch.settingsLoaded && app.shell.machines.value != null
        }
    }

    internal fun row(i: Int, rev: Int = i) = buildJsonObject {
        put("kind", "user")
        put("id", "u$i")
        put("seq", i)
        put("rev", rev)
        put("time", 1)
        put("text", "message $rev")
    }

    internal suspend fun TestScope.open(
        count: Int,
        rowAt: (Int) -> JsonObject = { row(it) },
        setup: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val machine = FakeMachine(backgroundScope, timelines = mapOf("s" to (1..count).map(rowAt)))
        machine.connect()
        machine.setup()
        sessions =
            MachineSessions(
                machine,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        sessions.visualNotes = visualNotes
        sessions.selected.value = "s"
        testScheduler.runCurrent()
        showConversation(machine)
        return machine
    }

    internal fun showConversation(machine: FakeMachine) {
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    focusManager = LocalFocusManager.current
                    val snapshot by machine.directory.snapshot.collectAsState()
                    val state by machine.state.collectAsState()
                    val holder = rememberSaveableStateHolder()
                    around {
                        WindowLayers {
                            if (visible.value)
                                holder.SaveableStateProvider("session") {
                                    key(owner.value) {
                                        ConversationDetails(
                                            snapshot,
                                            shownSession.value,
                                            "test",
                                            state is MachineState.Connected,
                                            {},
                                            sessions,
                                            openSession = { openedSessions += it },
                                        )
                                    }
                                }
                        }
                    }
                }
            }
        }
    }

    internal val timeline
        get() = compose.onNodeWithTag("timeline")

    internal fun text(value: String) = compose.onNodeWithText(value)

    internal fun jump(fresh: Int = 0) =
        compose.onNodeWithContentDescription(
            if (fresh == 0) "Jump to latest" else "Jump to latest, $fresh new"
        )

    internal fun await(matcher: SemanticsMatcher) = compose.awaitNodes(matcher)

    /** Holds the first word of [text] until its bar is there. */
    internal fun holdFirstWord(text: String, useUnmergedTree: Boolean = false) {
        await(hasText(text))
        compose.onNodeWithText(text, useUnmergedTree = useUnmergedTree).performTouchInput {
            longClick(centerLeft.copy(x = 4f))
        }
        // Compose asks the text classifier on a real thread before it shows the bar.
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("selection-bar").fetchSemanticsNodes().isNotEmpty()
        }
    }

    internal fun TestScope.settle() {
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
    }
}

class ConversationHistoryTest : ConversationFixture() {
    private fun layOutBeforeTheNextFrame() {
        val root = compose.onRoot().fetchSemanticsNode().root as ViewRootForTest
        compose.runOnUiThread {
            Snapshot.sendApplyNotifications()
            root.measureAndLayoutForTest()
        }
    }

    @Test
    fun textFormattedBetweenTwoFramesLeavesTheConversationAtItsEnd() = runTest {
        val steps = List(20) { "- **Step $it**" }.joinToString("\n")
        compose.mainClock.autoAdvance = false
        open(30, { if (it == 30) reply(it, steps) else row(it) })
        repeat(60) {
            compose.mainClock.scheduler.runCurrent()
            testScheduler.runCurrent()
            layOutBeforeTheNextFrame()
            compose.mainClock.advanceTimeByFrame()
        }
        compose.mainClock.autoAdvance = true
        settle()
        compose.onNodeWithTag("item-a30").assertExists()
        compose.onNodeWithTag("jump-latest").assertDoesNotExist()
    }

    @Test
    fun noticesAndTheTopBarUseTheCurrentAgentName() = runTest {
        val machine =
            open(
                1,
                {
                    example(61).changed {
                        put("seq", 1)
                        put("rev", 1)
                    }
                },
            )
        text("Demo").assertIsDisplayed()
        await(hasContentDescription("Message from Fake agent"))
        machine.change(FakeMachine.session("s", agent = "other"))
        settle()
        await(hasContentDescription("Message from other"))
        compose.openDetails()
        text("other").assertIsDisplayed()
    }

    @Test
    fun anOutgoingSessionShowsNeitherItsControlsNorAnOpeningHint() = runTest {
        val machine =
            open(0) {
                change(FakeMachine.session("incoming"))
                play("s", Turn.QUESTION)
            }
        settle()
        await(hasTestTag("written-0"))
        sessions.selected.value = "incoming"
        settle()
        compose.onNodeWithTag("written-0").assertDoesNotExist()
        compose.onNodeWithTag("request").assertDoesNotExist()
        compose.onNodeWithTag("request-loading").assertDoesNotExist()
        machine.change(FakeMachine.session("s"))
        settle()
        compose.onNodeWithTag("timeline-loading").assertDoesNotExist()
    }

    @Test
    fun loadingEmptyOfflineResumeAndMissingSession() = runTest {
        lateinit var gate: kotlinx.coroutines.CompletableDeferred<Unit>
        val machine = open(0) { gate = hold("timeline.subscribe") }
        await(hasTestTag("timeline-loading"))
        text("Loading conversation…").assertIsDisplayed().assertHasNoClickAction()
        text("No messages yet.").assertDoesNotExist()
        gate.complete(Unit)
        settle()
        await(hasText("No messages yet."))
        text("Loading conversation…").assertDoesNotExist()
        machine.publish("s", row(1))
        settle()
        await(hasText("message 1"))
        machine.drop()
        settle()
        text("Waiting for connection").assertIsDisplayed()
        text("Not up to date").assertDoesNotExist()
        text("message 1").assertIsDisplayed()
        machine.disconnect(MachineState.Connecting(person = false))
        settle()
        text("Waiting for connection").assertIsDisplayed()
        text("message 1").assertIsDisplayed()
        machine.publish("s", row(2))
        machine.connect()
        settle()
        await(hasText("message 2"))
        text("Waiting for connection").assertDoesNotExist()
        machine.restart()
        settle()
        assertEquals("epoch-2", sessions.timeline.value!!.snapshot.value.cursor?.epoch)
        machine.removeSession("s")
        settle()
        text("This session is no longer on test.").assertIsDisplayed()
        timeline.assertDoesNotExist()
        assertNotNull(sessions.timeline.value)
    }

    @Test
    fun retriesAStoppedSubscriptionWithTheSameOwner() = runTest {
        val machine =
            open(1) { failNext("timeline.subscribe", "too_many_subscriptions", "try later") }
        await(hasText("Try again"))
        text("try later").assertIsDisplayed()
        val stopped = sessions.timeline.value
        text("Try again").performClick()
        settle()
        await(hasText("message 1"))
        assertNotSame(stopped, sessions.timeline.value)
        assertEquals(2, machine.calls.count { it.method == "timeline.subscribe" })
    }

    @Test fun followingThresholdCountsAppendsButNotRevisions() = checkJumpBadge(large = false)

    @Test
    @Config(qualifiers = "w320dp-h700dp-420dpi")
    fun largeTextKeepsTheExactCountAccessibleWithoutCoveringTheArrow() =
        checkJumpBadge(large = true)

    private fun checkJumpBadge(large: Boolean) = runTest {
        if (large) {
            RuntimeEnvironment.setFontScale(2f)
            compose.activityRule.scenario.recreate()
        }
        val machine = open(40)
        await(hasText("message 40"))
        fun up(dp: Int) {
            val pixels = with(compose.density) { dp.dp.toPx() }
            timeline.performSemanticsAction(SemanticsActions.ScrollBy) {
                assertTrue(it(0f, -pixels))
            }
            compose.waitForIdle()
        }
        up(48)
        compose.onNodeWithTag("jump-latest").assertDoesNotExist()
        machine.publish("s", row(41))
        settle()
        await(hasText("message 41"))
        up(49)
        val control =
            jump()
                .assertIsDisplayed()
                .assertWidthIsEqualTo(48.dp)
                .assertHeightIsEqualTo(48.dp)
                .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
                .getUnclippedBoundsInRoot()
        val list = timeline.getUnclippedBoundsInRoot()
        assertTrue(control.top >= list.top && control.right <= list.right)
        assertTrue(
            control.bottom <= compose.onNodeWithTag("message").getUnclippedBoundsInRoot().top
        )
        fun checkBadge(label: String) {
            val badge = compose.onNodeWithTag("jump-badge", useUnmergedTree = true)
            val bounds = badge.getUnclippedBoundsInRoot()
            assertTrue(bounds.bottom <= control.top + (touchTarget - iconSize) / 2)
            assertTrue(bounds.top >= 0.dp && bounds.right <= control.right)
            val count = compose.onNodeWithText(label, useUnmergedTree = true)
            if (large) {
                count.assertDoesNotExist()
                badge.assertWidthIsEqualTo(9.dp).assertHeightIsEqualTo(9.dp)
            } else count.assertIsDisplayed()
        }
        val before = text("message 39").getUnclippedBoundsInRoot().top
        machine.publish("s", row(41, 42), row(43))
        settle()
        await(hasContentDescription("Jump to latest, 1 new"))
        assertEquals(control, jump(1).getUnclippedBoundsInRoot())
        checkBadge("1")
        assertEquals(before, text("message 39").getUnclippedBoundsInRoot().top)
        machine.publish("s", *(44..143).map { row(it) }.toTypedArray())
        settle()
        await(hasContentDescription("Jump to latest, 101 new"))
        assertEquals(control, jump(101).getUnclippedBoundsInRoot())
        checkBadge("99+")
        assertEquals(control, jump(101).assertHasClickAction().getBoundsInRoot())
        jump(101).performTouchInput { click(center.copy(y = height - 3f)) }
        text("message 143").assertIsDisplayed()
        compose.onNodeWithTag("jump-latest").assertDoesNotExist()
    }

    @Test
    fun pagingHoldsTheFirstVisibleItemAndRetriesOnlyThePage() = runTest {
        val machine = open(70)
        await(hasText("message 70"))
        val gate = machine.hold("timeline.fetch")
        machine.failNext("timeline.fetch", "busy", "page failed")
        timeline.performScrollToKey("u21")
        settle()
        await(hasTestTag("timeline-loading"))
        gate.complete(Unit)
        settle()
        await(hasText("page failed"))
        text("Try again").performClick()
        settle()
        compose.awaitNodes(hasText("Try again"), count = 0)
        text("message 21").assertIsDisplayed()
        jump().assertExists()
        assertEquals(1, machine.calls.count { it.method == "timeline.subscribe" })
        assertEquals(2, machine.calls.count { it.method == "timeline.fetch" })
        timeline.performScrollToKey("u1")
        text("message 1").assertIsDisplayed()
        timeline.performScrollToIndex(0)
        compose.onNodeWithTag("day").assertIsDisplayed()
    }

    @Test
    fun detachedPageAlwaysOffersTheLatestEvenAfterReconnecting() = runTest {
        val machine = open(1050)
        await(hasText("message 1050"))
        val store = sessions.timeline.value!!
        repeat(20) {
            store.loadOlder()
            testScheduler.runCurrent()
        }
        assertTrue(store.snapshot.value.detached)
        await(hasContentDescription("Jump to latest"))
        machine.drop()
        settle()
        jump().assertIsDisplayed().assertIsNotEnabled()
        machine.connect()
        settle()
        jump().assertIsEnabled()
        assertEquals(2, machine.calls.count { it.method == "timeline.subscribe" })
        assertEquals(2, machine.calls.count { it.method == "timeline.unsubscribe" })
        timeline.performScrollToKey("u1000")
        jump().performClick()
        settle()
        await(hasText("message 1050"))
        assertFalse(store.snapshot.value.detached)
        assertEquals(3, machine.calls.count { it.method == "timeline.subscribe" })
    }

    @Test
    fun growingQuickRepliesFollowTheBottomUntilTheReaderScrollsUp() = runTest {
        val machine =
            open(30) {
                drop()
                features += "quick-replies"
                connect()
            }
        await(hasText("message 30"))
        machine.quickReply("s", "u30", "First", false)
        settle()
        await(hasText("Quick reply · First"))
        val long = (1..15).joinToString("\n") { "Line $it" }
        machine.quickReply("s", "u30", long, false)
        settle()
        jump().assertDoesNotExist()
        machine.publish("s", row(31))
        settle()
        await(hasText("message 31"))
        text("message 31").assertIsDisplayed()
        timeline.performScrollToKey("u20")
        val before = text("message 20").getUnclippedBoundsInRoot().top
        machine.quickReply("s", "u30", "$long\nLast", true)
        settle()
        jump().assertIsDisplayed()
        assertEquals(before, text("message 20").getUnclippedBoundsInRoot().top)
    }

    @Test
    fun streamingRevisionFollowsTheBottomUntilTheReaderScrollsUp() = runTest {
        val machine = open(30)
        await(hasText("message 30"))
        fun reply(revision: Int, body: String, live: Boolean) = buildJsonObject {
            put("id", "reply")
            put("kind", "agent")
            put("seq", 31)
            put("rev", revision)
            put("author", "Agent")
            put("time", 1)
            put("model", JsonNull)
            put("streaming", live)
            put("text", body)
        }
        machine.publish("s", reply(31, "first", true))
        settle()
        await(hasText("first"))
        val long = (1..35).joinToString("\n\n") { "paragraph $it" }
        machine.publish("s", reply(32, long, true))
        settle()
        await(hasText("paragraph 35"))
        text("paragraph 35").assertIsDisplayed()
        timeline.performScrollToKey("reply")
        val before = text("paragraph 1").getUnclippedBoundsInRoot().top
        machine.publish("s", reply(33, "$long\n\nmore", false))
        settle()
        await(hasText("more"))
        jump().assertIsDisplayed()
        assertEquals(before, text("paragraph 1").getUnclippedBoundsInRoot().top)
        jump().performClick()
        text("more").assertIsDisplayed()
    }

    private fun reply(index: Int, text: String, model: Int? = null) = buildJsonObject {
        put("id", "a$index")
        put("kind", "agent")
        put("seq", index)
        put("rev", index)
        put("author", "Agent")
        put("time", 1)
        put("model", model?.toString())
        put("streaming", false)
        put("text", text)
    }

    @Test
    fun keepsTheVisibleReplyWhenAnOlderPageExtendsIt() = runTest {
        val machine =
            open(
                70,
                rowAt = {
                    when (it) {
                        20 -> reply(it, "first ")
                        21 -> reply(it, "second")
                        else -> row(it)
                    }
                },
            )
        await(hasText("message 70"))
        val gate = machine.hold("timeline.fetch")
        timeline.performScrollToKey("a21")
        settle()
        await(hasText("second"))
        await(hasTestTag("timeline-loading"))
        gate.complete(Unit)
        settle()
        compose.awaitNodes(hasTestTag("timeline-loading"), count = 0)
        text("message 22").assertIsDisplayed()
        await(hasText("first second"))
        text("first second").assertIsDisplayed()
        jump().assertIsDisplayed()
    }

    @Test fun followsAnOpenCommandsOutputOnlyAtTheBottom() = checkStreamingOutput("first")

    @Test
    fun followsTheFirstOutputThatArrivesAfterOpeningAnEmptyCommand() = checkStreamingOutput("")

    private fun checkStreamingOutput(initial: String) = runTest {
        val machine = open(0)
        fun command(rev: Int, output: String) = buildJsonObject {
            put("id", "cmd")
            put("seq", 1)
            put("rev", rev)
            put("time", 1)
            put("kind", "tool")
            put("status", "running")
            put("duration", JsonNull)
            putJsonObject("tool") {
                put("kind", "command")
                put("command", "test")
                put("output", output)
                put("outputTruncated", false)
                put("exitCode", JsonNull)
            }
        }
        await(hasText("No messages yet."))
        machine.publish("s", command(1, initial))
        settle()
        await(hasTestTag("steps"))
        compose.onNodeWithTag("steps").performClick()
        compose.onNodeWithTag("disclosure").performClick()
        await(hasText(initial.ifEmpty { "test" }))
        val output = (1..100).joinToString("\n")
        machine.publish("s", command(2, output))
        settle()
        await(hasText(output))
        val steps = compose.onNodeWithTag("steps-list")
        fun ScrollAxisRange.left() = maxValue() - value()
        fun position() =
            steps.fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange]
        assertEquals(0f, position().left())
        steps.performScrollToIndex(0)
        assertTrue(position().left() > 0f)
        machine.publish("s", command(3, "$output\n101"))
        settle()
        await(hasText("$output\n101"))
        assertTrue(position().left() > 0f)
        compose.onNodeWithTag("disclosure").assertIsDisplayed()
    }

    @Test
    fun restartReadsNewMarkdownAtTheSameIdAndRevision() = runTest {
        val machine = open(1, rowAt = { reply(it, "**before**") })
        await(hasText("before"))
        machine.drop()
        settle()
        machine.publish("s", reply(1, "**after**"))
        machine.restart()
        settle()
        assertEquals("epoch-2", sessions.timeline.value!!.snapshot.value.cursor?.epoch)
        await(hasText("after"))
        text("before").assertDoesNotExist()
    }

    @Test
    fun restartKeepsTheVisibleOlderMessageWhileHistoryLoads() = runTest {
        val machine = open(70)
        await(hasText("message 70"))
        timeline.performScrollToKey("u21")
        settle()
        timeline.performScrollToKey("u5")
        jump().assertIsDisplayed()
        val recovery = machine.hold("timeline.fetch")
        machine.restart()
        settle()
        text("message 5").assertIsDisplayed()
        jump().performClick()
        settle()
        machine.publish("s", row(71))
        settle()
        await(hasText("message 71"))
        recovery.complete(Unit)
        settle()
        assertEquals(machine.epoch, sessions.timeline.value!!.snapshot.value.cursor?.epoch)
        text("message 71").assertIsDisplayed()
        assertEquals(1L, sessions.timeline.value!!.snapshot.value.pageBoundary)
    }

    @Test
    fun countsOnlyNewAppendsAfterRestart() = runTest {
        val machine = open(35)
        await(hasText("message 35"))
        machine.publish("s", row(36), row(37), row(38))
        settle()
        await(hasText("message 38"))
        timeline.performScrollToKey("u5")
        jump().assertIsDisplayed()
        machine.restart()
        settle()
        assertEquals("epoch-2", sessions.timeline.value!!.snapshot.value.cursor?.epoch)
        machine.publish("s", row(39), row(40), row(41), row(42))
        settle()
        await(hasContentDescription("Jump to latest, 4 new"))
        text("message 5").assertIsDisplayed()
    }

    @Test
    fun restoresTheReadingPositionWithTheRetainedStore() = runTest {
        val machine = open(45)
        await(hasText("message 45"))
        timeline.performScrollToKey("u5")
        val top = text("message 5").getUnclippedBoundsInRoot().top
        compose.runOnIdle { visible.value = false }
        timeline.assertDoesNotExist()
        compose.runOnIdle { visible.value = true }
        await(hasText("message 5") or hasText("message 45"))
        assertEquals(top, text("message 5").getUnclippedBoundsInRoot().top)
        assertEquals(1, machine.calls.count { it.method == "timeline.subscribe" })
    }

    private fun command(index: Int, status: String = "done", output: String = "") =
        buildJsonObject {
            put("id", "c$index")
            put("seq", index)
            put("rev", index)
            put("time", 1)
            put("kind", "tool")
            put("status", status)
            put("duration", JsonNull)
            putJsonObject("tool") {
                put("kind", "command")
                put("command", "step $index")
                put("output", output)
                put("outputTruncated", false)
                put("exitCode", JsonNull)
            }
        }

    @Test
    fun aBackgroundApprovalKeepsTheCommandTimerVisible() = runTest {
        val step =
            command(1, "running", "first output").changed {
                put("time", System.currentTimeMillis() - 30_000)
            }
        val machine = open(1, { step }) { change(conversation(state = "working")) }
        await(hasText("Running step 1"))
        val timer = compose.onNodeWithTag("worked", useUnmergedTree = true)
        timer.assertIsDisplayed()
        val approval = example(32).changed { put("background", true) }
        machine.publish("s", approval)
        machine.change(
            conversation(state = "needs-you").sessionData {
                putJsonObject("request") {
                    put("id", approval.getValue("request"))
                    put("kind", "approval")
                    put("seq", 32)
                    put("at", approval.getValue("time"))
                }
            }
        )
        settle()
        await(hasTestTag("request"))
        timer.assertIsDisplayed()
        machine.publish("s", command(33, "running"))
        settle()
        await(hasText("Running step 33"))
        machine.publish("s", command(33, "done", "second output").changed { put("rev", 34) })
        settle()
        await(hasTestTag("working") and hasText("Running step 1"))
        compose.onAllNodesWithText("Running step 1").assertCountEquals(1)
        timer.assertIsDisplayed()
        compose.onNodeWithTag("working").performClick()
        await(hasTestTag("steps-list"))
        compose.onNodeWithTag("disclosure").performClick()
        await(hasText("first output", substring = true))
    }

    @Test
    fun liveCommandDetailsStayAvailableInHistory() = runTest {
        val machine =
            open(300, { if (it == 300) command(it, "running") else row(it) }) {
                change(conversation(state = "working"))
            }
        await(hasText("step 300", substring = true))
        assertTrue(sessions.timeline.value!!.loadTo(40))
        await(hasText("message 40"))
        machine.publish("s", command(300, "running", "new output").changed { put("rev", 301) })
        repeat(3) { settle() }
        val gate = machine.hold("timeline.fetch")
        timeline.performScrollToKey("working")
        assertTrue(sessions.timeline.value!!.snapshot.value.detached)
        compose.onNode(hasText("step 300", substring = true)).performClick()
        compose.onNodeWithTag("disclosure").performClick()
        await(hasText("new output", substring = true))
        gate.complete(Unit)
    }

    @Test
    fun openingStepsAndTheirOutputLeavesTheConversationInPlace() = runTest {
        val output = (1..20).joinToString("\n") { "Long output line $it " + "x".repeat(75) }
        open(38, rowAt = { if (it == 34) command(it, output = output) else row(it) })
        await(hasText("message 38"))
        val line = compose.onNodeWithTag("steps")
        val before = line.assertIsDisplayed().getUnclippedBoundsInRoot()
        line.assertContentDescriptionEquals("Ran a command").performClick()
        val button = compose.onNodeWithTag("disclosure")
        button.assert(hasStateDescription("Collapsed")).performClick()
        await(hasText(output))
        button.assert(hasStateDescription("Expanded")).performClick()
        text(output).assertDoesNotExist()
        compose.dismissSheet("1 command")
        assertEquals(before, line.getUnclippedBoundsInRoot())
        compose.onNodeWithTag("jump-latest").assertDoesNotExist()
    }

    @Test
    fun yourMessageLeadsBackToTheMessageNextAboveTheView() = runTest {
        open(60, { if (it == 5 || it == 30) row(it) else reply(it, "answer $it\n\nmore") })
        settle()
        val back = compose.onNodeWithTag("own-message")
        back.assertTextEquals("Your message").assertHeightIsAtLeast(48.dp).performClick()
        settle()
        text("message 30").assertIsDisplayed()
        jump().assertIsDisplayed()
        back.assertDoesNotExist()
        timeline.performScrollToKey("a11")
        settle()
        back.performClick()
        settle()
        text("message 5").assertIsDisplayed()
        back.assertDoesNotExist()
        jump().performClick()
        settle()
        back.assertIsDisplayed()
    }

    @Test
    fun yourMessageLoadsPastAnAutomaticContinuation() = runTest {
        val machine =
            open(
                150,
                {
                    when (it) {
                        1 -> row(it)
                        75 -> row(it).changed { put("automatic", "limit-reset") }
                        else -> reply(it, "answer $it\n\nmore", it)
                    }
                },
            )
        settle()
        val loaded = machine.params("timeline.fetch").size
        compose.onNodeWithTag("own-message").performClick()
        repeat(4) { settle() }
        assertTrue(machine.params("timeline.fetch").size > loaded)
        text("message 1").assertIsDisplayed()
        compose.onNodeWithTag("own-message").assertDoesNotExist()
    }

    @Test
    fun yourMessageShowsYesterdaysQuestionToTheCoordinator() = runTest {
        val today = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        open(
            51,
            {
                when (it) {
                    1 -> row(it).changed { put("time", today - 1) }
                    2 ->
                        row(it).changed {
                            put("time", today)
                            put("automatic", "limit-reset")
                        }
                    else -> reply(it, "answer $it\n\nmore", it).changed { put("time", today) }
                }
            },
        ) {
            change(
                conversation().sessionData {
                    putJsonObject("mission") {
                        put("id", "m".repeat(22))
                        put("part", JsonNull)
                    }
                }
            )
        }
        settle()
        compose.onNodeWithTag("own-message").performClick()
        repeat(4) { settle() }
        text("message 1").assertIsDisplayed()
    }

    @Test
    fun yourMessageIsNotThereForMessagesNoPersonWrote() = runTest {
        open(
            40,
            {
                if (it == 1) row(it).changed { put("automatic", "schedule") }
                else reply(it, "answer $it\n\nmore")
            },
        )
        settle()
        jump().assertDoesNotExist()
        compose.onNodeWithTag("own-message").assertDoesNotExist()
    }

    @Test
    fun aRunOfStepsIsOneLineThatOpensTheStepsInOrder() = runTest {
        val machine = open(6, rowAt = { if (it == 1 || it == 6) row(it) else command(it) })
        val steps = compose.onNodeWithTag("steps")
        await(hasTestTag("steps"))
        steps.assertContentDescriptionEquals("Ran 4 commands").assertHeightIsAtLeast(48.dp)
        text("step 2").assertDoesNotExist()
        steps.performClick()
        val places =
            (2..5).map { text("step $it").assertIsDisplayed().getUnclippedBoundsInRoot().top }
        assertEquals(places.sorted(), places)
        machine.publish("s", command(5, output = "late").changed { put("rev", 7) })
        settle()
        text("step 5").assertIsDisplayed()
        compose.dismissSheet("4 commands")
        text("step 2").assertDoesNotExist()
    }

    @Test
    fun openStepsStayOpenWhenAnOlderPageExtendsThem() = runTest {
        val machine = open(70, rowAt = { if (it in 15..26) command(it) else row(it) })
        await(hasText("message 70"))
        val gate = machine.hold("timeline.fetch")
        timeline.performScrollToKey("steps-c21")
        settle()
        compose.onNodeWithTag("steps").performClick()
        text("step 24").assertIsDisplayed()
        text("step 15").assertDoesNotExist()
        gate.complete(Unit)
        settle()
        await(hasText("step 15"))
        text("step 24").assertExists()
    }
}
