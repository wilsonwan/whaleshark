package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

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
        connected(FakeMachine.settings(), FakeMachine.mcp("files" to true, "docs" to false))
        tap("side-sheet-open")
        tap("settings-open")
        settle()
        text("1 of 2 on").assertExists()
        text("Automatic").assertExists()
        tag("settings-search").performTextInput("proj")
        tag("settings-projects").assertExists()
        tag("settings-mcp").assertDoesNotExist()
        tag("settings-search").performTextReplacement("nothing like this")
        text("No settings match.").assertExists()
        tap("settings-search-clear")
        tag("settings-mcp").assertExists()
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
    fun aServerSettingIsSavedAndShownWithoutAnAppliesToChoice() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("new-sessions")
        settle()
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
        text("for Codex each one is an extra small request").assertExists()
        tap("prompt-suggestions")
        settle()
        tag("prompt-suggestions").assertIsOff()
        assertEquals(
            JsonObject(mapOf("promptSuggestions" to JsonPrimitive(false))),
            fake.lastChange(),
        )
    }

    @Test
    fun anOlderServerHasNoSuggestionSwitch() = runTest {
        val current = FakeMachine.settings()
        val older = current.getValue("data").jsonObject - "promptSuggestions"
        connected(JsonObject(current + ("data" to JsonObject(older))))
        openSettings("new-sessions")
        settle()
        tag("default-mode").assertExists()
        tag("prompt-suggestions").assertDoesNotExist()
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
        tag("model-default").assertDoesNotExist()
        tag("model-id-a").assertIsNotSelected()
        tag("thinking").assertDoesNotExist()
        tap("agent-other")
        settle()
        val chosen = fake.preset().jsonObject
        assertEquals("other", chosen.getValue("agent").jsonPrimitive.content)
        assertEquals("o", chosen.getValue("model").jsonPrimitive.content)
        assertEquals("low", chosen.getValue("thinkingLevel").jsonPrimitive.content)
        tag("preset-automatic").assertIsNotSelected()
        tag("model-id-o").assertIsSelected()
        tag("thinking").assertExists()
        tap("model-id-q")
        settle()
        text("Set by the agent").assertExists()
        tap("model-id-p")
        settle()
        assertEquals("p", fake.preset().jsonObject.getValue("model").jsonPrimitive.content)
        assertNull(fake.preset().jsonObject["thinkingLevel"]?.jsonPrimitive?.contentOrNull)
        tap("model-id-o")
        settle()
        dismissSheet("Agent and model")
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
        text("Update the server on office").assertExists()
    }

    @Test
    fun automaticRemovalAsksFirst() = runTest {
        val fake = connected(FakeMachine.settings())
        openSettings("worktrees")
        settle()
        tag("worktree-sweep").performScrollTo().performClick()
        tap("cancel-sweep")
        settle()
        assertTrue(fake.params("settings.update").isEmpty())
        tag("worktree-sweep").performScrollTo().performClick()
        tap("confirm-sweep")
        settle()
        assertTrue(fake.lastChange().getValue("worktreeSweep").jsonPrimitive.boolean)
        tag("worktree-sweep").performScrollTo().performClick()
        settle()
        assertFalse(fake.lastChange().getValue("worktreeSweep").jsonPrimitive.boolean)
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
        val prefs = app.getSharedPreferences("phone", Context.MODE_PRIVATE)
        compose.waitUntil(5000) { !prefs.getBoolean("fetch-before-worktree", true) }
        assertTrue(fake.params("settings.update").isEmpty())
    }

    @Test
    fun anMcpServerIsSwitchedOnTheServer() = runTest {
        val fake =
            connected(FakeMachine.settings(), FakeMachine.mcp("files" to true, "docs" to false))
        openSettings("mcp")
        settle()
        tag("mcp-m1").assertTextContains("Needs a credential", substring = true).assertIsOff()
        tap("mcp-m1")
        settle()
        val sent = fake.params("mcp.update").single()
        assertEquals("m1", sent.getValue("id").jsonPrimitive.content)
        assertTrue(sent.getValue("enabled").jsonPrimitive.boolean)
        tag("mcp-m1").assertIsOn()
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
        val prefs = app.getSharedPreferences("phone", Context.MODE_PRIVATE)
        compose.waitUntil(5000) { prefs.getString("theme", null) == "DARK" }
    }
}
