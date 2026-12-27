package io.github.wilsonwan.whaleshark

import android.app.Application
import android.content.Intent
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.NEW_FOLDER
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class StartSettingTest {
    private val app
        get() = RuntimeEnvironment.getApplication()

    private fun stored() = app.getSharedPreferences("start", 0)

    private fun awaitStored(finished: Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (stored().all["finished"] != finished && System.currentTimeMillis() < deadline) Thread
            .sleep(10)
        assertEquals(finished, stored().all["finished"])
    }

    @Test
    fun aFreshPhoneStartsUnfinishedAndAPhoneWithConnectionsIsFinishedSilently() = runTest {
        stored().edit().clear().commit()
        val fresh = StartSetting(backgroundScope, app)
        fresh.load { false }
        assertEquals(false, fresh.finished)
        awaitStored(false)
        stored().edit().clear().commit()
        val upgraded = StartSetting(backgroundScope, app)
        upgraded.load { true }
        assertEquals(true, upgraded.finished)
        awaitStored(true)
    }

    @Test
    fun aFreshPhoneThatGotAConnectionIsStillUnfinishedAfterARestart() = runTest {
        stored().edit().clear().commit()
        StartSetting(backgroundScope, app).load { false }
        awaitStored(false)
        val restarted = StartSetting(null, app)
        runBlocking { restarted.load { true } }
        assertEquals(false, restarted.finished)
    }

    @Test
    fun setAsideAndReopenAreKept() = runTest {
        stored().edit().clear().commit()
        val setting = StartSetting(backgroundScope, app)
        setting.load { false }
        setting.finish()
        awaitStored(true)
        assertEquals(
            true,
            StartSetting(null, app).also { runBlocking { it.load { false } } }.finished,
        )
        setting.reopen()
        assertTrue(setting.showing)
        awaitStored(false)
        assertEquals(
            false,
            StartSetting(null, app).also { runBlocking { it.load { true } } }.finished,
        )
    }
}

class GettingStartedShellTest : ShellFixture() {
    @Test
    fun onlyBundledGuidesOpenInTheApp() {
        val files = setOf("hub.md")
        val base = "$REPOSITORY/blob/main/docs/"
        assertEquals("hub.md#reach", localGuide("${base}hub.md#reach", files))
        assertNull(localGuide("${base}missing.md", files))
        assertNull(localGuide("https://example.org/hub.md", files))
    }

    private suspend fun TestScope.connected(
        vararg entities: JsonObject,
        features: List<String> = emptyList(),
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, entities.toList())
        fake.features = features
        fake.connect()
        supply(fake)
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        return fake
    }

    private fun TestScope.settle() =
        repeat(4) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }

    @Test
    fun bothWaysHideTheBarAndLeadBackToGettingStarted() {
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tag("start-title").assertTextEquals("Connect your computer")
        tag("start-add").assertTextEquals("Connect manually").performClick()
        tag("places").assertDoesNotExist()
        tag("host0").assertExists()
        tag("user").assertExists()
        tag("port0").assertDoesNotExist()
        tag("paste").assertDoesNotExist()
        tag("scan").assertDoesNotExist()
        compose.onNodeWithText("password", substring = true).assertDoesNotExist()
        systemBack()
        tap("start-scan")
        tag("paste").assertExists()
        tag("places").assertDoesNotExist()
        tap("back")
        tag("start-scan").assertExists()
        tag("start-next").assertDoesNotExist()
        tag("places").assertDoesNotExist()
    }

    @Test
    fun aFreshPhoneCanReadGuidesAndSetSetupAside() {
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tag("phone-guide").performScrollTo().performClick()
        awaitTag("guide-connect-your-phone.md")
        val link = hasText("Tailscale", substring = true)
        compose.waitUntil(10000) { compose.onAllNodes(link).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Connect your phone").assertExists()
        compose
            .onNode(link)
            .assertTextContains("or even exist.", substring = true)
            .performFirstLinkClick()
        awaitTag("guide-connect-a-computer.md")
        assertNull(shadowOf(app).nextStartedActivity)
        leaveGuide("connect-a-computer.md")
        awaitTag("guide-connect-your-phone.md")
        compose.waitUntil(10000) { compose.onAllNodes(link).fetchSemanticsNodes().isNotEmpty() }
        val list = SemanticsMatcher.keyIsDefined(SemanticsActions.ScrollToIndex)
        val install = hasText("install the server by hand", substring = true)
        compose
            .onNode(list and hasAnyAncestor(hasTestTag("guide-connect-your-phone.md")))
            .performScrollToNode(install)
        compose.onNode(install).performFirstLinkClick()
        val browser = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, browser.action)
        assertEquals(
            "$REPOSITORY/blob/main/CONTRIBUTING.md#install-the-server-from-a-checkout",
            browser.dataString,
        )
        leaveGuide("connect-your-phone.md")
        tag("start-later").performClick()
        awaitTag("add")
        tag("places").assertIsDisplayed()
        assertEquals(true, app.start.finished)
    }

    @Test
    fun theComputerThatWasAddedTakesThePlaceOfAllOtherSteps() = runTest {
        connected(FakeMachine.project())
        compose.onNodeWithText("office is added.").assertExists()
        tap("start-next")
        settle()
        tag("ready-title").assertTextEquals("office is ready")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()
        tag("start-title").assertTextEquals("Connect your computer")
        assertEquals(false, app.start.finished)
        tap("start-next")
        settle()
        tap("ready-done")
        settle()
        awaitTag("home")
        assertEquals(true, app.start.finished)
    }

    @Test
    fun aProjectIsAddedFromGettingStartedAndLeadsBackToIt() = runTest {
        val fake = connected(features = listOf(NEW_FOLDER))
        tap("start-next")
        settle()
        tag("ready-another-folder").performScrollTo().performClick()
        settle()
        tag("find").assertExists()
        fake.change(FakeMachine.project())
        compose.runOnIdle {
            checkNotNull(shell.machines.value).single().sessions!!.projects.goTo("p")
        }
        settle()
        tag("find").assertDoesNotExist()
        tag("ready-title").assertExists()
    }

    @Test
    fun aConnectionThatIsOffIsOpenedFromItsPageAndLeadsBack() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        supply(fake)
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tap("start-next")
        tag("start-title").assertTextEquals("office is not connected")
        tap("start-connection")
        awaitTag("connection")
        tag("continue-start").assertDoesNotExist()
        fake.connect()
        settle()
        tag("continue-start").performScrollTo().performClick()
        awaitTag("ready-title")
    }

    @Test
    fun thePageSaysWhyTheComputerCannotBeReached() = runTest {
        val link =
            object : MachineLink by FakeMachine(backgroundScope) {
                override val state =
                    MutableStateFlow<MachineState>(
                        MachineState.Failed("office:22 refused the connection.", 0)
                    )
            }
        app.sessions = { connection, project ->
            MachineSessions(link, connection.entry.name, backgroundScope, project)
        }
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tap("start-next")
        compose.onNodeWithText("office:22 refused the connection.").assertExists()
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
        tag("start-later").performClick()
        compose.waitForIdle()
        assertEquals(false, app.start.backToSessions)
        openSettings("agents")
        awaitTag("agents")
        compose.activityRule.scenario.recreate()
        awaitTag("agents")
    }
}
