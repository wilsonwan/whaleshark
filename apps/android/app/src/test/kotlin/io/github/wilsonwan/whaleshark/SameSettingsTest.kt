package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.PROJECT_PLACES
import io.github.wilsonwan.whaleshark.protocol.SESSION_TITLE_INSTRUCTIONS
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

    private fun shells(installed: Boolean = false, choice: String = "auto") =
        arrayOf(
            "windowsShell" to JsonPrimitive(choice),
            "windowsShells" to
                buildJsonObject {
                    put("pwsh", "C:\\Program Files\\PowerShell\\7\\pwsh.exe")
                    put("powershell", JsonNull)
                    put(
                        "git-bash",
                        if (installed) JsonPrimitive("D:\\Git\\bin\\bash.exe") else JsonNull,
                    )
                    put("effective", if (installed && choice == "git-bash") choice else "pwsh")
                },
        )

    @Test
    fun shellIsChosenOnlyForTheWindowsComputerAndFollowsItsUpdates() = runTest {
        val forge = computer(*shells()).apply { features += "windows-shell" }
        val old = computer(*shells())
        val linux = computer()
        val mac = computer()
        open("forge" to forge, "old" to old, "linux" to linux, "mac" to mac)
        openSettings("new-sessions")
        flush()
        tag("windows-shell").assertDoesNotExist()
        for (id in listOf("old", "linux", "mac", "forge")) {
            tag("choose-connection").performScrollTo().performClick()
            tap("connection-$id")
            flush()
            if (id != "forge") tag("windows-shell").assertDoesNotExist()
        }
        tag("windows-shell").performScrollTo().performClick()
        tag("windows-shell-git-bash").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithText("Install Git for Windows", substring = true).assertExists()
        tap("windows-shell-pwsh")
        flush()
        assertEquals(listOf(change("windowsShell" to "pwsh")), forge.updates())
        tag("check-windows-shells").performScrollTo().performClick()
        flush()
        assertEquals(listOf(JsonObject(emptyMap())), forge.params("settings.checkWindowsShells"))
        forge.change(
            FakeMachine.settings("onlyHere" to JsonArray(emptyList()), *shells(true, "pwsh"))
        )
        flush()
        tag("windows-shell").performScrollTo().performClick()
        tag("windows-shell-git-bash").performScrollTo().assertIsEnabled().performClick()
        flush()
        assertEquals(change("windowsShell" to "git-bash"), forge.updates().last())
        for (other in listOf(old, linux, mac)) {
            assertTrue(other.updates().isEmpty())
            assertTrue(other.params("settings.checkWindowsShells").isEmpty())
        }
    }

    @Test
    fun oneComputerReportsAFallbackAndKeepsTheConfirmedShellOnFailure() = runTest {
        val forge = computer(*shells(true)).apply { features += "windows-shell" }
        open("forge" to forge)
        openSettings("new-sessions")
        flush()
        tag("windows-shell").assert(hasText("Automatic"))
        forge.change(FakeMachine.settings(*shells(choice = "git-bash")))
        flush()
        compose
            .onNodeWithText("Git Bash is no longer installed. Using Automatic (PowerShell 7).")
            .performScrollTo()
            .assertExists()
        forge.failNext("settings.update", "failed", "Try later.")
        tag("windows-shell").performScrollTo().performClick()
        tap("windows-shell-auto")
        flush()
        tag("windows-shell").assert(hasText("Git Bash"))
        assertEquals(change("windowsShell" to "auto"), forge.updates().last())
        forge.change(FakeMachine.settings(*shells()))
        flush()
        tag("windows-shell").assert(hasText("Automatic"))
    }

    @Test
    fun checkAgainInPrivateAcpSettingsOnlyRefreshesThatComputer() = runTest {
        val moon =
            computer(
                "agentPreferences" to buildJsonObject {},
                "onlyHere" to buildJsonArray { add("agentPreferences") },
            )
        moon.features += "custom-acp"
        moon.agents =
            catalogue(
                capable("acp123", "models").changed {
                    putJsonObject("acp") { putJsonArray("auth") {} }
                }
            )
        moon.models["acp123"] = fullList
        val forge = computer()
        open("forge" to forge, "moon" to moon)
        openSettings("agents")
        flush()
        tap("agent-acp123")
        flush()
        tag("agent-page-check").assertDoesNotExist()
        tag("agent-page-list").performScrollToNode(hasTestTag("acp-check"))
        tag("acp-check").assertIsDisplayed()
        tag("agent-page-list").performScrollToNode(hasTestTag("edit-models-moon"))
        tap("edit-models-moon")
        flush()
        val other = forge.params("agents.models").size
        tap("agent-page-check")
        flush()
        assertEquals(JsonPrimitive("now"), moon.params("agents.models").last()["refresh"])
        assertEquals(other, forge.params("agents.models").size)
    }

    @Test
    fun reconnectingDoesNotReopenAddOverAnotherDetail() = runTest {
        val moon = computer()
        moon.features += "custom-acp"
        moon.answers("agents.acp") { buildJsonObject { putJsonArray("entries") {} } }
        open("forge" to computer(), "moon" to moon)
        openSettings("agents")
        flush()
        tap("add-agent")
        flush()
        tag("acp-own").assertExists()
        moon.drop()
        flush()
        compose.onNodeWithText("Reconnect to Moon to add an agent.").assertExists()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        flush()
        tap("agent-fake")
        flush()
        tag("agent-page").assertExists()
        moon.connect()
        flush()
        tag("agent-page").assertExists()
        tag("acp-own").assertDoesNotExist()
        flush()
        tag("agent-page").assertExists()
        tag("acp-own").assertDoesNotExist()
    }

    @Test
    fun addOnlyOnTheChosenComputer() = runTest {
        val first = computer()
        val second = computer()
        val old = computer()
        for (fake in listOf(first, second)) {
            fake.features += "custom-acp"
            fake.answers("agents.acp") { buildJsonObject { putJsonArray("entries") {} } }
        }
        open("forge" to first, "moon" to second, "kiln" to old)
        first.drop()
        second.drop()
        flush()
        openSettings("agents")
        flush()
        tag("add-agent").assertDoesNotExist()
        assertTrue(old.params("agents.acp").isEmpty())
        first.connect()
        second.connect()
        flush()
        tap("add-agent")
        flush()
        tag("acp-computer-kiln").assertDoesNotExist()
        tap("acp-computer-moon")
        flush()
        tap("acp-own")
        tag("acp-name").performTextInput("Fern")
        tag("acp-command").performTextInput("fern")
        tag("acp-review").performScrollTo().performClick()
        compose.onNodeWithText("It runs as you on Moon.", substring = true).assertExists()
        tap("acp-confirm")
        flush()
        assertTrue(old.params("agents.acp").isEmpty())
        assertTrue(first.params("agents.acp").none { it["action"] == JsonPrimitive("add") })
        assertEquals(JsonPrimitive("add"), second.params("agents.acp").last()["action"])
    }

    private fun FakeMachine.updates() =
        calls.filter { it.method == "settings.update" }.map { it.params.jsonObject }

    private fun change(vararg values: Pair<String, Any>) =
        JsonObject(
            values.associate { (name, value) ->
                name to if (value is Boolean) JsonPrimitive(value) else JsonPrimitive("$value")
            }
        )

    @Test
    @org.robolectric.annotation.Config(
        qualifiers = "w412dp-h890dp-mdpi",
        shadows = [org.robolectric.shadows.ShadowNativeHardwareRenderer::class],
    )
    fun fiveComputers() = runTest {
        val hosts =
            listOf("forge", "moon", "kiln", "desk", "lake").mapIndexed { i, name ->
                name to
                    computer(
                            "updateAgents" to JsonPrimitive(i < 3),
                            "agentPreferences" to buildJsonObject {},
                        )
                        .apply {
                            features += "agent-updates"
                            agents = buildJsonObject {
                                putJsonArray("agents") {
                                    for ((id, state) in
                                        listOf(
                                            "codex" to "ready",
                                            "claude" to if (i == 1) "signed-out" else "ready",
                                            "gemini" to if (i < 2) "missing" else "ready",
                                            "opencode" to if (i < 3) "outdated" else "ready",
                                        )) add(
                                        setupAgents(state, unattended = true, id = id)["agents"]!!
                                            .jsonArray
                                            .single()
                                            .jsonObject
                                            .changed {
                                                put("name", id.replaceFirstChar(Char::uppercase))
                                                put("message", JsonNull)
                                            }
                                    )
                                }
                            }
                        }
            }
        open(*hosts.toTypedArray())
        openSettings("agents")
        flush()
        loaded("agent-gemini")
        fun picture(name: String) {
            val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
            java.io.File("build/$name.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        tag("choose-connection").assertDoesNotExist()
        for (text in
            listOf(
                "Ready on 5 computers",
                "Signed out on Moon",
                "Update on 3",
                "Not installed on 2",
                "On for 3 of 5",
            )) compose.onNodeWithText(text).assertExists()
        picture("agents")
        tag("update-agents").assertIsOff().performClick()
        flush()
        for ((i, host) in hosts.withIndex()) assertEquals(
            if (i < 3) emptyList() else listOf(change("updateAgents" to true)),
            host.second.updates(),
        )
        tag("update-agents").assertIsOn()
        val gate = hosts.first().second.hold("agents.list")
        tap("agents-refresh")
        flush()
        compose.onNodeWithText("Ready on 5 computers").assertExists()
        gate.complete(Unit)
        flush()
        tap("agent-gemini")
        flush()
        loaded("agent-page")
        picture("detail")
        tag("agent-on").assertIsOn().performClick()
        flush()
        for ((_, fake) in hosts) {
            val write = fake.updates().last()
            assertEquals(JsonPrimitive("everywhere"), write["scope"])
            assertEquals(
                JsonPrimitive(true),
                write["agentPreferences"]!!.jsonObject["gemini"]!!.jsonObject["off"],
            )
        }
        tap("install-across")
        tag("install-on-moon").assertIsOn().performClick()
        tag("install-on-forge").assertIsOn()
        tag("install-on-kiln").assertDoesNotExist()
        tap("install-selected")
        flush()
        for ((i, host) in hosts.withIndex()) assertEquals(
            if (i == 0) 1 else 0,
            host.second.params("agents.setupStart").size,
        )
        tap("back")
        val gates = hosts.take(3).map { it.second.hold("agents.setupStart") }
        tap("agents-update-all")
        flush()
        for ((i, host) in hosts.withIndex()) {
            val updates =
                host.second.params("agents.setupStart").filter {
                    it["agent"] == JsonPrimitive("opencode")
                }
            assertEquals(if (i < 3) 1 else 0, updates.size)
            if (i < 3)
                compose
                    .onNodeWithText(host.first.replaceFirstChar(Char::uppercase) + " · Updating…")
                    .assertExists()
        }
        gates.forEach { it.complete(Unit) }
        flush()
    }

    @Test
    fun anOlderComputerIsNamedAndLeftOutOfUpdates() = runTest {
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
        compose.onNodeWithText("Forge was left out of automatic updates.").assertExists()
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
    fun mixedAgentChecksOnlyChangeComputersThatNeedIt() = runTest {
        val forge = computer("checkAgentUpdates" to JsonPrimitive(true))
        val moon = computer("checkAgentUpdates" to JsonPrimitive(false))
        for (fake in listOf(forge, moon)) fake.features += "agent-update-checks"
        open("forge" to forge, "moon" to moon)
        openSettings("agents")
        flush()
        loaded("check-agent-updates")
        compose.onNodeWithText("On for 1 of 2").assertExists()
        tap("check-agent-updates")
        flush()
        assertTrue(forge.updates().isEmpty())
        assertEquals(listOf(change("checkAgentUpdates" to true)), moon.updates())
    }

    @Test
    fun aFailedChangeNamesTheComputerAndLeavesTheOtherOneOn() = runTest {
        val forge = computer("updateAgents" to JsonPrimitive(false))
        val moon = computer("updateAgents" to JsonPrimitive(false))
        for (fake in listOf(forge, moon)) fake.features += "agent-updates"
        open("forge" to forge, "moon" to moon)
        openSettings("agents")
        flush()
        loaded("update-agents")
        moon.failNext("settings.update", "invalid_params", "Could not save")
        tap("update-agents")
        flush()
        compose.onNodeWithText("Moon · Could not save", substring = true).assertExists()
        compose.onNodeWithText("On for 1 of 2").assertExists()
        tap("update-agents")
        flush()
        tag("update-agents").assertIsOn()
        assertEquals(1, forge.updates().size)
        assertEquals(2, moon.updates().size)
    }

    @Test
    fun automaticUpdatesReachAComputerThatComesBackAfterLeavingAgents() = runTest {
        val forge = computer("updateAgents" to JsonPrimitive(false))
        val moon = computer("updateAgents" to JsonPrimitive(false))
        for (fake in listOf(forge, moon)) fake.features += "agent-updates"
        open("forge" to forge, "moon" to moon)
        moon.drop()
        flush()
        openSettings("agents")
        flush()
        loaded("update-agents")
        tap("update-agents")
        flush()
        compose.onNodeWithText("Moon will get the change", substring = true).assertExists()
        assertTrue(moon.updates().isEmpty())
        tap("back")
        moon.connect()
        flush()
        assertEquals(listOf(change("updateAgents" to true)), moon.updates())
        moon.drop()
        flush()
        moon.connect()
        flush()
        assertEquals(1, moon.updates().size)
    }

    @Test
    fun aPrivateChoiceStaysOnItsComputerAndSignInNamesItsComputer() = runTest {
        val preferences = "agentPreferences" to buildJsonObject {}
        val forge = computer(preferences)
        val moon = computer(preferences, "onlyHere" to buildJsonArray { add("agentPreferences") })
        for (fake in listOf(forge, moon)) fake.agents = setupAgents("signed-out")
        open("forge" to forge, "moon" to moon)
        openSettings("agents")
        flush()
        loaded("agent-future7")
        tap("agent-future7")
        flush()
        tap("agent-on")
        flush()
        assertEquals(1, forge.updates().size)
        assertTrue(moon.updates().isEmpty())
        tag("agent-page-list").performScrollToNode(hasText("Sign in on Moon"))
        compose.onNodeWithText("Sign in on Moon").performClick()
        flush()
        tag("agent-setup").assertExists()
        compose
            .onAllNodesWithText("Sign in to Fixture on Moon", useUnmergedTree = true)
            .onFirst()
            .assertExists()
        tap("setup-start")
        flush()
        assertTrue(forge.params("agents.setupStart").isEmpty())
        assertEquals(1, moon.params("agents.setupStart").size)
    }

    @Test
    fun quickRepliesStayOnTheNamedComputer() = runTest {
        val computers =
            listOf("forge", "moon").map { name ->
                name to
                    computer("quickReplies" to buildJsonObject {}).apply {
                        features += "quick-replies"
                        agents = catalogue(capable("fake", "steer", "sideChat"))
                    }
            }
        open(*computers.toTypedArray())
        openSettings("agents")
        flush()
        loaded("agent-fake")
        tap("agent-fake")
        flush()
        val label = "Quick replies while it works on Moon"
        tag("agent-page-list").performScrollToNode(hasText(label))
        compose.onNodeWithText(label).performClick()
        flush()
        assertTrue(computers.first().second.updates().isEmpty())
        assertEquals(
            buildJsonObject { put("fake", true) },
            computers.last().second.updates().single()["quickReplies"],
        )
    }

    @Test
    fun usageOutsideIsAnsweredForTheNamedComputer() = runTest {
        val computers =
            listOf("forge", "moon").map { name ->
                name to
                    computer("usageSources" to buildJsonObject {}).apply {
                        features += "usage-choice"
                        agents = catalogue(capable("fake"))
                        usage.outside = listOf(usage.outside("fake", "Fixture"))
                    }
            }
        open(*computers.toTypedArray())
        openSettings("agents")
        flush()
        loaded("agent-fake")
        tap("agent-fake")
        flush()
        val label = "Usage outside Whaleshark on Moon"
        tag("agent-page-list").performScrollToNode(hasText(label))
        compose.onNodeWithText(label).performClick()
        flush()
        assertTrue(computers.first().second.updates().isEmpty())
        assertEquals(
            buildJsonObject { put("fake", true) },
            computers.last().second.updates().single()["usageSources"],
        )
    }

    @Test
    fun aSharedModelRefusedOnOneComputerKeepsTheFormForRetry() = runTest {
        val computers =
            listOf("forge", "moon").map { name ->
                name to
                    computer("agentPreferences" to buildJsonObject {}).apply {
                        agents = catalogue(capable("fake", "models"))
                        models["fake"] = fullList
                    }
            }
        open(*computers.toTypedArray())
        openSettings("agents")
        flush()
        loaded("agent-fake")
        tap("agent-fake")
        flush()
        tag("agent-page-list").performScrollToNode(hasTestTag("agent-add"))
        tap("agent-add")
        tag("add-model-id").performTextInput("mine/two")
        computers.last().second.failNext("settings.update", "permission_denied", "Busy")
        tap("added-save")
        flush()
        tag("add-model-id").assertTextContains("mine/two")
        compose.onNodeWithText("Moon · Busy").assertExists()
        tap("added-save")
        flush()
        tag("add-model-id").assertDoesNotExist()
        for ((_, fake) in computers) {
            val preference =
                fake.updates().last()["agentPreferences"]!!.jsonObject["fake"]!!.jsonObject
            assertEquals(
                JsonPrimitive("mine/two"),
                preference["added"]!!.jsonArray.single().jsonObject["id"],
            )
        }
    }

    @Test
    fun aModelTypedForOneComputerStaysWhileThatComputerReconnects() = runTest {
        val (forge, moon) =
            listOf(emptyList(), listOf("agentPreferences")).map { own ->
                computer(
                        "agentPreferences" to buildJsonObject {},
                        "onlyHere" to buildJsonArray { own.forEach { add(it) } },
                    )
                    .apply {
                        agents = catalogue(capable("fake", "models"))
                        models["fake"] = fullList
                    }
            }
        open("forge" to forge, "moon" to moon)
        openSettings("agents")
        flush()
        loaded("agent-fake")
        tap("agent-fake")
        flush()
        tag("agent-page-list").performScrollToNode(hasTestTag("edit-models-moon"))
        tap("edit-models-moon")
        flush()
        tag("agent-page-list").performScrollToNode(hasTestTag("agent-add"))
        tap("agent-add")
        tag("add-model-id").performTextInput("mine/two")
        moon.drop()
        flush()
        tag("add-model-id").assertDoesNotExist()
        moon.connect()
        flush()
        tag("add-model-id").assertTextContains("mine/two")
        tap("added-save")
        flush()
        tag("add-model-id").assertDoesNotExist()
        assertEquals(1, moon.updates().size)
        assertEquals(0, forge.updates().size)
    }

    @Test
    fun sharedModelsStartingChoiceAndStarsAreEditedOnce() = runTest {
        val computers =
            listOf("forge", "kiln").map { name ->
                name to
                    computer("agentPreferences" to buildJsonObject {}).apply {
                        agents = catalogue(capable("fake", "models"))
                        models["fake"] = fullList
                        favorites()
                    }
            }
        open(*computers.toTypedArray())
        openSettings("agents")
        flush()
        loaded("agent-fake")
        tap("agent-fake")
        flush()
        loaded("agent-show-b")
        tap("agent-show-b")
        flush()
        tap("agent-start-with")
        flush()
        tap("start-with-c")
        flush()
        compose.onNodeWithContentDescription("Star Name a").performClick()
        flush()
        for ((_, fake) in computers) {
            val preference =
                fake.updates().last()["agentPreferences"]!!.jsonObject["fake"]!!.jsonObject
            assertEquals(JsonPrimitive("c"), preference["startWith"])
            assertEquals(buildJsonArray { add("b") }, preference["hidden"])
            assertEquals(JsonPrimitive("a"), fake.params("favorites.add").single()["model"])
        }
    }

    @Test fun copyPowerOnOnce() = runTest { copyPower(true) }

    @Test fun copyPowerOffOnce() = runTest { copyPower(false) }

    private suspend fun TestScope.copyPower(wanted: Boolean) {
        val forge = computer("keepAwake" to JsonPrimitive(true))
        val kiln = computer("keepAwake" to JsonPrimitive(false))
        val moon = computer("keepAwake" to JsonPrimitive(!wanted))
        open("forge" to forge, "kiln" to kiln, "moon" to moon)
        moon.drop()
        flush()
        openSettings("new-sessions")
        flush()
        tag("compare-power").performScrollTo().assert(hasText("Values differ")).performClick()
        compose.onNodeWithText("Moon · Not connected").assertExists()
        tag("compare-power-true")
            .assertContentDescriptionEquals("Use this on all connected computers · On")
        tag("compare-power-false")
            .assertContentDescriptionEquals("Use this on all connected computers · Off")
        dismissSheet()
        flush()
        assertTrue(listOf(forge, kiln, moon).all { it.updates().isEmpty() })
        tap("compare-power")
        val target = if (wanted) kiln else forge
        val held = target.stall("settings.update")
        tap("compare-power-$wanted")
        flush()
        tag("compare-power-$wanted").assertIsNotEnabled()
        held.complete(Unit)
        flush()
        tag("compare-power-true").assertDoesNotExist()
        tag("compare-power-false").assertDoesNotExist()
        tap("compare-power-done")
        flush()
        tag("compare-power").assert(hasText(onOff(wanted)))
        assertEquals(listOf(change("keepAwake" to wanted)), target.updates())
        moon.connect()
        flush()
        tag("compare-power").assert(hasText("Values differ"))
        tag("choose-connection").performScrollTo().performClick()
        tap("connection-kiln")
        flush()
        tag("keep-awake").performScrollTo().performClick()
        flush()
        assertEquals(listOf(change("keepAwake" to !wanted)), kiln.updates().takeLast(1))
        assertEquals(if (wanted) 0 else 1, forge.updates().size)
        assertTrue(moon.updates().isEmpty())
    }

    @Test
    fun aLostPowerReplyIsUnconfirmedAndIsNeverRetriedOnReconnect() = runTest {
        val forge = computer()
        val kiln = computer("keepAwake" to JsonPrimitive(false))
        open("forge" to forge, "kiln" to kiln)
        openSettings("new-sessions")
        flush()
        tag("compare-power").performScrollTo().performClick()
        val stalled = kiln.stall("settings.update")
        tap("compare-power-true")
        flush()
        assertEquals(listOf(change("keepAwake" to true)), kiln.updates())
        kiln.drop()
        stalled.complete(Unit)
        flush()
        compose.onNodeWithText("Kiln · Save unconfirmed", substring = true).assertExists()
        kiln.connect()
        flush()
        tag("compare-power-true").assertIsEnabled()
        assertEquals(listOf(change("keepAwake" to true)), kiln.updates())
        assertTrue(forge.updates().isEmpty())
    }

    @Test
    fun powerRetriesOnlyTheComputerThatRefused() = runTest {
        val forge = computer()
        val kiln = computer("keepAwake" to JsonPrimitive(false))
        val moon = computer("keepAwake" to JsonPrimitive(false))
        open("forge" to forge, "kiln" to kiln, "moon" to moon)
        openSettings("new-sessions")
        flush()
        kiln.failNext("settings.update", "failed", "Busy.")
        tag("compare-power").performScrollTo().performClick()
        tap("compare-power-true")
        flush()
        compose.onNodeWithText("Kiln · Refused · Busy.", substring = true).assertExists()
        tap("compare-power-true")
        flush()
        val change = change("keepAwake" to true)
        assertTrue(forge.updates().isEmpty())
        assertEquals(listOf(change), moon.updates())
        assertEquals(listOf(change, change), kiln.updates())
        tag("compare-power-true").assertDoesNotExist()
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
        tag("compare-power").assert(hasText("Keep awake while an agent works"))
        tag("of-each-computer")
            .assertTextEquals(
                "Every computer has its own writer of titles, permissions, folder trust, agent browser access and port forwarding. Choose a computer above to see its own."
            )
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
    fun aTitleDraftNeverMovesToTheNextComputerAndAnOlderOneGetsNoWrite() = runTest {
        val forge = computer("titleInstructions" to JsonPrimitive("Use uppercase."))
        val kiln = computer("titleInstructions" to JsonPrimitive("Use German."))
        val moon = computer()
        forge.features += SESSION_TITLE_INSTRUCTIONS
        kiln.features += SESSION_TITLE_INSTRUCTIONS
        open("forge" to forge, "kiln" to kiln, "moon" to moon)
        openSettings("new-sessions")
        flush()
        compose.onNodeWithText("Forge: Use uppercase.", substring = true).assertExists()
        compose.onNodeWithText("Kiln: Use German.", substring = true).assertExists()
        tag("title-instructions").performScrollTo().performTextReplacement("Unsaved")
        tag("choose-connection").performScrollTo().performClick()
        tap("connection-kiln")
        flush()
        tag("title-instructions").assert(hasText("Use German."))
        tag("title-instructions-save").assertDoesNotExist()
        tag("title-instructions").performScrollTo().performTextReplacement("Here")
        tag("title-instructions-save").performScrollTo().performClick()
        flush()
        val local = change("titleInstructions" to "Here", "scope" to "here")
        assertEquals(listOf(local), kiln.updates())
        tag("choose-connection").performScrollTo().performClick()
        tap("connection-all")
        flush()
        tag("apart-titleInstructions").assertTextEquals("Only on Kiln: Here")
        tag("title-instructions").performScrollTo().performTextReplacement("For all")
        tag("title-instructions-save").performScrollTo().performClick()
        flush()
        assertEquals(
            listOf(change("titleInstructions" to "For all", "scope" to "everywhere")),
            forge.updates(),
        )
        assertEquals(listOf(local), kiln.updates())
        assertTrue(moon.updates().isEmpty())
    }

    @Test
    fun anEmptyTitleDraftCanBeSavedAgainAfterOneComputerRefuses() = runTest {
        val forge = computer("titleInstructions" to JsonPrimitive("Use German."))
        val kiln = computer("titleInstructions" to JsonPrimitive("Use German."))
        for (fake in listOf(forge, kiln)) fake.features += SESSION_TITLE_INSTRUCTIONS
        open("forge" to forge, "kiln" to kiln)
        openSettings("new-sessions")
        flush()
        kiln.failNext("settings.update", "failed", "Busy.")
        tag("title-instructions").performScrollTo().performTextReplacement("")
        tag("title-instructions-save").performScrollTo().performClick()
        flush()
        compose.onNodeWithText("Kiln: Use German.", substring = true).assertExists()
        tag("title-instructions-save").performScrollTo().performClick()
        flush()
        val clear = change("titleInstructions" to "", "scope" to "everywhere")
        assertEquals(listOf(clear, clear), kiln.updates())
        tag("title-instructions-save").assertDoesNotExist()
    }

    @Test
    fun rulesForCommitsGoToEveryComputerAndNeverToAnother() = runTest {
        val forge = computer("gitTextStyle" to JsonPrimitive("custom"))
        val kiln =
            computer(
                "gitTextStyle" to JsonPrimitive("custom"),
                "gitTextRules" to JsonPrimitive("Of kiln"),
                "onlyHere" to buildJsonArray { add("gitTextRules") },
            )
        open("forge" to forge, "kiln" to kiln)
        openSettings("commits")
        flush()
        tag("apart-gitTextRules").assertTextEquals("Only on Kiln: Of kiln")
        tag("git-text-rules").performScrollTo().performTextInput("Of all")
        tap("choose-connection")
        tap("connection-kiln")
        flush()
        tag("git-text-rules").assert(hasText("Of kiln"))
        tag("git-text-rules-save").assertDoesNotExist()
        tap("choose-connection")
        tap("connection-all")
        flush()
        tag("git-text-rules").performScrollTo().assert(hasText("Of all"))
        tag("git-text-rules-save").performScrollTo().performClick()
        flush()
        val wanted = change("gitTextRules" to "Of all", "scope" to "everywhere")
        assertEquals(listOf(wanted), forge.updates())
        assertEquals(emptyList<Any>(), kiln.updates())
        tag("drop-agent-credit").performScrollTo().performClick()
        flush()
        val credit = change("dropAgentCredit" to true, "scope" to "everywhere")
        assertEquals(credit, forge.updates().last())
        assertEquals(listOf(credit), kiln.updates())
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
    fun howCommitsAndPullRequestsAreWrittenIsNamedWhenItDiffers() = runTest {
        val onForge =
            listOf(
                "gitTextStyle" to JsonPrimitive("conventional"),
                "gitTextRules" to JsonPrimitive("Name the ticket"),
                "pullRequestTemplate" to JsonPrimitive(true),
                "dropAgentCredit" to JsonPrimitive(true),
            )
        val onKiln =
            listOf(
                "gitTextStyle" to JsonPrimitive("custom"),
                "gitTextRules" to JsonPrimitive("Be brief"),
                "pullRequestTemplate" to JsonPrimitive(false),
                "dropAgentCredit" to JsonPrimitive(false),
            )
        val forge = computer(*onForge.toTypedArray())
        val kiln = computer(*onKiln.toTypedArray())
        for ((name, value) in onForge) forge.savedSettings.keep(
            "server.$name",
            value,
            2000,
            by = ON_FORGE,
        )
        for ((name, value) in onKiln) kiln.savedSettings.keep(
            "server.$name",
            value,
            1000,
            by = ON_KILN,
        )
        open("forge" to forge, "kiln" to kiln)
        for (words in
            listOf(
                "style of commits and pull requests",
                "rules for commits and pull requests",
                "using a pull request template",
                "leaving out agent credit",
            )) compose.onNodeWithText(words, substring = true).assertExists()
        tap("settings-met-undo")
        flush()
        assertEquals(
            listOf(JsonObject(onKiln.toMap() + ("scope" to JsonPrimitive("here")))),
            kiln.updates(),
        )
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
