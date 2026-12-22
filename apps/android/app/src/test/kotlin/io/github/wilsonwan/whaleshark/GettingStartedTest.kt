package io.github.wilsonwan.whaleshark

import android.app.Application
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class ReadyFirstTest {
    private fun agent(id: String, state: AgentState) =
        Agent(id, id, state, null, null, emptyList(), false)

    @Test
    fun readyAgentsComeFirstInTheServersOrder() {
        val agents =
            listOf(
                agent("a", AgentState.MISSING),
                agent("b", AgentState.READY),
                agent("c", AgentState.SIGNED_OUT),
                agent("d", AgentState.READY),
            )
        assertEquals(listOf("b", "d", "a", "c"), readyFirst(agents).map { it.id })
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class StartSettingTest {
    private val app
        get() = RuntimeEnvironment.getApplication()

    private fun stored() = app.getSharedPreferences("start", 0)

    private fun awaitStored() {
        val deadline = System.currentTimeMillis() + 5000
        while (!stored().contains("finished") && System.currentTimeMillis() < deadline) Thread
            .sleep(10)
    }

    @Test
    fun aFreshPhoneStartsUnfinishedAndAPhoneWithConnectionsIsFinishedSilently() = runTest {
        stored().edit().clear().commit()
        val fresh = StartSetting(backgroundScope, app)
        fresh.load { false }
        assertEquals(false, fresh.finished)
        val upgraded = StartSetting(backgroundScope, app)
        upgraded.load { true }
        assertEquals(true, upgraded.finished)
        awaitStored()
        assertTrue(stored().getBoolean("finished", false))
    }

    @Test
    fun setAsideAndReopenAreKept() = runTest {
        stored().edit().clear().commit()
        val setting = StartSetting(backgroundScope, app)
        setting.load { false }
        setting.finish()
        awaitStored()
        assertEquals(
            true,
            StartSetting(null, app).also { runBlocking { it.load { false } } }.finished,
        )
        setting.reopen()
        assertTrue(setting.showing)
        val deadline = System.currentTimeMillis() + 5000
        while (
            stored().getBoolean("finished", true) && System.currentTimeMillis() < deadline
        ) Thread.sleep(10)
        assertEquals(
            false,
            StartSetting(null, app).also { runBlocking { it.load { true } } }.finished,
        )
    }
}

class GettingStartedShellTest : ShellFixture() {
    @Test
    fun aFreshPhoneOpensOnGettingStartedUntilItIsSetAside() {
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tag("start-step-1").assertTextContains("Add a connection", substring = true)
        tag("start-add").assertExists()
        tag("start-scan").assertExists()
        tag("start-done").assertIsNotEnabled()
        tag("start-later").performScrollTo().performClick()
        awaitTag("add")
        assertEquals(true, app.start.finished)
    }

    @Test
    fun withAConnectionTheFirstStepIsTickedAndTheAgentsShow() {
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tag("start-step-1").assertTextContains("is added", substring = true)
        tag("start-step-2").assertExists()
        tag("start-step-3").performScrollTo().assertExists()
    }

    @Test
    fun aboutOpensGettingStartedAgainOnSessions() {
        openSavedMachine()
        openSettings("about")
        tag("about-start").performScrollTo().performClick()
        awaitTag("getting-started")
        assertEquals(false, app.start.finished)
    }

    @Test
    fun aRestoredPageStaysWhereItWasAfterGettingStartedWasReopened() {
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tag("start-later").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(false, app.start.backToSessions)
        openSettings("agents")
        awaitTag("agents")
        compose.activityRule.scenario.recreate()
        awaitTag("agents")
    }
}
