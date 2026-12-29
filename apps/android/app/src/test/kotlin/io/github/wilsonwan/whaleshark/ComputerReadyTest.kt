package io.github.wilsonwan.whaleshark

import android.Manifest
import android.provider.Settings
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.FOLDER_PINS
import io.github.wilsonwan.whaleshark.protocol.GITHUB_REPOSITORIES
import io.github.wilsonwan.whaleshark.protocol.NEW_FOLDER
import io.github.wilsonwan.whaleshark.protocol.PROJECT_PLACES
import io.github.wilsonwan.whaleshark.protocol.SHARED_PROJECTS
import io.github.wilsonwan.whaleshark.protocol.SetupAction
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Shadows.shadowOf

private const val ADDRESS = "https://github.com/acme/atlas.git"
private const val KEY = "github.com/acme/atlas"

class ComputerReadyTest : ComputersFixture() {
    private val atlas =
        FakeMachine.project("a", "Atlas", "/work/atlas", sharedKey = KEY, address = ADDRESS)
    private val fullAccess =
        FakeMachine.settings("defaultPermissionMode" to JsonPrimitive("full-access"))
    private val off = NotificationState(false, false, false, false, false, "other")

    /** Adds office, the last of [projects], and gives its server. */
    private suspend fun TestScope.added(
        vararg projects: Pair<String, List<JsonObject>> =
            arrayOf("laptop" to emptyList(), "office" to emptyList()),
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val all =
            computers(*projects) {
                features = listOf(SHARED_PROJECTS, GITHUB_REPOSITORIES, NEW_FOLDER, PROJECT_PLACES)
                answers("projects.places") { places() }
                prepare()
            }
        shell.addState.value =
            AddState.Saved(
                checkNotNull(shell.machines.value).last { it.entry.id == "office" }.entry
            )
        settle()
        return all.getValue("office")
    }

    private fun TestScope.notifications(state: NotificationState) {
        compose.activity.readNotifications = { state }
        compose.runOnUiThread { compose.activity.refreshNotifications() }
        settle()
    }

    private fun TestScope.pressIn(name: String) {
        tag(name).performScrollTo().performClick()
        settle()
    }

    @Test
    fun aComputerThatWasAddedIsSaidToBeReadyOnceAndDoneLeadsToTheSessions() = runTest {
        added()
        tag("ready-title").assertTextEquals("office is ready")
        compose.onNodeWithText("Agents work on office, also when this phone is off.").assertExists()
        tag("places").assertDoesNotExist()
        assertControls()
        press("ready-done")
        tag("computer-ready").assertDoesNotExist()
        tag("places").assertExists()
        compose.activityRule.scenario.recreate()
        settle()
        tag("computer-ready").assertDoesNotExist()
    }

    @Test
    fun agentsArriveWithoutMovingPermissions() = runTest {
        lateinit var gate: CompletableDeferred<Unit>
        added("office" to listOf(fullAccess)) {
            agents = setupAgents("ready", unattended = true)
            gate = hold("agents.list")
            failNext("agents.list", "invalid", "Could not load the list.")
        }
        fun top() = tag("ready-permissions").getUnclippedBoundsInRoot().top
        tag("ready-agent-future7").assertDoesNotExist()
        val before = top()
        compose.onNodeWithText("Checking…").assertExists()
        gate.complete(Unit)
        settle()
        compose.onNodeWithText("Could not load the list.").assertExists()
        compose.onNodeWithText("Checking…").assertDoesNotExist()
        compose.onNodeWithText("Try again").performClick()
        settle()
        tag("ready-agent-future7").assertExists()
        assertEquals(before, top())
    }

    @Test
    fun anAgentThatIsMissingIsInstalledAndSignedInFromThePage() = runTest {
        val office = added {
            agents = setupAgents("missing", unattended = true)
            setupStart = setupRun(action = SetupAction.INSTALL)
        }
        tag("install-command-future7").assertExists()
        pressIn("setup-install-future7")
        tag("agent-busy-future7").assertTextEquals("Installing…")
        office.agents = setupAgents("signed-out", unattended = true)
        office.setupChange(setupRun(action = SetupAction.INSTALL, state = "succeeded"))
        settle()
        tag("install-command-future7").assertDoesNotExist()
        pressIn("setup-signIn-future7")
        tag("agent-setup").assertExists()
        press("setup-cancel")
        office.agents = setupAgents("ready", unattended = true)
        office.setupChange(setupRun(2, state = "succeeded"))
        settle()
        tag("ready-agent-future7").assert(hasAnyDescendant(hasText("Ready")))
        tag("setup-signIn-future7").assertDoesNotExist()
    }

    @Test
    fun theProjectOfAnotherComputerIsBroughtWithAdd() = runTest {
        val office = added("laptop" to listOf(atlas), "office" to emptyList())
        assertTrue(office.params("projects.bring").isEmpty())
        tag("ready-project-$KEY-add").assertContentDescriptionEquals("Add Atlas")
        pressIn("ready-project-$KEY-add")
        assertEquals(JsonPrimitive(ADDRESS), office.params("projects.bring").single()["address"])
        tag("ready-project-$KEY-add").assertDoesNotExist()
        office.change(atlas)
        settle()
        tag("ready-project-$KEY").assert(hasAnyDescendant(hasText("Added")))
    }

