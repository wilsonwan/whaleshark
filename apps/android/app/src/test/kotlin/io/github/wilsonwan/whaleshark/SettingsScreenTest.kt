package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.ContextWrapper
import android.content.res.Resources
import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AGENT_BROWSER_ACCESS
import io.github.wilsonwan.whaleshark.protocol.AUTOMATIC_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.GIT_AUTO_PULL
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.SESSION_TITLE_INSTRUCTIONS
import io.github.wilsonwan.whaleshark.protocol.SUGGEST_NAME
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_PREPARATION
import io.github.wilsonwan.whaleshark.saved.Setting
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMcp
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class SettingsScreenTest : ShellFixture() {
    private suspend fun TestScope.connected(
        vararg extra: JsonObject,
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s")) + extra,
            )
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        return fake
    }

    private fun TestScope.settle() {
        repeat(4) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
    }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun FakeMachine.lastChange() = params("settings.update").last()

    @Test
    fun theListShowsCurrentValuesAndSearchFindsSideSheetPlaces() = runTest {
        connected(FakeMachine.settings()) {
            mcpServers(
                ScriptedMcp().apply {
                    has("files")
                    has("docs", enabled = false)
                }
            )
        }
        tap("side-sheet-open")
        tap("settings-open")
        settle()
        fun reach(entry: String) =
            tag("settings-list").performScrollToNode(hasTestTag("settings-$entry"))
        reach("mcp")
        text("1 of 2 on").assertExists()
        reach("appearance")
        text("Automatic").assertExists()
        tag("settings-lock").assertTextContains("Off")
        tag("settings-notifications")
            .assertTextContains(if (compose.activity.notifications.allowed) "On" else "Off")
        tag("settings-search").assertDoesNotExist()
        tap("settings-search-open")
        tag("settings-search").performTextInput("fold")
        tag("settings-projects").assertExists()
        tag("settings-mcp").assertDoesNotExist()
        tag("settings-search").performTextReplacement("Wait for the end")
        tag("settings-new-sessions").assertDoesNotExist()
        tag("settings-search").performTextReplacement("nothing like this")
        text("No settings match.").assertExists()
        tap("settings-search-close")
        tag("settings-search").assertDoesNotExist()
        reach("mcp")
    }

    @Test
    fun agentsAreAPageOfSettingsAndBackGoesWhereThePersonCameFrom() = runTest {
        connected()
        val group = settingsMatches("").filter { it.group == "Agents" }
        assertEquals("agents", group.first().id)
        tap("side-sheet-open")
        tap("settings-open")
        tag("settings-agents").performScrollTo().performClick()
        awaitTag("agents")
        settle()
        tag("agent-fake").assertExists()
        tap("back")
        tag("settings").assertExists()
        tap("back")
        openSettings("agents")
        awaitTag("agents")
        tap("back")
        tag("settings").assertDoesNotExist()
        tag("home").assertExists()
    }

    @Test
    fun withoutAConnectionThePageOfTheAgentsSaysWhatToDo() {
        tap("side-sheet-open")
        tap("settings-open")
        tag("settings-agents").performScrollTo().performClick()
        text("Add a connection to see its agents.").assertExists()
    }

    @Test
    fun searchFindsAboutByTheNameOfEachOfItsRows() {
        val rows =
            listOf(
                "Version",
                "Check for updates",
                "Check now",
                "What's new",
                "Connections",
                "Getting started",
                "Report a problem",
                "Copy details for a bug report",
                "Source code",
                "Licence",
                "Open source licences",
            )
        for (row in rows) assertTrue(row, settingsMatches(row).any { it.id == "about" })
        assertTrue(settingsMatches("protocol").isEmpty())
    }

    @Test
    fun theLicencesCanBeSearchedAndReadInFull() = runTest {
        connected()
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        tag("settings-search").performTextInput("licences")
        tap("settings-about")
        tag("about-licences").performScrollTo().performClick()
        awaitTag("licence-AndroidX")
        tag("licences-search").performTextInput("ktor-io bsl")
        text("No matching licences").assertExists()
        tag("licences-search").performTextReplacement("ktor-io")
        tag("licence-AndroidX").assertDoesNotExist()
        tag("licence-Whaleshark").assertExists()
        tap("licence-Ktor")
        awaitTag("licence-text")
        tag("licence-text").assertTextContains("Apache License", substring = true)
        text("io.ktor:ktor-io-jvm").assertExists()
    }

    @Test
    fun anAppWithoutItsLicencesSaysSo() {
        val withoutFiles =
            object : ContextWrapper(RuntimeEnvironment.getApplication()) {
                override fun getApplicationContext() = this

                override fun getAssets() = Resources.getSystem().assets
            }
        var page by mutableStateOf(LICENCES)
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    CompositionLocalProvider(LocalContext provides withoutFiles) {
                        if (page == LICENCES) LicencesPage({}, {}) else LicencePage("Ktor", {})
                    }
                }
            }
        }
        for (each in listOf(LICENCES, LICENCE)) {
            compose.runOnIdle { page = each }
            compose.waitUntil(10_000) {
                compose
                    .onAllNodesWithText("The licences are missing from this app.", substring = true)
                    .fetchSemanticsNodes()
                    .isNotEmpty()
            }
        }
    }

    @Test
    fun aLicenceLosesItsLineWrapsButKeepsItsParagraphsItemsAndCopyrightLines() {
        val text =
            """
            Copyright 2024 The First Authors of This Example
            Copyright 2025 The Second Authors of This Example

                Use it under these two conditions, which hold for
                every copy:
                1. Keep this notice in each of the copies you make,
                   and in their documentation.
                2. Ask nobody.
            """
                .trimIndent()
        assertEquals(
            """
            Copyright 2024 The First Authors of This Example
            Copyright 2025 The Second Authors of This Example

            Use it under these two conditions, which hold for every copy:
            1. Keep this notice in each of the copies you make, and in their documentation.
            2. Ask nobody.
            """
                .trimIndent(),
            text.withoutLineWraps(),
        )
    }

    @Test
    fun messagesWhileWorkingChooseTheSharedSendAction() = runTest {
        connected(FakeMachine.settings()) { keepsSettings() }
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        tag("settings-search").performTextInput("Wait for the end")
        tap("settings-new-sessions")
        settle()
        tag("working-messages").assertTextContains("Tell it at once")
        tap("working-messages")
        tap("working-messages-queue")
        settle()
        assertTrue(app.phone.waitForEnd)
        tag("working-messages").assertTextContains("Wait for the end")
        tag("return-key").performScrollTo().assertTextContains("Send message").performClick()
        tap("return-key-newline")
        settle()
        tag("return-key").assertTextContains("Insert new line")
        assertEquals("newline", app.phone.returnKey)
    }

    @Test
    fun returnAndOpeningAreAvailableOnThePhoneEvenWithAnOlderServer() = runTest {
        val fake = connected()
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        tag("settings-search").performTextInput("Open at my last message")
        tap("settings-new-sessions")
        settle()
        tag("open-at-last-message").performScrollTo().assertIsOff().performClick()
        settle()
        tag("open-at-last-message").assertIsOn()
        assertTrue(app.phone.openAtLastMessage)
        tag("return-key")
            .performScrollTo()
            .assertTextContains("physical keyboard", substring = true)
            .performClick()
        tap("return-key-newline")
        settle()
        assertEquals("newline", app.phone.returnKey)
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun skillSuggestionsAreAPhoneChoiceEvenWithAnOlderServer() = runTest {
        val fake = connected()
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        tag("settings-search").performTextInput("slash suggestions")
        tap("settings-new-sessions")
        settle()
        tag("show-skills-in-slash").performScrollTo().assertIsOn().performClick()
        settle()
        tag("show-skills-in-slash").assertIsOff()
        text("+ → Skills").assertExists()
        assertFalse(app.phone.showSkillsInSlash)
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun folderApprovalsRefreshAndOnlyRevokeWhatIsShown() = runTest {
        val list = "folderApprovals.list"
        val revoke = "folderApprovals.revoke"
        fun approval(id: String, project: String) = buildJsonObject {
            put("id", id)
            put("project", project)
            put("path", "/$project/site")
            put("agent", "opencode")
            put("createdAt", 123456L)
            putJsonObject("rule") {
                put("kind", "command")
                put("command", "npm test $id")
                put("ordinaryArguments", false)
            }
        }
        var rows = listOf(approval("one", "p"), approval("two", "other"))
        val fake =
            connected(FakeMachine.settings(), FakeMachine.project("other", "Other", "/other")) {
                features += "folder-approvals"
                answers(list) { buildJsonObject { put("approvals", JsonArray(rows)) } }
                answers(revoke) { params ->
                    rows = rows.filterNot { it.getValue("id") in params.getValue("ids").jsonArray }
                    buildJsonObject {}
                }
            }
        openSettings("new-sessions")
        settle()
        tap("folder-approvals")
        settle()
        text("npm test one").assertExists()
        tap("approval-filter")
        text("Demo · /demo").performClick()
        settle()
        text("npm test two").assertDoesNotExist()
        tap("revoke-shown")
        text("Revoke 1 approval?").assertExists()
        assertTrue(fake.params(revoke).isEmpty())
        tap("confirm-revoke")
        settle()
        text("You can take them back").assertExists()
        assertEquals(JsonArray(listOf(JsonPrimitive("one"))), fake.params(revoke).single()["ids"])
        tap("approval-filter")
        text("All folders").performClick()
        settle()
        fake.failNext(revoke, "internal", "Try later")
        tap("revoke-two")
        settle()
        text("npm test two").assertExists()
        tap("approval-retry")
        settle()
        text("You can take them back").assertExists()
        assertTrue(rows.isEmpty())
    }

    @Test
    fun aServerSettingIsSavedAndShownWithoutAnAppliesToChoice() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("new-sessions")
        settle()
        tag("working-messages").assertDoesNotExist()
        tag("folder-approvals").assertDoesNotExist()
        text("Applies to").assertDoesNotExist()
        tap("default-mode")
        tap("mode-auto")
        settle()
        assertEquals(
            "auto",
            fake.lastChange().getValue("defaultPermissionMode").jsonPrimitive.content,
        )
        tag("default-mode").assertTextContains("auto".modeName(), substring = true)
        tap("continue-after-limit")
        settle()
        assertTrue(fake.lastChange().getValue("continueAfterLimit").jsonPrimitive.boolean)
    }

    @Test
    fun suggestingTheNextPromptIsAServerSwitchOnlyWhereTheServerKnowsIt() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("new-sessions")
        settle()
        tag("prompt-suggestions").assertIsOn()
        text("Codex uses a little of your usage for each.").assertExists()
        tap("prompt-suggestions")
        settle()
        tag("prompt-suggestions").assertIsOff()
        assertEquals(
            JsonObject(mapOf("promptSuggestions" to JsonPrimitive(false))),
            fake.lastChange(),
        )
    }

    @Test
    fun browserAccessRequiresSupportAndRestoresTheSavedSwitchOnFailure() = runTest {
        val fake =
            connected(FakeMachine.settings("agentBrowserAccess" to JsonPrimitive(true))) {
                features += AGENT_BROWSER_ACCESS
            }
        openSettings("new-sessions")
        settle()
        tag("agent-browser-access").performScrollTo().assertIsOn().performClick()
        settle()
        assertEquals(
            JsonObject(mapOf("agentBrowserAccess" to JsonPrimitive(false))),
            fake.lastChange(),
        )
        fake.failNext("settings.update", "failed", "Access could not be saved.")
        tag("agent-browser-access").assertIsOff().performClick()
        settle()
        tag("agent-browser-access").assertIsOff()
        text("Access could not be saved.").assertExists()
    }

    @Test
    fun portForwardingIsAServerSwitch() = runTest {
        val fake = connected(FakeMachine.settings("allowPortForwardStreams" to JsonPrimitive(true)))
        openSettings("new-sessions")
        settle()
        tag("find-local-servers").assertDoesNotExist()
        tag("agent-browser-access").assertDoesNotExist()
        tag("port-forwarding").performScrollTo().assertIsOn().performClick()
        settle()
        assertEquals(
            JsonObject(mapOf("allowPortForwardStreams" to JsonPrimitive(false))),
            fake.lastChange(),
        )
    }

    @Test
    fun findingLocalServersChangesOnlyThisComputerSetting() = runTest {
        val fake =
            connected(
                FakeMachine.settings(
                    "allowPortForwardStreams" to JsonPrimitive(false),
                    "discoverSessionPorts" to JsonPrimitive(true),
                )
            ) {
                features += SESSION_SERVERS
            }
        openSettings("new-sessions")
        settle()
        tag("find-local-servers").performScrollTo().assertIsOn().performClick()
        settle()
        assertEquals(
            JsonObject(mapOf("discoverSessionPorts" to JsonPrimitive(false))),
            fake.lastChange(),
        )
        tag("find-local-servers").assertIsOff()
        tag("port-forwarding").performScrollTo().assertIsOff()
    }

    @Test
    fun aFailedCountCanBeRetriedAndAnOldReplyCannotEnableApply() = runTest {
        val fake = connected(FakeMachine.settings()) { features += AUTOMATIC_ARCHIVE }
        openSettings("new-sessions")
        settle()
        fake.failNext("sessions.previewArchive", "session_busy", "Try later.")
        tap("archive-inactive")
        settle()
        tag("archive-apply").assertIsNotEnabled()
        text("Could not count sessions.").assertExists()
        val held = fake.hold("sessions.previewArchive")
        tap("archive-retry")
        settle()
        tag("archive-days").performTextReplacement("0")
        settle()
        held.complete(Unit)
        settle()
        tag("archive-apply").assertIsNotEnabled()
        text("would move to Archived now.").assertDoesNotExist()
        tag("archive-days").performTextReplacement("365")
        settle()
        tag("archive-apply").assertIsEnabled()
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun previewInactivityBeforeSavingOnThisComputer() = runTest {
        val fake = connected(FakeMachine.settings()) { features += AUTOMATIC_ARCHIVE }
        openSettings("new-sessions")
        settle()
        tag("archive-inactive").assertIsOff().performClick()
        settle()
        tag("archive-days").assertTextContains("7")
        text("0 sessions would move to Archived now.").assertExists()
        assertEquals(
            JsonPrimitive(7),
            fake.params("sessions.previewArchive").single()["archiveIdleDays"],
        )
        for (value in listOf("0", "1.5", "366", "")) {
            tag("archive-days").performTextReplacement(value)
            settle()
            text("Enter a whole number from 1 to 365.").assertExists()
            tag("archive-apply").assertIsNotEnabled()
        }
        assertEquals(1, fake.params("sessions.previewArchive").size)
        tap("archive-cancel")
        settle()
        tag("archive-inactive").assertIsOff()
        tap("archive-inactive")
        tag("archive-days").performTextReplacement("12")
        tap("archive-keep-pulls")
        settle()
        val proposal = fake.params("sessions.previewArchive").last()
        assertEquals(JsonPrimitive(12), proposal["archiveIdleDays"])
        assertEquals(JsonPrimitive(true), proposal["archiveKeepPullRequests"])
        assertTrue(fake.params("settings.update").isEmpty())
        tap("archive-apply")
        settle()
        assertEquals(proposal, fake.lastChange())
        tap("archive-on-close")
        settle()
        assertEquals(JsonPrimitive(true), fake.lastChange()["archiveOnClose"])
    }

    @Test
    fun archiveAfterMergeChangesOnTheComputer() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("new-sessions")
        settle()
        tag("archive-after-merge").assertTextContains("Off")
        tag("archive-inactive").assertDoesNotExist()
        tag("archive-on-close").assertDoesNotExist()
        assertTrue(fake.params("sessions.previewArchive").isEmpty())
        for (choice in listOf("now", "day", "week", "off")) {
            tap("archive-after-merge")
            tap("archive-after-merge-$choice")
            settle()
            assertEquals(JsonPrimitive(choice), fake.lastChange()["archiveAfterMerge"])
        }
    }

    @Test
    fun keepingAwakeIsAServerSwitch() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("new-sessions")
        settle()
        tag("keep-awake").assertIsOn()
        tap("keep-awake")
        settle()
        tag("keep-awake").assertIsOff()
        assertEquals(JsonObject(mapOf("keepAwake" to JsonPrimitive(false))), fake.lastChange())
    }

    @Test
    fun anOlderServerHasNoSuggestionSwitch() = runTest {
        val current = FakeMachine.settings()
        val older =
            current.getValue("data").jsonObject -
                "promptSuggestions" -
                "keepAwake" -
                "archiveAfterMerge"
        connected(JsonObject(current + ("data" to JsonObject(older))))
        openSettings("new-sessions")
        settle()
        tag("default-mode").assertExists()
        tag("prompt-suggestions").assertDoesNotExist()
        tag("archive-after-merge").assertDoesNotExist()
        tag("keep-awake").assertDoesNotExist()
    }

    private fun api(kind: String) = buildJsonObject {
        put("kind", kind)
        put("address", "https://models.example.com/v1")
        put("model", "swift")
    }

    @Test
    fun searchFindsTitleInstructionsWhenTheComputerStartsOfferingThem() = runTest {
        val fake = connected(FakeMachine.settings("titleWriter" to JsonNull))
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        tag("settings-search").performTextInput("title writer")
        tag("settings-new-sessions").assertExists()
        tag("settings-search").performTextReplacement("title instructions")
        tag("settings-new-sessions").assertDoesNotExist()
        fake.drop()
        settle()
        fake.features += SESSION_TITLE_INSTRUCTIONS
        fake.connect()
        settle()
        tag("settings-new-sessions").assertExists()
        tag("settings-search").performTextReplacement("title language")
        tap("settings-new-sessions")
        settle()
        tag("title-instructions").performScrollTo().assertExists()
    }

    @Test
    fun titleInstructionsAreMultilineAndOnlySaveOnRequest() = runTest {
        val fake =
            connected(FakeMachine.settings("titleWriter" to JsonNull)) {
                features += SESSION_TITLE_INSTRUCTIONS
            }
        openSettings("new-sessions")
        settle()
        tag("title-writer").assertExists()
        val text = "Use short German titles.\nKeep names."
        tag("title-instructions").performScrollTo().performTextInput(text)
        settle()
        assertTrue(fake.params("settings.update").isEmpty())
        tag("title-instructions-save").performScrollTo().performClick()
        settle()
        assertEquals(buildJsonObject { put("titleInstructions", text) }, fake.lastChange())
        tag("title-instructions-save").assertDoesNotExist()
        tag("title-instructions").performTextReplacement(" \t\n")
        settle()
        tag("title-instructions-save").performScrollTo().performClick()
        settle()
        assertEquals(JsonPrimitive(""), fake.lastChange()["titleInstructions"])
        tag("title-instructions-save").assertDoesNotExist()
        assertTrue(settingsMatches("title instructions").any { it.id == "new-sessions" })
    }

    @Test
    fun theTitleDraftSurvivesValidationRotationAndARefusedSave() = runTest {
        val fake =
            connected(FakeMachine.settings("titleInstructions" to JsonPrimitive("Saved"))) {
                features += SESSION_TITLE_INSTRUCTIONS
            }
        openSettings("new-sessions")
        settle()
        val long = "é".repeat(1001)
        tag("title-instructions")
            .performScrollTo()
            .assert(hasText("Saved"))
            .performTextReplacement(long)
        settle()
        tag("title-instructions-save").performScrollTo().assertIsNotEnabled()
        text("2,000 UTF-8 bytes").assertExists()
        tag("title-instructions").assert(hasText(long))
        assertTrue(fake.params("settings.update").isEmpty())
        val draft = "Use uppercase."
        tag("title-instructions").performTextReplacement(draft)
        compose.activityRule.scenario.recreate()
        settle()
        fake.failNext("settings.update", "failed", "Could not save the instructions.")
        tag("title-instructions-save").performScrollTo().performClick()
        settle()
        text("Could not save the instructions.").assertExists()
        tag("title-instructions").assert(hasText(draft))
        tag("title-instructions-save").performScrollTo().performClick()
        settle()
        assertEquals(draft, "titleInstructions".isSent(fake))
        tag("title-instructions-save").assertDoesNotExist()
    }

    @Test
    fun theWriterOnAnOlderServerHasNoTitleInstructionsEditor() = runTest {
        val fake = connected(FakeMachine.settings("titleWriter" to JsonNull))
        openSettings("new-sessions")
        settle()
        tag("title-writer").assertExists()
        tag("title-instructions").assertDoesNotExist()
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun titleWritersUseOnlyCapableAgentsAndSaveOnlyTheWriter() = runTest {
        val fake =
            connected(
                FakeMachine.settings("titleWriter" to JsonNull, "titleApi" to api("openai"))
            ) {
                agents =
                    catalogue(
                        capable("fake"),
                        capable("other", "models").changed { put("canWriteTitles", true) },
                    )
                models["other"] =
                    listing(startsAt(model("o", "low", "max", default = true), "low"), model("p"))
                titleKeySet = true
            }
        openSettings("new-sessions")
        settle()
        text("swift at https://models.example.com/v1. Key set.").assertHasClickAction()
        tag("title-writer").assertTextContains("Each session’s agent").performClick()
        settle()
        tag("writer-session").assertIsSelected()
        tap("all-models")
        tag("agent-fake").assertDoesNotExist()
        tap("agent-other")
        settle()
        assertTrue(fake.params("settings.update").isEmpty())
        tap("model-id-o")
        settle()
        assertEquals(
            Json.parseToJsonElement(
                """{"titleWriter":{"agent":"other","model":"o","thinkingLevel":"low"}}"""
            ),
            fake.lastChange(),
        )
        tap("title-writer")
        settle()
        tag("thinking").performSemanticsAction(SemanticsActions.SetProgress) { check(it(1f)) }
        settle()
        assertEquals(
            JsonPrimitive("max"),
            fake.lastChange().getValue("titleWriter").jsonObject["thinkingLevel"],
        )
        tap("short-other-p")
        settle()
        assertEquals(
            Json.parseToJsonElement(
                """{"titleWriter":{"agent":"other","model":"p","thinkingLevel":null}}"""
            ),
            fake.lastChange(),
        )
        tap("title-writer")
        settle()
        tap("short-other-o")
        settle()
        tag("title-writer").assertTextContains("Agent other · Name o · Think low")
        tap("title-writer")
        settle()
        tap("writer-api")
        settle()
        assertEquals(buildJsonObject { put("titleWriter", "api") }, fake.lastChange())
        dismissSheet("Written by")
        settle()
        tag("title-writer").assertTextContains("Model by API key · swift")
        text("Session text goes to https://models.example.com/v1.").assertExists()
        tap("title-writer")
        settle()
        tap("writer-session")
        settle()
        assertEquals(buildJsonObject { put("titleWriter", JsonNull) }, fake.lastChange())
    }

    @Test
    fun choosingTheApiWhileAnAgentsModelsLoadSavesOnlyTheApi() = runTest {
        val fake =
            connected(
                FakeMachine.settings("titleWriter" to JsonNull, "titleApi" to api("openai"))
            ) {
                agents =
                    catalogue(capable("other", "models").changed { put("canWriteTitles", true) })
                models["other"] = listing(model("o", default = true))
            }
        val held = fake.hold("agents.models")
        openSettings("new-sessions")
        settle()
        tap("title-writer")
        settle()
        text("Loading models…").assertExists()
        tap("writer-api")
        settle()
        held.complete(Unit)
        settle()
        assertEquals(
            buildJsonObject { put("titleWriter", "api") },
            fake.params("settings.update").single(),
        )
    }

    @Test
    fun aMissingConnectionIsNotOfferedAndARefusalKeepsTheStoredWriter() = runTest {
        val fake = connected(FakeMachine.settings("titleWriter" to JsonPrimitive("api")))
        openSettings("new-sessions")
        settle()
        text("Set up the model by API key.").assertExists()
        tap("title-writer")
        settle()
        tag("writer-api").assertDoesNotExist()
        fake.failNext("settings.update", "unsupported", "Writer refused.")
        tap("writer-session")
        settle()
        compose.onNode(hasText("Writer refused.") and hasAnyAncestor(isDialog())).assertExists()
        dismissSheet("Written by")
        settle()
        text("Writer refused.").assertExists()
        tag("title-writer").assertTextContains("Model by API key")
    }

    @Test
    fun anthropicWithoutAKeyNeedsAttention() = runTest {
        connected(
            FakeMachine.settings(
                "titleWriter" to JsonPrimitive("api"),
                "titleApi" to api("anthropic"),
            )
        )
        openSettings("new-sessions")
        settle()
        text("swift at https://models.example.com/v1. Key not set.").assertExists()
        text("Anthropic needs a key.").assertExists()
    }

    @Test
    fun anUnknownWriterIsNotResetWhenChangingPermissions() = runTest {
        val fake =
            connected(
                FakeMachine.settings(
                    "titleWriter" to JsonPrimitive("later"),
                    "titleApi" to api("openai"),
                )
            )
        openSettings("new-sessions")
        settle()
        tag("title-writer").assertTextContains("Unknown writer")
        tap("default-mode")
        tap("mode-full-access")
        settle()
        assertEquals(setOf("defaultPermissionMode"), fake.lastChange().keys)
        tag("title-writer").assertTextContains("Unknown writer")
        text("swift at https://models.example.com/v1. Key not set.").assertExists()
    }

    @Test
    fun aPermissionFailureDoesNotAppearInTheTitleWriterSheet() = runTest {
        val fake = connected(FakeMachine.settings("titleWriter" to JsonNull))
        openSettings("new-sessions")
        settle()
        fake.failNext("settings.update", "invalid_params", "Permission refused.")
        tap("default-mode")
        tap("mode-full-access")
        settle()
        text("Permission refused.").assertExists()
        tap("title-writer")
        settle()
        tag("writer-session").assertIsSelected()
        compose
            .onNode(hasText("Permission refused.") and hasAnyAncestor(isDialog()))
            .assertDoesNotExist()
    }

    private fun apiWriter(key: Boolean) =
        FakeMachine.settings(
            "titleWriter" to JsonPrimitive("api"),
            "titleApi" to api("anthropic"),
            "titleKeySet" to JsonPrimitive(key),
        )

    @Test
    fun addingTheKeyElsewhereEnablesSuggestionsInTheOpenMenu() = runTest {
        val row = FakeMachine.session("s1").sessionData { put("title", "Before") }
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), row, apiWriter(false)))
        fake.features += SUGGEST_NAME
        openList(fake)
        more("s1")
        settle()
        tag("menu-Rename").assertExists()
        tag("menu-Suggest a new name").assertDoesNotExist()
        fake.titleKeySet = true
        fake.change(apiWriter(true))
        settle()
        tag("menu-Suggest a new name").assertExists()
    }

    @Test
    fun removingTheKeyElsewhereUpdatesTheOpenSessionsPage() = runTest {
        val fake = connected(apiWriter(true)) { titleKeySet = true }
        openSettings("new-sessions")
        settle()
        text("Key set.").assertExists()
        fake.titleKeySet = false
        fake.change(apiWriter(false))
        settle()
        text("Anthropic needs a key").assertExists()
        text("Key not set.").assertExists()
    }

    @Test
    fun aFailedKeyCheckDoesNotClaimTheKeyIsMissing() = runTest {
        connected(
            FakeMachine.settings(
                "titleWriter" to JsonPrimitive("api"),
                "titleApi" to api("anthropic"),
            )
        ) {
            failNext("titleApi.state", "unsupported", "Status unavailable.")
        }
        openSettings("new-sessions")
        settle()
        text("Could not check the key.").assertExists()
        text("Anthropic needs a key").assertDoesNotExist()
    }

    @Test
    fun longConnectionValuesLeaveThePickerUsable() = runTest {
        val address = "https://models.example.com/" + "workspace-".repeat(9) + "v1"
        val model = "organisation/" + "extended-context-".repeat(8) + "latest"
        val connection =
            api("openai").changed {
                put("address", address)
                put("model", model)
            }
        connected(
            FakeMachine.settings("titleWriter" to JsonPrimitive("api"), "titleApi" to connection)
        ) {
            agents = catalogue(capable("other").changed { put("canWriteTitles", true) })
        }
        openSettings("new-sessions")
        settle()
        text("Session text goes to $address.").assertIsDisplayed()
        text("$model at $address.").assertExists()
        tag("default-mode").assertIsDisplayed()
        tag("title-writer").assertTextContains("Model by API key · $model").performClick()
        settle()
        tag("writer-api").assertTextContains(model).assertIsSelected()
        text("One agent for all sessions").assertIsDisplayed()
        tag("all-models").assertIsDisplayed()
    }

    private fun chosenWriter() =
        FakeMachine.settings(
            "titleWriter" to
                buildJsonObject {
                    put("agent", "other")
                    put("model", JsonNull)
                    put("thinkingLevel", JsonNull)
                }
        )

    @Test
    fun anUnknownSavedAgentShowsItsIdAndAProblem() = runTest {
        connected(chosenWriter()) { agents = catalogue(agentEntry("fake")) }
        openSettings("new-sessions")
        settle()
        tag("title-writer").assertTextContains("other")
        text("Unknown agent. Choose another writer.").assertExists()
    }

    @Test
    fun aSavedAgentWithoutTitleSupportShowsAProblem() = runTest {
        connected(chosenWriter()) {
            agents = catalogue(agentEntry("other").changed { put("canWriteTitles", false) })
        }
        openSettings("new-sessions")
        settle()
        tag("title-writer").assertTextContains("Agent other")
        text("Agent other cannot write titles.").assertExists()
    }

    @Test
    fun aSavedAgentThatCannotRunShowsItsMessage() = runTest {
        connected(chosenWriter()) {
            agents =
                catalogue(
                    agentEntry("other", "signed-out", "Sign in first.").changed {
                        put("canWriteTitles", true)
                    }
                )
        }
        openSettings("new-sessions")
        settle()
        tag("title-writer").assertTextContains("Agent other")
        text("Agent other cannot run: Signed out. Sign in first.").assertExists()
        text("desktop app").assertDoesNotExist()
    }

    @Test
    fun titleAgentProblemsIncludeTheStateAndServerMessage() {
        fun problem(state: String, capable: Boolean = true): String? {
            val entry =
                agentEntry("other", state, "Check the installation.").changed {
                    put("canWriteTitles", capable)
                }
            return titleAgentProblem(SessionMethods.agents.result(catalogue(entry)).single())
        }
        assertNull(problem("ready"))
        assertEquals("Agent other cannot write titles.", problem("ready", false))
        assertEquals("Unknown agent. Choose another writer.", titleAgentProblem(null))
        for ((state, words) in
            mapOf(
                "missing" to "Not installed",
                "outdated" to "Needs an update",
                "signed-out" to "Signed out",
                "future" to "Unknown",
            )) {
            assertEquals("Agent other cannot run: $words. Check the installation.", problem(state))
        }
    }

    private fun startsAt(model: JsonObject, level: String) =
        JsonObject(model + ("defaultThinkingLevel" to JsonPrimitive(level)))

    private fun FakeMachine.preset() = lastChange().getValue("newSessionAgent")

    @Test
    fun thePresetTakesARealModelAndLevelOrNothing() = runTest {
        val fake =
            connected(FakeMachine.settings()) {
                agents = catalogue(capable("fake", "models"), capable("other", "models"))
                models["fake"] =
                    listing(startsAt(model("a", "low", "high", default = true), "high"))
                models["other"] =
                    listing(
                        startsAt(model("o", "low", "max", default = true), "low"),
                        model("p"),
                        model("q", "low", "max"),
                    )
            }
        openSettings("new-sessions")
        settle()
        tag("preset").assertTextContains("Automatic", substring = true).performClick()
        settle()
        tag("preset-automatic").assertIsSelected()
        tag("short-fake-a").assertIsNotSelected()
        tag("thinking").assertDoesNotExist()
        tap("all-models")
        tag("model-default").assertDoesNotExist()
        tag("model-id-a").assertIsNotSelected()
        tap("agent-other")
        settle()
        tap("model-id-o")
        settle()
        val chosen = fake.preset().jsonObject
        assertEquals("other", chosen.getValue("agent").jsonPrimitive.content)
        assertEquals("o", chosen.getValue("model").jsonPrimitive.content)
        assertEquals("low", chosen.getValue("thinkingLevel").jsonPrimitive.content)
        tap("preset")
        settle()
        tag("preset-automatic").assertIsNotSelected()
        tag("short-other-o").assertIsSelected()
        tag("thinking").assertExists()
        tap("short-other-q")
        settle()
        tap("preset")
        settle()
        text("Set by the agent").assertExists()
        tap("short-other-p")
        settle()
        assertEquals("p", fake.preset().jsonObject.getValue("model").jsonPrimitive.content)
        assertNull(fake.preset().jsonObject["thinkingLevel"]?.jsonPrimitive?.contentOrNull)
        tap("preset")
        settle()
        tap("short-other-o")
        settle()
        tag("preset").assertTextContains("Agent other · Name o · Think low", substring = true)
        tap("preset")
        settle()
        tap("preset-automatic")
        settle()
        assertEquals(JsonNull, fake.preset())
    }

    @Test
    fun anOlderServerShowsWhyItsSettingsAreMissing() = runTest {
        connected()
        openSettings("worktrees")
        settle()
        text("The server on office is too old to change these settings here.").assertExists()
    }

    @Test
    fun preparationIsOffUntilEnabledOnTheChosenComputer() = runTest {
        val fake = connected(FakeMachine.settings()) { features += WORKTREE_PREPARATION }
        openSettings("worktrees")
        settle()
        tag("prepare-worktrees").performScrollTo().assertIsOff().performClick()
        settle()
        assertTrue(fake.lastChange().getValue("prepareWorktrees").jsonPrimitive.boolean)
    }

    @Test
    fun mergedWorktreesAreRemovedOnceItIsSwitchedOn() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("worktrees")
        settle()
        tag("prepare-worktrees").assertDoesNotExist()
        tag("worktree-sweep").performScrollTo().performClick()
        settle()
        assertTrue(fake.lastChange().getValue("worktreeSweep").jsonPrimitive.boolean)
        tag("worktree-sweep").performScrollTo().performClick()
        settle()
        assertFalse(fake.lastChange().getValue("worktreeSweep").jsonPrimitive.boolean)
    }

    private fun stored(setting: Setting<*>) =
        app.getSharedPreferences("saved-settings", Context.MODE_PRIVATE)
            .getString("setting.${setting.name}", null)
            ?.let { Json.parseToJsonElement(it).jsonObject["value"] }

    private fun String.isSent(fake: FakeMachine) =
        fake.lastChange().getValue(this).jsonPrimitive.content

    @Test
    fun automaticPullIsAnOptInSettingOnThisComputer() = runTest {
        val fake =
            connected(FakeMachine.settings("gitAutoPull" to JsonPrimitive(false))) {
                features += GIT_AUTO_PULL
            }
        openSettings("commits")
        settle()
        tag("git-auto-pull").performScrollTo().assertIsOff().performClick()
        settle()
        assertEquals(buildJsonObject { put("gitAutoPull", true) }, fake.lastChange())
        tag("git-auto-pull").assertIsOn()
    }

    @Test
    fun howCommitsAndPullRequestsAreWrittenIsChosenHere() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("commits")
        settle()
        tag("git-auto-pull").assertDoesNotExist()
        text("You can still change each text before it is used.").assertExists()
        tag("git-text-style").assertTextContains("Like this repository")
        tag("git-text-rules").assertDoesNotExist()
        tap("git-text-style")
        settle()
        tag("git-text-repository").assertIsSelected()
        tap("git-text-conventional")
        settle()
        assertEquals("conventional", "gitTextStyle".isSent(fake))
        tag("git-text-style").assertTextContains("like feat: add search", substring = true)
        tap("git-text-style")
        settle()
        tap("git-text-custom")
        settle()
        tag("git-text-style").assertTextContains("until you write a rule below", substring = true)
        val rules = "Start every title with TEA:\nIn English."
        tag("git-text-rules").performScrollTo().performTextInput(rules)
        settle()
        tag("git-text-rules-save").performScrollTo().performClick()
        settle()
        assertEquals(rules, "gitTextRules".isSent(fake))
        tag("git-text-rules-save").assertDoesNotExist()
        for ((row, setting, on) in
            listOf(
                Triple("pull-request-template", "pullRequestTemplate", false),
                Triple("drop-agent-credit", "dropAgentCredit", true),
            )) {
            tag(row).performScrollTo().assertHeightIsAtLeast(48.dp).performClick()
            settle()
            assertEquals("$on", setting.isSent(fake))
        }
        tap("back")
        tag("settings-list").performScrollToNode(hasTestTag("settings-commits"))
        tag("settings-commits").assertTextContains("Your rules")
    }

    @Test
    fun rulesThatWereTypedStayThroughRotationAndALostConnection() = runTest {
        val fake = connected(FakeMachine.settings("gitTextStyle" to JsonPrimitive("custom")))
        openSettings("commits")
        settle()
        tag("git-text-rules").performScrollTo().performTextInput("Start with TEA:")
        compose.activityRule.scenario.recreate()
        settle()
        tag("git-text-rules").assert(hasText("Start with TEA:"))
        fake.drop()
        settle()
        tag("git-text-rules-save").assertIsNotEnabled()
        fake.connect()
        settle()
        tag("git-text-rules").assert(hasText("Start with TEA:"))
        tag("git-text-rules").performTextReplacement("é".repeat(1001))
        settle()
        tag("git-text-rules").performScrollTo()
        text("Use at most 2,000 bytes, without unusual control characters.").assertExists()
        tag("git-text-rules-save").performScrollTo().assertIsNotEnabled()
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun aServerWithoutTheChoicesForCommitsSaysThatItNeedsAnUpdate() = runTest {
        val old = FakeMachine.settings()
        val data = JsonObject(old.getValue("data").jsonObject.filterKeys { it !in gitTextNames })
        connected(JsonObject(old + ("data" to data)))
        openSettings("commits")
        settle()
        text("Update the server on office to choose how commits and pull requests are written.")
            .assertExists()
        for (row in listOf("git-text-style", "pull-request-template", "drop-agent-credit")) tag(row)
            .assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun theChoicesForCommitsFitWithTheLargestText() = runTest {
        connected(FakeMachine.settings("gitTextStyle" to JsonPrimitive("custom")))
        openSettings("commits")
        settle()
        for (row in listOf("git-text-style", "pull-request-template", "drop-agent-credit")) tag(row)
            .performScrollTo()
            .assertIsDisplayed()
            .assertHeightIsAtLeast(48.dp)
        tag("git-text-style").performScrollTo().performClick()
        settle()
        for (choice in listOf("repository", "conventional", "custom")) tag("git-text-$choice")
            .performScrollTo()
            .assertIsDisplayed()
            .assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun searchFindsHowCommitsAndPullRequestsAreWritten() {
        for (words in
            listOf(
                "commit message",
                "pull request",
                "conventional",
                "template",
                "ticket",
                "co-author",
                "attribution",
            )) assertTrue(words, settingsMatches(words).any { it.id == "commits" })
        val ids = settingsMatches("").map { it.id }
        assertEquals(ids.indexOf("worktrees") + 1, ids.indexOf("commits"))
    }

    @Test
    fun fetchingBeforeAWorktreeIsKeptOnThePhone() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("worktrees")
        settle()
        assertTrue(app.phone.fetchBeforeWorktree)
        tag("fetch-before-worktree").performScrollTo().performClick()
        settle()
        assertFalse(app.phone.fetchBeforeWorktree)
        compose.waitUntil(5000) { stored(Settings.fetchFirst) == JsonPrimitive(false) }
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun theThemeIsChosenOnThePhone() = runTest {
        connected()
        openSettings("appearance")
        settle()
        tag("theme-SYSTEM").assertIsSelected()
        tap("theme-DARK")
        settle()
        tag("theme-DARK").assertIsSelected()
        compose.waitUntil(5000) { stored(Settings.theme) == JsonPrimitive("dark") }
    }

    @Test
    fun aPresetThatIsNotSavedGoesBackToWhatItWas() = runTest {
        val fake =
            connected(FakeMachine.settings()) {
                agents = catalogue(capable("fake", "models"))
                models["fake"] = fullList
            }
        openSettings("new-sessions")
        settle()
        tap("preset")
        settle()
        fake.failNext("settings.update", "invalid_params", "Preset refused.")
        tap("short-fake-b")
        settle()
        tag("preset").assertTextContains("Automatic", substring = true)
        text("Preset refused.").assertExists()
        tap("preset")
        settle()
        tag("preset-automatic").assertIsSelected()
        tag("short-fake-b").assertIsNotSelected()
    }

    @Test
    @Config(qualifiers = "w411dp-h960dp")
    fun foldingKeepsTheSheetOfThePresetOnAllModels() = runTest {
        connected(FakeMachine.settings()) {
            agents = catalogue(capable("fake", "models"), capable("other", "models"))
            models["fake"] = fullList
            models["other"] = listing(model("o"))
        }
        openSettings("new-sessions")
        settle()
        tap("preset")
        settle()
        tap("all-models")
        settle()
        tap("agent-other")
        settle()
        for (qualifiers in listOf("w752dp-h835dp", "w411dp-h960dp")) {
            RuntimeEnvironment.setQualifiers(qualifiers)
            compose.activityRule.scenario.recreate()
            settle()
            awaitTag("all-models-back")
            tag("agent-other").assertIsSelected()
        }
    }
}

private val gitTextNames =
    setOf("gitTextStyle", "gitTextRules", "pullRequestTemplate", "dropAgentCredit")
