package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Application
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.NEW_FOLDER
import io.github.wilsonwan.whaleshark.protocol.SetupAction
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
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
        val installed = agent("e", AgentState.READY).copy(signInUnknown = true)
        assertEquals(
            listOf("b", "d", "e", "a", "c"),
            readyFirst(listOf(installed) + agents).map { it.id },
        )
    }
}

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
    private val off = NotificationState(false, false, false, false, false, "other")

    private fun notifications(state: NotificationState) {
        compose.activity.readNotifications = { state }
        compose.runOnUiThread { compose.activity.refreshNotifications() }
        compose.waitForIdle()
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
    fun aFreshPhoneOpensOnGettingStartedUntilItIsSetAside() {
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tag("start-step-1").assertTextEquals("Connect your computer")
        compose.onNodeWithContentDescription("Step 1 of 6").assertExists()
        tag("start-add").assertExists()
        tag("start-scan").assertExists()
        tag("start-next").assertDoesNotExist()
        tag("places").assertDoesNotExist()
        tag("phone-guide").performScrollTo().performClick()
        assertEquals(
            "$REPOSITORY/blob/main/docs/connect-your-phone.md",
            shadowOf(app).nextStartedActivity.dataString,
        )
        tag("start-later").performClick()
        awaitTag("add")
        tag("places").assertIsDisplayed()
        assertEquals(true, app.start.finished)
    }

    @Test
    fun eachStepIsShownByItselfAndBackGoesToTheOneBefore() = runTest {
        connected(FakeMachine.project())
        compose.onNodeWithText("office is added.").assertExists()
        tap("start-next")
        settle()
        tag("start-step-1").assertDoesNotExist()
        tag("start-step-2").assertExists()
        tag("start-agent-fake").assertExists()
        compose.onNodeWithText("Ready").assertExists()
        tag("start-next").assertIsEnabled()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        tag("start-step-1").assertExists()
        assertEquals(false, app.start.finished)
    }

    @Test
    fun anAgentIsInstalledAndSignedInWithoutLeavingTheStep() = runTest {
        val fake = connected(FakeMachine.project())
        fake.agents = setupAgents("missing", unattended = true)
        fake.setupStart = setupRun(action = SetupAction.INSTALL)
        checkNotNull(shell.machines.value).single().sessions!!.let {
            it.agents.refresh(checkNotNull(it.connection))
        }
        tap("start-next")
        settle()
        tag("start-next").assertIsNotEnabled()
        tag("setup-install-future7").performScrollTo().performClick()
        settle()
        tag("agent-busy-future7").assertTextEquals("Installing…")
        fake.agents = setupAgents("signed-out", unattended = true)
        fake.setupChange(setupRun(action = SetupAction.INSTALL, state = "succeeded"))
        settle()
        tag("setup-signIn-future7").performScrollTo().performClick()
        awaitTag("agent-setup")
        tap("setup-cancel")
        tag("start-step-2").assertExists()
        fake.agents = setupAgents("ready", unattended = true)
        fake.setupChange(setupRun(2, state = "succeeded"))
        settle()
        tag("start-next").assertIsEnabled()
    }

    @Test
    fun anInstalledAgentStillNeedsASignInInTheStep() = runTest {
        val fake = connected(FakeMachine.settings("defaultPermissionMode" to JsonPrimitive("ask")))
        fake.agents = setupAgents("ready", signInUnknown = true)
        checkNotNull(shell.machines.value).single().sessions!!.let {
            it.agents.refresh(checkNotNull(it.connection))
        }
        tap("start-next")
        settle()
        compose.onNodeWithText("Installed").assertExists()
        compose.onNodeWithText("Set up one of these on office to start.").assertExists()
        tag("start-next").assertIsNotEnabled()
        tag("setup-signIn-future7").performScrollTo().assertTextEquals("Sign in")
        compose.runOnIdle { app.start.step = StartStep.PERMISSIONS }
        settle()
        compose.onNodeWithText("Get an agent ready first.").assertExists()
        compose.runOnIdle { app.start.step = StartStep.AGENTS }
        fake.agents = setupAgents("ready")
        fake.setupChange(setupRun(state = "succeeded"))
        settle()
        tag("setup-signIn-future7").assertDoesNotExist()
        tag("start-next").assertIsEnabled()
    }

    @Test
    fun aConnectionThatIsOffIsOpenedFromTheStepOfTheAgents() {
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tap("start-next")
        tag("start-next").assertDoesNotExist()
        tap("start-connection")
        awaitTag("connection")
    }

    @Test
    fun theStepOfTheAgentsSaysWhyTheComputerCannotBeReached() = runTest {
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
        compose
            .onNodeWithText(
                "office:22 refused the connection. Connect to office to see its agents."
            )
            .assertExists()
    }

    @Test
    fun theConnectionLeadsBackToTheStepThatWasLeft() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        supply(fake)
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tap("start-next")
        tap("start-connection")
        awaitTag("connection")
        tag("continue-start").assertDoesNotExist()
        fake.connect()
        settle()
        tag("continue-start").performScrollTo().performClick()
        awaitTag("start-step-2")
        settle()
        tag("start-agent-fake").assertExists()
    }

    @Test
    fun withoutAServerTheStepOfTheAgentsSaysThatItComesFirst() = runTest {
        val link =
            object : MachineLink by FakeMachine(backgroundScope) {
                override val state =
                    MutableStateFlow<MachineState>(
                        MachineState.NotInstalled(NotInstalledReason.Missing, 0)
                    )
            }
        app.sessions = { connection, project ->
            MachineSessions(link, connection.entry.name, backgroundScope, project)
        }
        openSavedMachine()
        compose.runOnIdle { app.start.reopen() }
        awaitTag("getting-started")
        tap("start-next")
        compose
            .onNodeWithText("First, Whaleshark has to be installed on office.", substring = true)
            .assertExists()
        tap("start-connection")
        awaitTag("connection")
    }

    @Test
    fun theStepAfterTheAgentsSavesHowMuchTheyMayDo() = runTest {
        val fake = connected(FakeMachine.settings("defaultPermissionMode" to JsonPrimitive("auto")))
        tap("start-next")
        settle()
        tap("start-next")
        settle()
        tag("start-step-3").assertTextEquals("How much may agents do without asking?")
        tag("start-mode-auto").performScrollTo().assertIsSelected()
        assertTrue(fake.params("settings.update").isEmpty())
        tag("start-mode-ask").performScrollTo().performClick()
        settle()
        assertEquals(
            buildJsonObject { put("defaultPermissionMode", "ask") },
            fake.params("settings.update").single(),
        )
        tag("start-mode-ask").assertIsSelected()
        tap("start-next")
        tag("start-step-4").assertExists()
    }

    private fun theChosenPermissionIsWhollyInView() = runTest {
        connected(FakeMachine.settings("defaultPermissionMode" to JsonPrimitive("full-access")))
        compose.runOnIdle { app.start.step = StartStep.PERMISSIONS }
        settle()
        val chosen = tag("start-mode-full-access").assertIsSelected().getUnclippedBoundsInRoot()
        assertTrue(chosen.top.value >= 0)
        assertTrue(chosen.bottom <= tag("start-next").getUnclippedBoundsInRoot().top)
    }

    @Test
    @Config(qualifiers = "w320dp-h568dp")
    fun aSmallPhoneShowsTheChosenPermission() = theChosenPermissionIsWhollyInView()

    @Test
    @Config(qualifiers = "w1100dp-h760dp")
    fun aWideScreenShowsTheChosenPermission() = theChosenPermissionIsWhollyInView()

    @Test
    fun aPermissionThatCouldNotBeSavedSaysWhy() = runTest {
        val fake =
            connected(FakeMachine.settings("defaultPermissionMode" to JsonPrimitive("full-access")))
        compose.runOnIdle { app.start.step = StartStep.PERMISSIONS }
        settle()
        fake.failNext("settings.update", "internal", "The disk is full.")
        tag("start-mode-ask").performScrollTo().performClick()
        settle()
        compose.onNodeWithText("The disk is full.", substring = true).assertExists()
        tag("start-mode-full-access").assertIsSelected()
        tag("start-next").assertIsEnabled()
    }

    @Test
    fun addingTheFirstProjectOpensOnTheNameOfANewFolder() = runTest {
        connected(features = listOf(NEW_FOLDER))
        compose.runOnIdle { app.start.step = StartStep.PROJECT }
        settle()
        tap("start-project")
        settle()
        tag("new-folder").assertExists()
    }

    @Test
    fun theFirstProjectLeadsToTheChoiceAboutNotifications() = runTest {
        notifications(off)
        val fake = connected()
        compose.runOnIdle { app.start.step = StartStep.PROJECT }
        settle()
        tag("start-project").assertExists()
        fake.change(FakeMachine.project())
        settle()
        tag("start-step-6").assertExists()
        tap("start-notify")
        compose.waitForIdle()
        assertEquals(
            listOf(Manifest.permission.POST_NOTIFICATIONS),
            shadowOf(compose.activity).lastRequestedPermission.requestedPermissions.toList(),
        )
        tag("skip-notifications").assertDoesNotExist()
        notifications(off.copy(allowed = true, granted = true))
        tag("start-notify").assertDoesNotExist()
        tag("start-background").assertExists()
        notifications(off.copy(allowed = true, granted = true, exempt = true))
        tag("start-background").assertDoesNotExist()
        compose.onNodeWithText("sleep", substring = true).assertDoesNotExist()
        notifications(NotificationState(true, true, false, true, false, "samsung"))
        compose.onNodeWithText("sleep", substring = true).assertExists()
        tag("start-done").assertTextEquals("Start").performClick()
        awaitTag("home")
        assertEquals(true, app.start.finished)
    }

    @Test
    fun notificationsCanWaitWithoutBeingAskedForAgain() = runTest {
        notifications(off)
        connected(FakeMachine.project())
        compose.runOnIdle { app.watch.updateSetup { copy(shown = false) } }
        compose.runOnIdle { app.start.step = StartStep.NOTIFICATIONS }
        settle()
        tag("finish-setup").assertDoesNotExist()
        tag("start-done").assertTextEquals("Not now").performClick()
        settle()
        assertTrue(app.watch.setup!!.shown)
        tag("finish-setup").assertDoesNotExist()
        awaitTag("home")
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
