package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = ScriptedApp::class, qualifiers = "w400dp-h900dp")
class ConversationHistoryTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private lateinit var sessions: MachineSessions
    private val missing = mutableStateOf(false)

    private fun row(i: Int, rev: Int = i) = buildJsonObject {
        put("kind", "user")
        put("id", "u$i")
        put("seq", i)
        put("rev", rev)
        put("time", 1)
        put("text", "message $rev")
    }

    private suspend fun TestScope.open(
        count: Int,
        setup: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val machine =
            FakeMachine(backgroundScope, timelines = mapOf("s" to (1..count).map { row(it) }))
        machine.connect()
        machine.setup()
        sessions =
            MachineSessions(
                machine,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        sessions.selected.value = "s"
        testScheduler.runCurrent()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    val snapshot by machine.directory.snapshot.collectAsState()
                    val state by machine.state.collectAsState()
                    val directory =
                        if (missing.value)
                            snapshot.copy(entities = snapshot.entities - EntityKey("session", "s"))
                        else snapshot
                    ConversationDetails(
                        directory,
                        "s",
                        "test",
                        state is MachineState.Connected,
                        {},
                        sessions,
                    )
                }
            }
        }
        return machine
    }

    private val timeline
        get() = compose.onNodeWithTag("timeline")

    private fun text(value: String) = compose.onNodeWithText(value)

    private fun await(matcher: SemanticsMatcher) {
        compose.waitUntil(10000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun TestScope.settle() {
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
    }

    @Test
    fun loadingEmptyOfflineResumeAndMissingSession() = runTest {
        lateinit var gate: kotlinx.coroutines.CompletableDeferred<Unit>
        val machine = open(0) { gate = hold("timeline.subscribe") }
        await(hasTestTag("timeline-loading"))
        text("No messages yet.").assertDoesNotExist()
        gate.complete(Unit)
        settle()
        await(hasText("No messages yet."))
        machine.publish("s", row(1))
        settle()
        await(hasText("message 1"))
        machine.drop()
        settle()
        text("Not up to date").assertIsDisplayed()
        text("message 1").assertIsDisplayed()
        machine.publish("s", row(2))
        machine.connect()
        settle()
        await(hasText("message 2"))
        text("Not up to date").assertDoesNotExist()
        machine.restart()
        settle()
        assertEquals("epoch-2", sessions.timeline.value!!.snapshot.value.cursor?.epoch)
        compose.runOnIdle { missing.value = true }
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

    @Test
    fun followingThresholdCountsAppendsButNotRevisions() = runTest {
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
        text("Jump to latest (0)").assertIsDisplayed()
        val before = text("message 39").getUnclippedBoundsInRoot().top
        machine.publish("s", row(41, 42), row(43))
        settle()
        await(hasText("Jump to latest (1)"))
        assertEquals(before, text("message 39").getUnclippedBoundsInRoot().top)
        text("Jump to latest (1)").performClick()
        text("message 43").assertIsDisplayed()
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
        compose.waitUntil(10000) {
            compose.onAllNodesWithText("Try again").fetchSemanticsNodes().isEmpty()
        }
        text("message 21").assertIsDisplayed()
        text("Jump to latest (0)").assertExists()
        assertEquals(1, machine.calls.count { it.method == "timeline.subscribe" })
        assertEquals(2, machine.calls.count { it.method == "timeline.fetch" })
        timeline.performScrollToKey("u1")
        text("message 1").assertIsDisplayed()
        timeline.performScrollToIndex(0)
        compose.onNodeWithText("Started ", substring = true).assertIsDisplayed()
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
        await(hasText("Jump to latest"))
        machine.drop()
        machine.connect()
        settle()
        text("Not up to date").assertDoesNotExist()
        timeline.performScrollToKey("u1000")
        text("Jump to latest").performClick()
        settle()
        await(hasText("message 1050"))
        assertFalse(store.snapshot.value.detached)
        assertEquals(2, machine.calls.count { it.method == "timeline.subscribe" })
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
        compose.onNodeWithTag("streaming-caret").assertIsDisplayed()
        timeline.performScrollToKey("reply")
        val before = text("paragraph 1").getUnclippedBoundsInRoot().top
        machine.publish("s", reply(33, "$long\n\nmore", false))
        settle()
        await(hasText("more"))
        compose.onNodeWithTag("streaming-caret").assertDoesNotExist()
        text("Jump to latest (0)").assertIsDisplayed()
        assertEquals(before, text("paragraph 1").getUnclippedBoundsInRoot().top)
        text("Jump to latest (0)").performClick()
        text("more").assertIsDisplayed()
    }
}
