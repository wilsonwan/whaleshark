package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_SETUP
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedTerminals
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class WorktreeSetupCardTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private lateinit var terminals: ScriptedTerminals
    private val started = System.currentTimeMillis() - 1200
    private val lines = mutableListOf("old", "one", "two", "three", "four", "")
    private var attempt = 1
    private var state = "running"
    private var agent = "succeeded"

    private fun setup() = buildJsonObject {
        putJsonObject("setup") {
            put("attempt", "attempt-$attempt")
            putJsonObject("command") {
                put("name", "Prepare")
                put("line", "make prepare --verbose")
            }
            put("state", state)
            put("started", started)
            if (state != "running") put("ended", started + 2700)
            if (state == "failed") put("exitCode", 3)
            if (state == "skipped") put("reason", "The agent needs full access.")
            else if (state != "cancelled") put("terminal", "setup-$attempt")
            putJsonArray("steps") {
                fun step(kind: String, status: String, ms: Int? = null) {
                    addJsonObject {
                        put("kind", kind)
                        put("state", status)
                        if (ms != null) put("elapsedMs", ms)
                    }
                }
                step("fetch", "skipped")
                step("checkout", "succeeded", 41)
                step("copy", "succeeded", 37)
                step("submodules", "skipped")
                step("setup", state, 1090)
                step("agent", agent)
            }
        }
    }

    private fun message(id: String, seq: Int, text: String) = buildJsonObject {
        put("id", id)
        put("seq", seq)
        put("rev", seq)
        put("time", started + seq)
        put("text", text)
        if (seq == 1) put("kind", "user")
        else {
            put("kind", "agent")
            put("author", "Agent")
            put("streaming", false)
            put("model", JsonNull)
        }
    }

    private suspend fun TestScope.enter(supported: Boolean = true) {
        val session =
            FakeMachine.session("s1").sessionData {
                putJsonObject("worktree") {
                    put("state", "ready")
                    put("branch", "topic")
                }
            }
        val items = listOf(message("first", 1, "Check the plan"), message("reply", 2, "On it"))
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), session),
                mapOf("s1" to items),
            )
        terminals = ScriptedTerminals(fake)
        terminals.offer()
        terminals.add("other", "Other")
        terminals.add("setup-1", "Prepare")
        terminals.givesText(lines)
        if (supported) fake.features = fake.features + WORKTREE_SETUP
        fake.answers("sessions.worktreeSetup") { setup() }
        fake.answers("sessions.worktree") {
            buildJsonObject {
                put("branch", "topic")
                put("sessionFolder", "/work/topic/app")
                putJsonObject("base") {
                    putJsonObject("given") {
                        put("kind", "remote")
                        put("remote", "origin")
                        put("branch", "main")
                    }
                    put("commit", "0123456789abcdef0123456789abcdef01234567")
                }
            }
        }
        openList(fake)
        tap("session-s1")
        loaded("item-reply")
        repeat(3) { flush() }
    }

    private fun TestScope.refresh() {
        compose.mainClock.advanceTimeBy(1000)
        testScheduler.advanceTimeBy(1000)
        flush()
    }

    @Test
    fun liveProgressFollowsTheFirstMessageAndOpensItsOwnTerminal() = runTest {
        enter()
        loaded("setup-output")
        val card = tag("worktree-setup").getUnclippedBoundsInRoot()
        assertTrue(tag("item-first").getUnclippedBoundsInRoot().bottom <= card.top)
        assertTrue(card.bottom <= tag("item-reply").getUnclippedBoundsInRoot().top)
        compose.onNodeWithText("Preparing worktree").assertExists()
        compose.onNodeWithText("41ms").assertExists()
        compose.onNodeWithText("Run Prepare").assertExists()
        tag("setup-output").assertTextEquals("one\ntwo\nthree\nfour")
        lines.add(5, "five")
        refresh()
        tag("setup-output").assertTextEquals("two\nthree\nfour\nfive")
        tag("setup-details").performScrollTo().performClick()
        flush()
        for (value in
            listOf(
                "topic",
                "origin/main · 0123456789",
                "/work/topic/app",
                "make prepare --verbose",
            )) compose.onNodeWithText(value).assertExists()
        tag("setup-terminal").performScrollTo().performClick()
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
        tag("terminal-setup-1").assertIsSelected()
        assertEquals(setOf("setup-1"), terminals.attached.keys)
        assertTrue(fake.params("terminals.create").isEmpty())
    }

    @Test
    fun reconnectShowsTheFailedAttemptWithItsOutputAndNoPhoneControls() = runTest {
        enter()
        loaded("setup-output")
        val calls = fake.params("sessions.worktreeSetup").size
        fake.drop()
        flush()
        state = "failed"
        lines += "install stopped"
        fake.connect()
        flush()
        loaded("worktree-setup")
        assertTrue(fake.params("sessions.worktreeSetup").size > calls)
        compose.onNodeWithText("Worktree setup failed").assertExists()
        compose
            .onNodeWithText("The worktree is available. The command exited with code 3.")
            .assertExists()
        compose.onNodeWithText("2.7s").assertExists()
        tag("setup-output").assertDoesNotExist()
        tag("setup-details").performScrollTo().performClick()
        flush()
        tag("setup-output").assertTextContains("install stopped", substring = true)
        compose.onNodeWithText("Retry").assertDoesNotExist()
        compose.onNodeWithText("Cancel").assertDoesNotExist()
        assertTrue(fake.params("terminals.create").isEmpty())
    }

    @Test
    fun aDesktopRetryReplacesAFailureOrCancellationWithoutReconnecting() = runTest {
        state = "failed"
        enter()
        loaded("worktree-setup")
        compose.onNodeWithText("Worktree setup failed").assertExists()
        attempt = 2
        state = "cancelled"
        repeat(3) { refresh() }
        compose.onNodeWithText("Worktree setup cancelled").assertExists()
        val warning =
            "Setup was stopped. A service the command deliberately moved to the background may still be running."
        compose.onNodeWithText(warning, substring = true).assertExists()
        compose.onNodeWithText("Retry").assertDoesNotExist()
        compose.onNodeWithText("Cancel").assertDoesNotExist()
        attempt = 3
        terminals.add("setup-3", "Prepare")
        lines.clear()
        lines += "fresh output"
        state = "running"
        repeat(3) { refresh() }
        compose.onNodeWithText("Preparing worktree").assertExists()
        compose.onNodeWithText(warning, substring = true).assertDoesNotExist()
        tag("setup-output").assertTextEquals("fresh output")
        assertEquals(JsonPrimitive("setup-3"), fake.params("terminals.read").last()["terminal"])
        state = "succeeded"
        refresh()
        tag("worktree-setup").assertDoesNotExist()
        tag("item-first").assertExists()
    }

    @Test
    fun successWaitsForTheAgentBeforeTheCardGoesAway() = runTest {
        agent = "pending"
        enter()
        loaded("worktree-setup")
        state = "succeeded"
        refresh()
        compose.onNodeWithText("Starting agent").assertExists()
        agent = "succeeded"
        refresh()
        tag("worktree-setup").assertDoesNotExist()
        tag("item-first").assertExists()
        tag("item-reply").assertExists()
    }

    @Test
    fun aSkipKeepsItsReasonWithoutOfferingATerminal() = runTest {
        state = "skipped"
        enter()
        loaded("worktree-setup")
        compose.onNodeWithText("Worktree setup skipped").assertExists()
        compose.onNodeWithText("The agent needs full access.", substring = true).assertExists()
        tag("setup-terminal").assertDoesNotExist()
        assertTrue(fake.params("terminals.read").isEmpty())
    }

    @Test
    fun anOlderServerStillShowsTheMessagesWithoutAnySetupCalls() = runTest {
        enter(supported = false)
        tag("item-first").assertExists()
        tag("worktree-setup").assertDoesNotExist()
        assertTrue(fake.params("sessions.worktreeSetup").isEmpty())
        assertTrue(fake.params("terminals.read").isEmpty())
    }
}