    @Test
    fun aFolderWhereAgentsWorkedBeforeIsAddedAndARefusalStaysInItsRow() = runTest {
        val office = added {
            answers("projects.places") { places(before = listOf(folder("/home/bay"))) }
            failNext("projects.add", "invalid", "The folder is gone.")
        }
        pressIn("ready-folder-/home/bay-add")
        tag("ready-folder-/home/bay").assert(hasAnyDescendant(hasText("The folder is gone.")))
        pressIn("ready-folder-/home/bay-add")
        assertEquals(
            List(2) { buildJsonObject { put("path", "/home/bay") } },
            office.params("projects.add"),
        )
        office.change(FakeMachine.project("b", "bay", "/home/bay"))
        settle()
        compose.onNodeWithText("The folder is gone.").assertDoesNotExist()
        tag("ready-folder-/home/bay").assert(hasAnyDescendant(hasText("Added")))
        tag("computer-ready").assertExists()
    }

    @Test
    fun aPinMovesAnOfferWhileThePageIsOpen() = runTest {
        val notes = FakeMachine.project("n", "notes", "/work/notes", sharedKey = "folder:notes")
        added("laptop" to listOf(atlas, notes), "office" to emptyList()) {
            features = features + FOLDER_PINS
        }
        fun top(key: String) = tag("ready-project-$key").fetchSemanticsNode().positionInRoot.y
        assertTrue(top(KEY) < top("folder:notes"))
        compose.runOnIdle { app.reading.setPins(listOf("shared:folder:notes")) }
        settle()
        assertTrue(top("folder:notes") < top(KEY))
    }

    @Test
    fun aFolderOfItsOwnComesBeforeAProjectThatIsKnownOnlyByItsName() = runTest {
        val notes = FakeMachine.project("n", "notes", "/work/notes", sharedKey = "folder:notes")
        added("laptop" to listOf(atlas, notes), "office" to emptyList()) {
            answers("projects.places") {
                places(before = listOf(folder("/home/notes"), folder("/home/atlas")))
            }
        }
        tag("ready-project-folder:notes").assertDoesNotExist()
        for (row in listOf("folder-/home/notes", "folder-/home/atlas", "project-$KEY")) {
            tag("ready-$row").assertExists()
        }
    }

    @Test
    fun theFirstFolderStillHidesTheBarAfterSettingSetupAside() = runTest {
        compose.runOnIdle { app.start.reopen() }
        awaitTag("start-later")
        tap("start-later")
        awaitTag("places")
        added("office" to emptyList())
        pressIn("ready-another-folder")
        tag("find").assertExists()
        tag("places").assertDoesNotExist()
        press("back")
        tag("ready-title").assertExists()
        press("ready-done")
        tag("places").assertIsDisplayed()
    }

    @Test
    fun anotherFolderIsChosenOnThePageThatAddsProjectsAndComesBack() = runTest {
        added()
        pressIn("ready-another-folder")
        tag("find").assertExists()
        press("back")
        tag("ready-title").assertExists()
    }

    @Test
    fun theFirstComputerShowsHowMuchAgentsMayDoAndChangesIt() = runTest {
        val office = added("office" to listOf(fullAccess))
        tag("ready-permissions").performScrollTo().assertTextContains("Full access")
        pressIn("ready-permissions")
        press("mode-ask")
        assertEquals(
            buildJsonObject { put("defaultPermissionMode", "ask") },
            office.params("settings.update").single(),
        )
        tag("mode-ask").assertDoesNotExist()
    }

    @Test
    fun aLaterComputerSaysNothingAboutPermissions() = runTest {
        added("laptop" to listOf(fullAccess), "office" to listOf(fullAccess))
        tag("ready-title").assertExists()
        compose.onNodeWithText("Permissions").assertDoesNotExist()
    }

    @Test
    fun theSwitchAsksForNoticesAndThenForWhatTheyNeed() = runTest {
        notifications(off)
        added()
        tag("ready-background").assertDoesNotExist()
        pressIn("ready-notices")
        assertEquals(
            listOf(Manifest.permission.POST_NOTIFICATIONS),
            shadowOf(compose.activity).lastRequestedPermission.requestedPermissions.toList(),
        )
        notifications(off.copy(allowed = true, granted = true))
        tag("ready-notices").assertIsOn()
        tag("ready-background").assertExists()
        pressIn("ready-notices")
        assertEquals(
            Settings.ACTION_APP_NOTIFICATION_SETTINGS,
            shadowOf(app).nextStartedActivity.action,
        )
        notifications(off.copy(allowed = true, granted = true, exempt = true))
        tag("ready-background").assertDoesNotExist()
        compose.onNodeWithText("sleep", substring = true).assertDoesNotExist()
        notifications(NotificationState(true, true, false, true, false, "samsung"))
        compose.onNodeWithText("sleep", substring = true).assertExists()
    }

    @Test
    fun thePageIsGoneWithItsConnection() = runTest {
        added()
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(emptyList())
        shell.load()
        settle()
        tag("computer-ready").assertDoesNotExist()
    }
}
