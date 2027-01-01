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
import androidx.compose.ui.text.TextRange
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
    private fun TestScope.findWords(words: String) {
        compose.onNodeWithContentDescription("Menu").performClick()
        compose
            .onNodeWithTag("menu-find")
            .performScrollTo()
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        settle()
        compose.onNodeWithTag("find-query").performTextReplacement(words)
        await(hasText("Searching…"))
    }

    private fun TestScope.awaitFind(matcher: SemanticsMatcher) =
        compose.awaitNodes(matcher, runPending = testScheduler::runCurrent)

    @Test
    fun findCrossesEmptyPagesAndVisitsTheWordsInReadingOrder() = runTest {
        val machine =
            open(
                106,
                { i ->
                    when (i) {
                        1 -> row(i).changed { put("text", "Reef and REEF") }
                        105 -> command(i, output = "hidden reef")
                        106 -> reply(i, "Start ".repeat(400) + "**reef**" + " tail".repeat(400))
                        else -> row(i)
                    }
                },
            ) {
                drop()
                features += "timeline-find"
                connect()
                change(
                    conversation().sessionData {
                        putJsonArray("plan") {
                            addJsonObject {
                                put("text", "Check reef")
                                put("state", "doing")
                            }
                        }
                    }
                )
                showPage("s", "chart", "Chart", "<p>reef</p>")
            }
        await(hasTestTag("timeline"))
        val field = compose.onNodeWithTag("message")
        field.performTextReplacement("unsent reef")
        findWords("reef")
        awaitFind(hasText("1/6"))
        awaitFind(hasText("Reef and REEF"))
        assertEquals(
            listOf(null, 58L, 8L),
            machine.params("timeline.find").take(3).map { it["before"]?.jsonPrimitive?.long },
        )
        fun move(number: Int, arrow: String = "Next match") {
            compose.onNodeWithContentDescription(arrow).performClick()
            repeat(3) { settle() }
            await(hasText("$number/6"))
        }
        move(2)
        assertEquals(1, sessions.conversationFind?.current?.offset)
        move(3)
        await(hasText("hidden reef", substring = true))
        move(4)
        await(hasText("Start Start", substring = true))
        move(5)
        await(hasTestTag("visual-chart"))
        move(6)
        await(hasText("Check reef"))
        move(1)
        await(hasText("Reef and REEF"))
        move(6, "Previous match")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()
        compose.onNodeWithTag("find-query").assertDoesNotExist()
        field.assertTextContains("unsent reef")
        assertTrue(machine.params("sessions.send").isEmpty())
    }

    @Test
    fun findKeepsReadingWhileAnotherReplyChanges() = runTest {
        val machine =
            open(40) {
                drop()
                features += "timeline-find"
                connect()
            }
        await(hasText("message 40"))
        findWords("message 17")
        repeat(6) {
            machine.publish("s", row(40, 41 + it))
            settle()
            compose.mainClock.advanceTimeBy(64)
            testScheduler.runCurrent()
        }
        assertTrue(machine.params("timeline.find").isNotEmpty())
        awaitFind(hasText("message 17") and hasAnyAncestor(hasTestTag("timeline")))
        timeline.performScrollToKey("u32")
        text("message 32").assertIsDisplayed()
        machine.publish("s", row(47).changed { put("text", "also message 17") })
        settle()
        awaitFind(hasText("1/2"))
        repeat(3) { settle() }
        text("message 32").assertIsDisplayed()
    }

    @Test
    fun findWaitsForTheScannedRevisionAndKeepsCounting() = runTest {
        fun live(revision: Int, words: String) =
            reply(1, words).changed {
                put("rev", revision)
                put("streaming", true)
            }
        var count = 1
        val machine =
            open(40, { if (it == 1) live(1, "writing") else row(it) }) {
                drop()
                features += "timeline-find"
                connect()
                answers("timeline.find") {
                    buildJsonObject {
                        putJsonArray("matches") {
                            addJsonObject {
                                put("item", "a1")
                                put("seq", 1)
                                put("rev", 40 + count)
                                put("count", count)
                            }
                        }
                    }
                }
            }
        await(hasText("message 40"))
        findWords("reef")
        awaitFind(hasText("1/1"))
        repeat(3) { settle() }
        compose.mainClock.advanceTimeBy(160)
        text("Search incomplete.").assertDoesNotExist()
        machine.publish("s", live(41, "first reef"))
        awaitFind(hasText("first reef"))
        text("first reef").assertIsDisplayed()
        count = 2
        machine.publish("s", live(42, "first reef and second reef"))
        awaitFind(hasText("1/2"))
        compose.onNodeWithContentDescription("Next match").performClick()
        awaitFind(hasText("2/2"))
        text("Search incomplete.").assertDoesNotExist()
    }

    @Test
    fun findReturnsToTheOnlyMatchAfterScrollingAway() = runTest {
        open(40, { if (it == 1) reply(1, "only reef") else row(it) }) {
            drop()
            features += "timeline-find"
            connect()
        }
        await(hasText("message 40"))
        findWords("reef")
        awaitFind(hasText("1/1"))
        awaitFind(hasText("only reef"))
        for (action in listOf("Next match", "Previous match", "Search")) {
            timeline.performScrollToKey("u32")
            text("message 32").assertIsDisplayed()
            text("only reef").assertIsNotDisplayed()
            if (action == "Search") compose.onNodeWithTag("find-query").performImeAction()
            else compose.onNodeWithContentDescription(action).performClick()
            awaitFind(hasText("only reef"))
            text("only reef").assertIsDisplayed()
            text("1/1").assertIsDisplayed()
        }
    }

    @Test
    fun findEntersAStreamingReplyAndLetsTheReaderScrollAwayDuringTheRescan() = runTest {
        fun live(revision: Int, words: String) =
            reply(40, words).changed {
                put("rev", revision)
                put("streaming", true)
            }
        val machine =
            open(
                40,
                { i ->
                    when (i) {
                        1 -> row(i).changed { put("text", "first reef") }
                        40 -> live(40, "second reef")
                        else -> row(i)
                    }
                },
            ) {
                drop()
                features += "timeline-find"
                connect()
            }
        await(hasText("second reef"))
        findWords("reef")
        awaitFind(hasText("1/2"))
        awaitFind(hasText("first reef"))
        val rescan = machine.hold("timeline.find")
        machine.publish("s", live(41, "second reef and third reef"))
        repeat(3) { settle() }
        compose.onNodeWithContentDescription("Next match").performClick()
        awaitFind(hasText("second reef and third reef"))
        repeat(3) { settle() }
        text("second reef and third reef").assertIsDisplayed()
        text("Search incomplete.").assertDoesNotExist()
        timeline.performScrollToKey("u14")
        text("message 14").assertIsDisplayed()
        rescan.complete(Unit)
        awaitFind(hasText("2/3"))
        repeat(3) { settle() }
        text("message 14").assertIsDisplayed()
        compose.onNodeWithContentDescription("Previous match").performClick()
        awaitFind(hasText("first reef"))
    }

    @Test
    fun findLeavesOlderPagesAvailableOnScroll() = runTest {
        val machine =
            open(70) {
                drop()
                features += "timeline-find"
                connect()
            }
        await(hasText("message 70"))
        findWords("absent")
        awaitFind(hasText("0/0"))
        timeline.performScrollToKey("u21")
        settle()
        assertTrue(machine.params("timeline.fetch").isNotEmpty())
        timeline.performScrollToKey("u1")
        text("message 1").assertIsDisplayed()
        compose.onNodeWithTag("find-query").assertIsDisplayed()
    }

    @Test
    fun findPreservesIdentifiersAndClosingRestoresTheReplyParagraphs() = runTest {
        open(1, { reply(it, "## Heading\n\n_Set_ MAX_RETRY_COUNT in __my_app_config.ts__") }) {
            drop()
            features += "timeline-find"
            connect()
        }
        await(hasText("Heading"))
        findWords("Set MAX_RETRY_COUNT in my_app_config.ts")
        awaitFind(hasText("1/1"))
        awaitFind(hasText("Heading\n\nSet MAX_RETRY_COUNT in my_app_config.ts"))
        compose.onNodeWithContentDescription("Close Find").performClick()
        settle()
        awaitFind(hasText("Heading"))
    }

    @Test
    fun retryFindAfterTheOlderPageWasInterrupted() = runTest {
        val machine =
            open(110) {
                drop()
                features += "timeline-find"
                connect()
            }
        await(hasText("message 110"))
        machine.failNext("timeline.fetch", "busy", "Try later")
        findWords("message 23")
        awaitFind(hasText("Search incomplete."))
        text("Retry").performClick()
        awaitFind(hasText("message 23") and hasAnyAncestor(hasTestTag("timeline")))
        text("1/1").assertIsDisplayed()
    }

    @Test
    fun olderServerShowsOnlyTheExistingMessageList() = runTest {
        open(1)
        await(hasText("message 1"))
        compose.onNodeWithContentDescription("Menu").performClick()
        compose.onNodeWithTag("menu-your-messages").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("menu-find").assertDoesNotExist()
    }

    private val messages
        get() = compose.onNodeWithTag("your-messages")

    private fun entry(seq: Int) = compose.onNodeWithTag("your-message-$seq")

    private fun TestScope.yourMessages() {
        compose.onNodeWithContentDescription("Menu").performClick()
        compose
            .onNodeWithTag("menu-your-messages")
            .performScrollTo()
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        repeat(3) { settle() }
        compose.onNode(hasText("Your messages") and isHeading()).assertExists()
        compose.onNodeWithTag("menu-back").assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun yourMessagesListsOnlyWhatYouSentWithPreviewsAndTimesNewestFirst() = runTest {
        open(
            8,
            { i ->
                when (i) {
                    1 -> row(i).changed { put("text", "a".repeat(299) + "🌿more") }
                    2 ->
                        row(i).changed {
                            put("text", " \n ")
                            put("time", 0)
                        }
                    3 ->
                        row(i).changed {
                            put("text", "")
                            putJsonArray("attachments") {
                                for (name in listOf("Map", "Paths")) addJsonObject {
                                    put("id", "file-$name")
                                    put("name", "$name.txt")
                                    put("size", 8)
                                    put("kind", "file")
                                    put("mediaType", JsonNull)
                                }
                            }
                        }
                    4 -> row(i).changed { put("text", "   Which  \n  path\t next?   ") }
                    5 -> row(i).changed { put("automatic", "schedule") }
                    6 -> row(i).changed { putJsonObject("from") { put("session", "other") } }
                    7 ->
                        row(i).changed {
                            putJsonObject("news") {
                                put("reported", 1)
                                put("merged", 0)
                                put("decided", 0)
                            }
                        }
                    else -> reply(i, "The hill path")
                }
            },
        )
        await(hasText("The hill path"))
        yourMessages()
        for (i in 5..8) entry(i).assertDoesNotExist()
        entry(4).assertTextContains("Which path next?").assertHeightIsAtLeast(48.dp)
        assertEquals(2, entry(4).fetchSemanticsNode().config[SemanticsProperties.Text].size)
        entry(3).assertTextContains("Map.txt, Paths.txt")
        entry(2).assertTextEquals("Empty message")
        entry(1).assertTextContains("a".repeat(299) + "…")
        val positions = (4 downTo 1).map { entry(it).getUnclippedBoundsInRoot().top }
        assertEquals(positions.sorted(), positions)
        text("Show earlier messages").assertDoesNotExist()
    }

    @Test
    fun twentyAtATimeSkipsWholePagesAndBackLeavesTheDraftAndReadingPlaceAlone() = runTest {
        val machine =
            open(
                171,
                { i ->
                    if (i in 22..151) row(i).changed { put("automatic", "schedule") } else row(i)
                },
            )
        await(hasText("message 171"))
        val field = compose.onNodeWithTag("message")
        field.performTextReplacement("half a question")
        field.performTextInputSelection(TextRange(2, 6))
        timeline.performScrollToKey("u160")
        settle()
        val store = sessions.timeline.value!!
        val history = store.snapshot.value.items
        val place = sessions.reading
        val before = machine.params("timeline.fetch").size
        yourMessages()
        entry(171).assertIsDisplayed()
        fun earlier() = compose.onNodeWithTag("your-messages-earlier")
        messages.performScrollToNode(hasTestTag("your-messages-earlier"))
        entry(152).assertIsDisplayed()
        entry(21).assertDoesNotExist()
        earlier().assertHeightIsAtLeast(48.dp).performClick()
        repeat(6) { settle() }
        assertEquals(
            listOf(122L, 72L, 22L),
            machine.params("timeline.fetch").drop(before).map {
                it.getValue("before").jsonPrimitive.long
            },
        )
        messages.performScrollToNode(hasTestTag("your-messages-earlier"))
        entry(2).assertIsDisplayed()
        entry(1).assertDoesNotExist()
        earlier().performClick()
        messages.performScrollToNode(hasTestTag("your-message-1"))
        entry(1).assertIsDisplayed()
        earlier().assertDoesNotExist()
        compose.onNodeWithTag("menu-back").performClick()
        settle()
        messages.assertDoesNotExist()
        compose.onNodeWithTag("menu-your-messages").assertDoesNotExist()
        assertEquals(place, sessions.reading)
        assertEquals("s", sessions.selected.value)
        assertEquals(history, store.snapshot.value.items)
        field.assertTextContains("half a question")
        assertEquals(
            TextRange(2, 6),
            field.fetchSemanticsNode().config[SemanticsProperties.TextSelectionRange],
        )
        assertTrue(machine.params("sessions.send").isEmpty())
    }

    @Test
    fun yourMessagesKeepsEntriesUsableWhileLoadingAndAfterFailureAndRetriesTheSamePage() = runTest {
        val machine = open(60, { if (it in 11..59) reply(it, "answer $it", it) else row(it) })
        await(hasText("message 60"))
        val gate = machine.hold("timeline.fetch")
        machine.failNext("timeline.fetch", "busy", "Try later")
        yourMessages()
        entry(60).assertIsEnabled()
        text("Loading messages…").assertExists()
        gate.complete(Unit)
        repeat(3) { settle() }
        text("Could not load messages.").assertExists()
        entry(60).assertIsEnabled()
        compose.onNodeWithTag("your-messages-retry").assertHeightIsAtLeast(48.dp).performClick()
        repeat(3) { settle() }
        entry(10).assertIsEnabled()
        text("Could not load messages.").assertDoesNotExist()
        assertEquals(
            listOf(11L, 11L),
            machine.params("timeline.fetch").takeLast(2).map {
                it.getValue("before").jsonPrimitive.long
            },
        )
        entry(10).performClick()
        repeat(12) { settle() }
        messages.assertDoesNotExist()
        text("message 10").assertIsDisplayed()
    }

    @Test
    fun yourMessagesDistinguishesNoPersonalMessagesFromUnavailableHistory() = runTest {
        val machine = open(2, { reply(it, "answer $it", it) })
        await(hasText("answer 2"))
        yourMessages()
        text("You have not sent a message yet").assertExists()
        compose.onNodeWithTag("menu-back").performClick()
        machine.drop()
        settle()
        yourMessages()
        text("History is unavailable while disconnected.").assertExists()
        text("You have not sent a message yet").assertDoesNotExist()
    }

    @Test
    fun yourMessagesCanJumpToAnItemAlreadyOnThePhoneWithoutAConnection() = runTest {
        val machine = open(35)
        await(hasText("message 35"))
        machine.drop()
        settle()
        val before = machine.params("timeline.fetch").size
        yourMessages()
        messages.performScrollToNode(hasTestTag("your-message-16"))
        entry(16).performClick()
        repeat(3) { settle() }
        messages.assertDoesNotExist()
        compose.onNodeWithTag("item-u16").assertIsDisplayed()
        assertNull(sessions.place)
        assertEquals(before, machine.params("timeline.fetch").size)
    }

    @Test
    fun messagesTheConversationHasNotLoadedCannotBeChosenOnceTheConnectionDrops() = runTest {
        val machine =
            open(
                60,
                { if (it in 11..59) row(it).changed { put("automatic", "schedule") } else row(it) },
            )
        await(hasText("message 60"))
        yourMessages()
        repeat(3) { settle() }
        entry(10).assertIsEnabled()
        machine.drop()
        repeat(3) { settle() }
        entry(60).assertIsEnabled()
        entry(10).assertIsNotEnabled().performClick()
        settle()
        messages.assertExists()
        assertNull(sessions.place)
    }

    @Test
    fun identicalPreviewsJumpToTheirOwnItemsAndAnOldWindowStillListsTheNewestFirst() = runTest {
        val machine =
            open(
                240,
                { i ->
                    when (i) {
                        40,
                        205 -> row(i).changed { put("text", "Same question") }
                        240 -> row(i)
                        else -> row(i).changed { put("automatic", "schedule") }
                    }
                },
            )
        await(hasText("message 240"))
        yourMessages()
        repeat(5) { settle() }
        entry(205).assertTextContains("Same question")
        entry(40).assertTextContains("Same question")
        val gate = machine.hold("timeline.fetch")
        entry(40).performClick()
        repeat(3) { settle() }
        messages.assertDoesNotExist()
        assertEquals(SessionPlace("s", "u40", 40), sessions.place)
        gate.complete(Unit)
        repeat(12) { settle() }
        compose.onNodeWithTag("item-u40").assertIsDisplayed()
        val store = sessions.timeline.value!!
        assertTrue(store.snapshot.value.detached)
        val before = machine.params("timeline.fetch").size
        yourMessages()
        repeat(5) { settle() }
        assertEquals(
            buildJsonObject { put("session", "s") },
            machine.params("timeline.fetch")[before],
        )
        assertTrue(store.snapshot.value.detached)
        assertTrue(
            entry(240).getUnclippedBoundsInRoot().top < entry(205).getUnclippedBoundsInRoot().top
        )
        entry(205).performClick()
        repeat(12) { settle() }
        compose.onNodeWithTag("item-u205").assertIsDisplayed()
        compose.onNodeWithTag("item-u40").assertDoesNotExist()
        jump().performClick()
        repeat(3) { settle() }
        text("message 240").assertIsDisplayed()
    }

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
