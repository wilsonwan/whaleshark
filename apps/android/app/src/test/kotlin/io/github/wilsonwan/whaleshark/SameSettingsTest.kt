package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.PROJECT_PLACES
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ON_FORGE = "server-00000000-0000-4000-8000-00000000000f-00000000"
private const val ON_KILN = "server-00000000-0000-4000-8000-00000000000a-00000000"

class SameSettingsTest : ShellFixture() {
    private fun TestScope.computer(vararg settings: Pair<String, JsonElement>) =
        FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.settings("onlyHere" to JsonArray(emptyList()), *settings),
                ),
            )
            .apply { keepsSettings() }

    /** Saves a connection to each of [computers], by its name in small letters. */
    private suspend fun TestScope.open(vararg computers: Pair<String, FakeMachine>) {
        val fakes = computers.toMap()
        for (fake in fakes.values) fake.connect()
        app.sessions = { connection, project ->
            MachineSessions(
                fakes.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                machineId = connection.entry.id,
                drafts = app.drafts,
                clock = testScheduler.timeSource,
            )
        }
        val entries =
            fakes.keys.map { id ->
                MachineEntry(
                    id,
                    id.replaceFirstChar(Char::uppercase),
                    "sam",
                    listOf(Address("$id.example", 22)),
                )
            }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        val current = shell
        runBlocking { current.load() }
        awaitTag("search")
        flush()
    }

    /** What a row holds is part of the row for a screen reader. */
    private fun inStep() = compose.onNodeWithTag("in-step-forge", useUnmergedTree = true)

    private fun FakeMachine.updates() =
        calls.filter { it.method == "settings.update" }.map { it.params.jsonObject }

    private fun change(vararg values: Pair<String, Any>) =
        JsonObject(
            values.associate { (name, value) ->
                name to if (value is Boolean) JsonPrimitive(value) else JsonPrimitive("$value")
            }
        )

    @Test
    fun onlyTheChosenComputerThatOffersAgentUpdatesGetsTheSetting() = runTest {
        val agents = buildJsonObject {
            putJsonArray("agents") {
                for (id in listOf("first", "second")) add(
                    setupAgents("outdated", unattended = true, id = id)
                        .getValue("agents")
                        .jsonArray
                        .single()
                )
            }
        }
        val forge = computer("updateAgents" to JsonPrimitive(false))
        val kiln = computer("updateAgents" to JsonPrimitive(false))
        forge.agents = agents
        kiln.agents = agents
        kiln.features += "agent-updates"
        open("forge" to forge, "kiln" to kiln)
        openSettings("agents")
        flush()
        tap("choose-connection")
        tap("connection-forge")
        flush()
        loaded("agent-first")
        tag("agents-update-all").assertDoesNotExist()
        tag("update-agents").assertDoesNotExist()
        tap("choose-connection")
        tap("connection-kiln")
        flush()
        loaded("agents-update-all")
        tag("update-agents").assertIsOff().performClick()
        flush()
        assertEquals(listOf(change("updateAgents" to true)), kiln.updates())
        tap("agents-update-all")
        flush()
        assertEquals(
            listOf("first", "second").map { change("agent" to it, "action" to "install") },
            kiln.params("agents.setupStart"),
        )
        assertTrue(forge.params("agents.setupStart").isEmpty())
        assertTrue(forge.updates().isEmpty())
    }

    @Test
    fun aSettingForAllComputersLeavesTheOneWithItsOwn() = runTest {
        val forge = computer("promptSuggestions" to JsonPrimitive(true))
        val kiln =
            computer(
                "continueAfterLimit" to JsonPrimitive(true),
                "onlyHere" to buildJsonArray { add("continueAfterLimit") },
            )
        open("forge" to forge, "kiln" to kiln)
        openSettings("new-sessions")
        flush()
        tag("choose-connection").assertContentDescriptionEquals("Connection: All computers")
        tag("keep-awake").assertDoesNotExist()
        tag("default-mode").assertDoesNotExist()
        tag("of-each-computer").assertExists()
        tag("apart-continueAfterLimit").assertTextEquals("Only on Kiln: On")
        tag("continue-after-limit").performScrollTo().assertIsOff().performClick()
        flush()
        val wanted = change("continueAfterLimit" to true, "scope" to "everywhere")
        assertEquals(listOf(wanted), forge.updates())
        assertEquals(emptyList<Any>(), kiln.updates())
        tag("prompt-suggestions").performScrollTo().performClick()
        flush()
        val off = change("promptSuggestions" to false, "scope" to "everywhere")
        assertEquals(off, forge.updates().last())
        assertEquals(listOf(off), kiln.updates())
    }

    @Test
    fun branchNamesAreFixedSemanticOrCustom() = runTest {
        val forge = computer()
        open("forge" to forge)
        openSettings("worktrees")
        flush()
        tag("branch-naming").assert(hasText("Fixed"))
        tag("branch-prefix").performScrollTo().assert(hasText("whaleshark/"))
        tap("branch-naming")
        tag("naming-prefix").assert(hasText("Fixed"))
        tag("naming-custom").assert(hasText("Custom"))
        tag("naming-semantic").assert(hasText("Semantic")).performClick()
        flush()
        assertEquals("semantic", forge.updates().last()["branchNaming"]?.jsonPrimitive?.content)
        tag("branch-prefix").assertDoesNotExist()
    }

    @Test
    fun theFolderForProjectsIsChosenForEachComputer() = runTest {
        val forge = computer()
        forge.features = forge.features + PROJECT_PLACES
        forge.folders[null] = folderResult("/srv/work")
        val kiln = computer()
        open("forge" to forge, "kiln" to kiln)
        openSettings("new-sessions")
        flush()
        tag("projects-folder").assertDoesNotExist()
        tap("choose-connection")
        tap("connection-kiln")
        flush()
        tag("projects-folder").assertDoesNotExist()
        tap("choose-connection")
        tap("connection-forge")
        flush()
        tag("working-messages").assert(hasText("Applies to all computers"))
        tag("projects-folder").performScrollTo().assert(hasText("~/projects"))
        tap("projects-folder")
        flush()
        tag("projects-folder-usual").assertDoesNotExist()
        tap("place-use")
        flush()
        assertEquals(change("projectsFolder" to "/srv/work"), forge.updates().single())
        tag("projects-folder").assert(hasText("/srv/work"))
        tap("projects-folder")
        flush()
        tap("projects-folder-usual")
        flush()
        assertEquals(JsonObject(mapOf("projectsFolder" to JsonNull)), forge.updates().last())
        assertTrue(kiln.updates().isEmpty())
    }

    @Test
    fun aSettingForOneComputerSaysSoAndGoesBackToTheSharedValue() = runTest {
        val forge = computer()
        val kiln = computer()
        kiln.sharedValues = change("branchPrefix" to "ws/")
        open("forge" to forge, "kiln" to kiln)
        openSettings("worktrees")
        flush()
        tag("worktree-folder").assertDoesNotExist()
        tap("choose-connection")
        tap("connection-kiln")
        flush()
        tag("worktree-folder").assertExists()
        tag("only-here-branchPrefix").assertDoesNotExist()
        tag("branch-prefix").performScrollTo().performTextReplacement("kiln/")
        tag("branch-prefix-save").performScrollTo().performClick()
        flush()
        assertEquals(
            listOf(change("branchPrefix" to "kiln/", "scope" to "here")),
            kiln.updates(),
        )
        assertEquals(emptyList<Any>(), forge.updates())
        tag("only-here-branchPrefix").performScrollTo().assertExists()
        tag("follow-branchPrefix").performScrollTo().performClick()
        flush()
        tag("only-here-branchPrefix").assertDoesNotExist()
        tag("branch-prefix").assert(hasText("ws/"))
        tap("choose-connection")
        tap("connection-all")
        flush()
        tag("choose-connection").assertContentDescriptionEquals("Connection: All computers")
    }

    @Test
    fun theOnlyComputerChangesTheValueOfAll() = runTest {
        val forge = computer()
        open("forge" to forge)
        openSettings("new-sessions")
        flush()
        tag("choose-connection").assertDoesNotExist()
        tag("keep-awake").performScrollTo().performClick()
        flush()
        tag("prompt-suggestions").performScrollTo().performClick()
        flush()
        assertEquals(
            listOf(
                change("keepAwake" to false),
                change("promptSuggestions" to false, "scope" to "everywhere"),
            ),
            forge.updates(),
        )
    }

    @Test
    fun anOlderServerGetsNoScopeAndItsRowSaysWhatToDo() = runTest {
        val old =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.settings()))
        open("forge" to old)
        openSettings("new-sessions")
        flush()
        tag("prompt-suggestions").performScrollTo().performClick()
        flush()
        assertEquals(listOf(change("promptSuggestions" to false)), old.updates())
        systemBack()
        tag("settings-connections").performScrollTo().performClick()
        flush()
        inStep().assertTextEquals("Settings are not shared, because the server there is too old.")
    }

    @Test
    fun aRowSaysNothingWhenAllIsWellAndTheConnectionsOwnPageDoes() = runTest {
        open("forge" to computer())
        openSettings("connections")
        flush()
        inStep().assertDoesNotExist()
        tap("open-forge")
        flush()
        inStep().assertTextEquals("Settings are the same here and there")
        systemBack()
        tag("same-settings").performScrollTo().assertIsOn().performClick()
        assertFalse(app.shared.sharing.value)
        inStep().assertDoesNotExist()
    }

    @Test
    fun aThemeOfAnotherDeviceShowsAndUndoBringsTheOwnOneBack() = runTest {
        val forge = computer()
        forge.savedSettings.keep("theme", JsonPrimitive("dark"), 1000)
        compose.runOnIdle {
            app.shared.moveEarlier("test") {
                this[Settings.theme] = "light"
            }
        }
        assertEquals(Theme.LIGHT, app.phone.theme)
        open("forge" to forge)
        assertEquals(Theme.DARK, app.phone.theme)
        tag("settings-joined").assertExists()
        tap("settings-joined-undo")
        flush()
        tag("settings-joined").assertDoesNotExist()
        assertEquals(Theme.LIGHT, app.phone.theme)
        assertFalse(app.shared.sharing.value)
    }

    @Test
    fun aComputerWithOtherSettingsIsNamedOnceAndUndoLetsItKeepItsOwn() = runTest {
        val forge = computer("branchPrefix" to JsonPrimitive("forge/"))
        val kiln = computer("branchPrefix" to JsonPrimitive("kiln/"))
        val name = "server.branchPrefix"
        forge.savedSettings.keep(name, JsonPrimitive("forge/"), 2000, by = ON_FORGE)
        kiln.savedSettings.keep(name, JsonPrimitive("kiln/"), 1000, by = ON_KILN)
        open("forge" to forge, "kiln" to kiln)
        tag("settings-met").assertExists()
        compose
            .onNodeWithText(
                "They differed in: fixed word of branch names. Undo lets Kiln keep its own."
            )
            .assertExists()
        tap("settings-met-undo")
        flush()
        assertEquals(
            listOf(change("branchPrefix" to "kiln/", "scope" to "here")),
            kiln.updates(),
        )
        tag("settings-met").assertDoesNotExist()
    }

    @Test
    fun theModelsOfOneComputerCanBeItsOwn() = runTest {
        val preferences = buildJsonObject {
            putJsonObject("fake") { putJsonArray("hidden") { add("b") } }
        }
        val forge = computer("agentPreferences" to preferences)
        open("forge" to forge, "kiln" to computer())
        openSettings("agents")
        flush()
        if (compose.onAllNodesWithTag("choose-connection").fetchSemanticsNodes().isNotEmpty()) {
            tap("choose-connection")
            tap("connection-forge")
            flush()
        }
        loaded("agent-fake")
        tap("agent-fake")
        flush()
        tag("keep-models").performClick()
        flush()
        assertEquals(JsonPrimitive("here"), forge.updates().single()["scope"])
        assertEquals(preferences, forge.updates().single()["agentPreferences"])
        tag("only-here-models").assertExists()
        tap("follow-models")
        flush()
        tag("shared-models").assertExists()
    }
}
