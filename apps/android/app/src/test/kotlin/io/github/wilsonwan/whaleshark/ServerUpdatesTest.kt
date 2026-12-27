package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.setup.UpdateStage
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

internal fun ShellFixture.connectionPicture(name: String) {
    val folder = File("build/connection-pictures").apply { mkdirs() }
    val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
    folder.resolve("$name.png").outputStream().use {
        assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
    }
}

private val older = UpdateStage.Older(asks = false)

class ServerUpdatesTest : ShellFixture() {
    private fun text(value: String) = compose.onNodeWithText(value)

    private fun session(id: String, title: String, state: String, vararg background: String) =
        FakeMachine.session(id).let { session ->
            val data = session.getValue("data").jsonObject
            val changed =
                mapOf("title" to title, "state" to state).mapValues {
                    JsonPrimitive(it.value)
                }
            JsonObject(
                session +
                    ("data" to JsonObject(data + changed + ("background" to runs(*background))))
            )
        }

    private fun runs(vararg kinds: String) =
        JsonArray(
            kinds.mapIndexed { index, kind ->
                buildJsonObject {
                    put("id", "b$index")
                    put("kind", kind)
                    put("text", "Review")
                    put("since", 1)
                    put("canStop", true)
                }
            }
        )

    private fun data(title: String, state: SessionState, vararg kinds: BackgroundKind) =
        EntityData.Session(
            "p",
            "fake",
            title,
            state,
            1,
            1,
            null,
            null,
            null,
            background = kinds.map { SessionBackground("b", it, "Review", 1, null, true, null) },
        )

    private fun working(vararg titles: String) = titles.map { data(it, SessionState.WORKING) }

    private suspend fun TestScope.office(
        vararg entities: JsonObject,
        features: List<String> = emptyList(),
    ): ScriptedUpdates {
        val panel = ScriptedPanel()
        app.panels["m"] = panel
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()) + entities)
        machine = fake
        fake.features = fake.features + features
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        return panel.updates
    }

    private lateinit var machine: FakeMachine

    private fun computers(vararg names: String): List<ScriptedUpdates> {
        val panels = names.map { name -> ScriptedPanel().also { app.panels[name] = it } }
        val entries = names.map {
            MachineEntry(it, it, "sam", listOf(Address("$it.example", 22)))
        }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        val current = shell
        runBlocking { current.load() }
        awaitTag("search")
        return panels.map { it.updates }
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun aRefusedReplacementOffersRetryAlongsideTheWaitingControls() = runTest {
        val updates = office()
        val reason = "The program folder cannot be used."
        updates.stage.value =
            UpdateStage.Waiting(true, false, automatic = true, problem = reason, canRetry = true)
        openSettings("connections")
        text(reason).assertIsDisplayed()
        tag("server-now-m").assertIsDisplayed()
        tag("server-cancel-m").assertIsDisplayed()
        connectionPicture("replacement")
        tag("server-update-m").assertTextEquals("Try again").performClick()
        assertEquals(listOf("update"), updates.calls)
    }

    @Test
    fun theRowTellsEachStateAndOnePressStartsIt() = runTest {
        val updates = office()
        openSettings("connections")
        tag("server-update-m").assertDoesNotExist()
        updates.stage.value = older
        text("The server is older").assertExists()
        tag("server-update-m")
            .assertTextEquals("Update")
            .assertContentDescriptionEquals("office")
            .performClick()
        tag("server-update-question").assertDoesNotExist()
        assertEquals(listOf("update"), updates.calls)
        updates.stage.value = UpdateStage.Updating(false, UpdateStage.Phase.PREPARING)
        text("Getting ready…").assertExists()
        updates.stage.value = UpdateStage.Waiting(false, false, automatic = true)
        text("Waits for a quiet moment").assertExists()
        updates.stage.value = UpdateStage.Waiting(busy = true, keepOpen = false)
        text("Waits for work to finish").assertExists()
        text("Keep the app open.").assertDoesNotExist()
        tag("server-update-m").assertDoesNotExist()
        tap("server-cancel-m")
        assertEquals("cancel", updates.calls.last())
        updates.stage.value = UpdateStage.Updating(keepOpen = false)
        text("Installing…").assertExists()
        tag("server-now-m").assertDoesNotExist()
        tag("server-cancel-m").assertDoesNotExist()
        updates.stage.value = UpdateStage.Updating(true, UpdateStage.Phase.RESTARTING)
        text("Starting again…").assertExists()
        text("Keep the app open.").assertExists()
        updates.stage.value = UpdateStage.Failed("There was no room.", asks = false)
        text("The update did not work").assertExists()
        text("There was no room.").assertDoesNotExist()
        tag("server-update-m").assertTextEquals("Try again").performClick()
        assertEquals("update", updates.calls.last())
        updates.stage.value = UpdateStage.None
        text("The update did not work").assertDoesNotExist()
        tag("server-update-m").assertDoesNotExist()
    }

    private val doing =
        setOf(
            "server-update-m",
            "server-update-all",
            "server-now-m",
            "server-cancel-m",
            "server-offer-m",
            "fix-m",
        )

    @Test
    fun theSideMenuOnlyTellsTheStateAndLeadsToThePage() = runTest {
        val updates = office(session("a", "Paint the shed", "needs-you"))
        tap("side-sheet-open")
        val lines =
            listOf(
                older to "Update available",
                UpdateStage.Waiting(busy = true, keepOpen = true) to "“Paint the shed” needs you",
                UpdateStage.Updating(keepOpen = true) to "Installing…",
                UpdateStage.Failed("There was no room.", asks = false) to "Update did not work",
            )
        for ((stage, line) in lines) {
            updates.stage.value = stage
            tag("menu-connections").assert(hasText("office · $line"))
            text("Keep the app open.").assertDoesNotExist()
            for (name in doing) tag(name).assertDoesNotExist()
        }
        updates.stage.value = older
        tap("menu-connections")
        tap("open-m")
        tag("connection").assertExists()
        tag("server-update-m").assertIsDisplayed().performClick()
        assertEquals(listOf("update"), updates.calls)
    }

    @Test
    fun aReplacementClosesTheQuestionAboutTheEarlierUpdate() = runTest {
        val updates = office(session("a", "Paint the shed", "working"))
        updates.stage.value = UpdateStage.Waiting(true, false, updateId = "aaaaaaaaaaaa")
        openSettings("connections")
        tap("server-now-m")
        tag("server-update-question").assertExists()
        updates.stage.value = UpdateStage.Waiting(true, false, updateId = "bbbbbbbbbbbb")
        flush()
        tag("server-update-question").assertDoesNotExist()
        assertTrue(updates.calls.isEmpty())
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun updateNowAsksOnlyWhileSomethingRunsAndNamesIt() = runTest {
        val updates =
            office(
                session("a", "Paint the shed", "working"),
                session("b", "Sort the seeds", "idle"),
            )
        updates.stage.value = UpdateStage.Waiting(busy = true, keepOpen = false)
        openSettings("connections")
        text("Waits for 1 agent to finish").assertExists()
        assertEquals("Waits for 2 agents to finish", waitingWords(working("a", "b")))
        connectionPicture("wait")
        val problem = "Other work was running when you tried to update. Try again once it finishes."
        updates.stage.value = UpdateStage.Waiting(true, false, problem = problem)
        text(problem).assertIsDisplayed()
        text("Waits for 1 agent to finish").assertIsDisplayed()
        tag("server-cancel-m").assertIsDisplayed()
        connectionPicture("refused")
        tap("server-now-m")
        tag("server-update-question")
            .assertTextEquals("This stops the work in “Paint the shed” on office.")
        tap("server-update-keep")
        assertTrue(updates.calls.isEmpty())
        tap("server-now-m")
        machine.change(session("b", "Sort the seeds", "working"))
        flush()
        tap("server-update-anyway")
        assertEquals(listOf("interrupt [a]"), updates.calls)
        tap("server-now-m")
        tag("server-update-question").assertTextContains("“Sort the seeds”", substring = true)
        tap("server-update-anyway")
        assertEquals(listOf("interrupt [a]", "interrupt [a, b]"), updates.calls)
        updates.busy = false
        tap("server-now-m")
        tag("server-update-question").assertDoesNotExist()
        assertEquals(listOf("interrupt [a]", "interrupt [a, b]", "now"), updates.calls)
    }

    @Test
    fun resumableTurnsAreCountedAndNamed() = runTest {
        val updates =
            office(session("a", "Paint the shed", "working"), features = listOf(SESSIONS_GO_ON))
        updates.stage.value = UpdateStage.Waiting(busy = false, keepOpen = false)
        tap("side-sheet-open")
        tag("menu-connections").assert(hasText("office · Waits for 1 agent to finish"))
        tap("menu-connections")
        tap("open-m")
        text("Waits for 1 agent to finish").assertExists()
        tap("server-now-m")
        tag("server-update-question")
            .assertTextEquals("This stops the work in “Paint the shed” on office.")
    }

    @Test
    fun aWaitingUpdateSaysWhichSessionNeedsThePerson() = runTest {
        val updates = office(session("a", "Paint the shed", "needs-you"))
        updates.stage.value = UpdateStage.Waiting(busy = true, keepOpen = false)
        openSettings("connections")
        text("“Paint the shed” needs you").assertExists()
        assertEquals(
            "2 sessions need you",
            waitingWords(listOf("one", "two").map { data(it, SessionState.NEEDS_YOU) }),
        )
    }

    @Test
    fun aWaitingUpdateNamesWhatRunsInTheBackgroundAndWhatUpdateNowEnds() = runTest {
        val updates = office(session("a", "Paint the shed", "done", "subagent"))
        updates.stage.value = UpdateStage.Waiting(busy = true, keepOpen = false)
        openSettings("connections")
        text("Waits for a subagent in “Paint the shed”").assertExists()
        tap("server-now-m")
        tag("server-update-question")
            .assertTextEquals("This stops a subagent in “Paint the shed” on office.")
        val command = BackgroundKind.COMMAND
        val subagent = BackgroundKind.SUBAGENT
        val commands = data("a", SessionState.DONE, command, command)
        val mixed = data("b", SessionState.DONE, command, subagent)
        assertEquals("Waits for 2 commands in “a”", waitingWords(listOf(commands)))
        assertEquals("Waits for 2 background tasks in “b”", waitingWords(listOf(mixed)))
        assertEquals(
            "Waits for background work in 2 sessions",
            waitingWords(listOf(commands, mixed)),
        )
        assertEquals(
            "Waits for 1 agent to finish",
            waitingWords(listOf(commands) + working("c")),
        )
    }

    @Test
    fun whatAnUpdateStopsIsNamedUpToThree() {
        assertEquals(
            "This stops what runs on office now, such as a command in a terminal.",
            whatStops("office", emptyList()),
        )
        assertEquals(
            "This stops the work in “a” and “b” on office.",
            whatStops("office", working("a", "b")),
        )
        assertEquals(
            "This stops the work in “a”, “b”, “c” and 2 more on office.",
            whatStops("office", working("a", "b", "c", "d", "e")),
        )
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun updateAllStartsEveryOlderServerAndOneFailureStopsNoOther() {
        val (forge, kiln, lamp, shelf) = computers("forge", "kiln", "lamp", "shelf", "hub")
        openSettings("connections")
        forge.stage.value = older
        connectionPicture("single")
        tag("server-update-all").assertDoesNotExist()
        fun top() = tag("open-forge").fetchSemanticsNode().boundsInRoot.top.toInt()
        val before = top()
        kiln.stage.value = older
        lamp.stage.value = UpdateStage.Older(asks = true)
        text("2 older servers").assertExists()
        assertEquals(before, top())
        connectionPicture("all")
        tap("server-update-all")
        assertEquals(listOf("update"), forge.calls)
        assertEquals(listOf("update"), kiln.calls)
        assertTrue(lamp.calls.isEmpty())
        assertTrue(shelf.calls.isEmpty())
        forge.stage.value = UpdateStage.Updating(false, UpdateStage.Phase.PREPARING)
        kiln.stage.value = UpdateStage.Waiting(false, false)
        lamp.stage.value = UpdateStage.Updating(false)
        shelf.stage.value = UpdateStage.Updating(false, UpdateStage.Phase.RESTARTING)
        text("Getting ready…").assertExists()
        text("Waits for work to finish").assertExists()
        text("Installing…").assertExists()
        text("Starting again…").assertExists()
        connectionPicture("steps")
        lamp.stage.value = UpdateStage.None
        shelf.stage.value = UpdateStage.None
        forge.stage.value = UpdateStage.Failed("There was no room.", asks = false)
        kiln.stage.value = UpdateStage.Updating(keepOpen = false)
        tag("server-update-all").assertDoesNotExist()
        assertEquals(before, top())
        text("The update did not work").assertExists()
        text("Installing…").assertExists()
    }

    @Test
    fun thePageOfAComputerHasTheUpdateAndTheSwitchForThatComputer() = runTest {
        val updates =
            office(
                FakeMachine.settings(
                    "updateByItself" to JsonPrimitive(true),
                    "onlyHere" to JsonArray(emptyList()),
                )
            )
        updates.stage.value = older
        openConnection()
        flush()
        tag("server-update-section").assertExists()
        tap("server-update-m")
        assertEquals(listOf("update"), updates.calls)
        updates.stage.value = UpdateStage.Failed("There was no room.", asks = false)
        text("There was no room.").assertExists()
        tag("update-by-itself").performScrollTo().assertIsOn().performClick()
        flush()
        assertEquals(
            buildJsonObject {
                put("updateByItself", false)
                put("scope", "here")
            },
            machine.params("settings.update").single(),
        )
        tag("update-by-itself").assertIsOff()
    }

    @Test
    fun aServerWithoutTheSettingHasNoSwitch() = runTest {
        office(FakeMachine.settings())
        openConnection()
        flush()
        tag("update-by-itself").assertDoesNotExist()
        tag("identify").assertExists()
    }

    @Test
    fun theSettingIsAmongThoseThatAreTheSameEverywhere() = runTest {
        office(
            FakeMachine.settings(
                "updateByItself" to JsonPrimitive(true),
                "onlyHere" to JsonArray(emptyList()),
            )
        )
        openSettings("new-sessions")
        flush()
        tag("update-by-itself").performScrollTo().assertIsOn().performClick()
        flush()
        assertEquals(
            JsonPrimitive(false),
            machine.params("settings.update").single()["updateByItself"],
        )
    }

    @Test
    fun aPageThatNeedsANewerServerUpdatesItAndGoesOnByItself() = runTest {
        val updates = office()
        updates.stage.value = older
        openSettings("worktrees")
        flush()
        text("The server on office is too old to change these settings here.").assertExists()
        text("The server is older").assertDoesNotExist()
        tap("server-update-m")
        assertEquals(listOf("update"), updates.calls)
        updates.stage.value = UpdateStage.Updating(keepOpen = false)
        text("Installing…").assertExists()
        updates.stage.value = UpdateStage.None
        machine.change(FakeMachine.settings())
        flush()
        tag("server-update-section").assertDoesNotExist()
        tag("worktree-sweep").assertExists()
    }
}
