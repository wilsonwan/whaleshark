package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AGENT_BROWSER_ACCESS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_AGENTS
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ORDER
import io.github.wilsonwan.whaleshark.protocol.FOLDER_PINS
import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.GIT_AUTO_PULL
import io.github.wilsonwan.whaleshark.protocol.GIT_TEXT_RULES
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.MAX_FOLDER_COMMANDS
import io.github.wilsonwan.whaleshark.protocol.PROJECT_CHOICES
import io.github.wilsonwan.whaleshark.protocol.SESSION_TITLE_INSTRUCTIONS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.io.ByteArrayOutputStream
import java.util.Base64
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config

private const val SAME = "github.com/acme/atlas"

class ProjectPageTest : ComputersFixture() {
    private fun atlas(id: String, start: JsonObjectBuilder.() -> Unit = {}) =
        FakeMachine.project(id, "Atlas", "/code/$id", sharedKey = SAME, address = "https://$SAME")
            .sessionData(start)

    private fun JsonObjectBuilder.startsWith(agent: String, model: String) =
        putJsonObject("startAgent") {
            put("agent", agent)
            put("model", model)
            put("thinkingLevel", JsonNull)
            put("fast", false)
        }

    private var worktree = false

    private suspend fun TestScope.shown(
        vararg projects: Pair<String, List<JsonObject>>,
        prepare: FakeMachine.() -> Unit = {},
    ): Map<String, FakeMachine> {
        val all =
            computers(*projects) {
                features = features + PROJECT_CHOICES
                agents = catalogue(capable("one", "models"), capable("two", "models"))
                models["one"] = fullList
                models["two"] = fullList
                answers("worktrees.bases") { bases() }
                answers("projects.setWorktreeSettings") {
                    worktree = it.getValue("worktreeByDefault").jsonPrimitive.boolean
                    buildJsonObject {}
                }
                prepare()
            }
        openSettings("projects")
        press("project-row-a")
        return all
    }

    @Test
    fun anUnpinnedFolderMovesAcrossAPinAndTheModeChoiceRemembersBothOrders() = runTest {
        shown(
            "laptop" to
                listOf(
                    atlas("a"),
                    FakeMachine.project("b", "Beta"),
                    FakeMachine.project("c", "Cafe"),
                    FakeMachine.project("d", "Desk"),
                    FakeMachine.settings(),
                )
        ) {
            features = features + FOLDER_PINS + FOLDER_ORDER
        }
        val pins = listOf("project:d")
        val key = "project:a\nshared:$SAME"
        compose.runOnIdle { app.reading.setPins(pins) }
        fromMenu("Atlas", "menu-Move up")
        assertEquals("manual", app.reading.folderOrderMode)
        assertEquals(listOf(key, "project:d", "project:b", "project:c"), app.reading.folderOrder)
        press("menu-Atlas")
        tag("menu-Move up").assertIsNotEnabled()
        press("menu-Move down")
        repeat(2) { fromMenu("Atlas", "menu-Move down") }
        val moved = listOf("project:d", "project:b", "project:c", key)
        assertEquals(moved, app.reading.folderOrder)
        assertEquals(pins, app.reading.pinnedFolders)
        press("menu-Atlas")
        tag("menu-Move down").assertIsNotEnabled()
        press("menu-Move up")
        fromMenu("Atlas", "menu-Move down")
        press("back")
        fun top(id: String) = tag("project-row-$id").fetchSemanticsNode().positionInRoot.y
        tag("folder-manual").assertIsSelected()
        assertTrue(top("c") < top("a"))
        press("folder-automatic")
        assertTrue(top("d") < top("a") && top("a") < top("b"))
        assertEquals(moved, app.reading.folderOrder)
        press("folder-manual")
        assertTrue(top("c") < top("a"))
        assertEquals(pins, app.reading.pinnedFolders)
    }

    @Test
    fun aMoveThatCannotFitKeepsThePreviousModeAndAllHiddenFolders() = runTest {
        shown(
            "laptop" to listOf(atlas("a"), FakeMachine.project("b", "Beta"), FakeMachine.settings())
        ) {
            features = features + FOLDER_ORDER
        }
        val full = List(1024) { "project:hidden$it" }
        compose.runOnIdle {
            assertTrue(app.reading.arrangeFolders(full))
            app.reading.automaticFolders()
        }
        fromMenu("Atlas", "menu-Move down")
        compose.onNodeWithText("The folder order is too large to save.").assertExists()
        assertEquals("automatic", app.reading.folderOrderMode)
        assertEquals(full, app.reading.folderOrder)
    }

    @Test
    fun theFolderMenuMovesPinsPastMissingFoldersAndKeepsThem() = runTest {
        shown(
            "laptop" to
                listOf(
                    atlas("a"),
                    FakeMachine.project("b", "Beta", "/code/b"),
                    FakeMachine.settings(),
                )
        ) {
            features = features + FOLDER_PINS
        }
        val other = "project:b"
        val missing = "project:missing"
        val atlas = "project:a\nshared:$SAME"
        compose.runOnIdle {
            app.reading.arrangeFolders(listOf(missing, atlas, other))
            app.reading.setPins(listOf(other, missing))
        }
        fromMenu("Atlas", "pin-folder")
        assertEquals(listOf(other, missing, atlas), app.reading.pinnedFolders)
        press("menu-Atlas")
        tag("menu-Move down").assertIsNotEnabled()
        press("menu-Move up")
        assertEquals(listOf(atlas, other, missing), app.reading.pinnedFolders)
        press("menu-Atlas")
        tag("menu-Move up").assertIsNotEnabled()
        press("menu-Move down")
        assertEquals(listOf(other, atlas, missing), app.reading.pinnedFolders)
        fromMenu("Atlas", "pin-folder")
        assertEquals(listOf(other, missing), app.reading.pinnedFolders)
        assertEquals(listOf(missing, atlas, other), app.reading.folderOrder)
        press("back")
        tag("folder-automatic").assertDoesNotExist()
    }

    private fun bases(commit: String? = "4f2a9c1", nested: Boolean = false) = buildJsonObject {
        if (nested) put("insideRepository", true)
        putJsonObject("current") {
            put("branch", "main")
            put("commit", commit)
        }
        putJsonArray("local") {}
        putJsonArray("remote") {}
        putJsonObject("default") { put("kind", "current") }
        put("truncated", false)
        put("omitted", 0)
        putJsonObject("defaults") {
            put("copyIgnored", JsonArray(emptyList()))
            put("worktreeByDefault", worktree)
            put("defaultBase", JsonNull)
        }
    }

    @Test
    fun folderVariablesStayOnTheChosenComputerAndReplaceSecretsWithAnEmptyField() = runTest {
        val all =
            shown(
                "laptop" to listOf(atlas("a")),
                "office" to
                    listOf(
                        atlas("b") {
                            putJsonArray("env") {
                                addJsonObject {
                                    put("name", "TOKEN")
                                    put("secret", true)
                                }
                            }
                        }
                    ),
            ) {
                features += "changed-variables"
                answers("projects.setVariables") { buildJsonObject {} }
            }
        scrollTo("folder-variables-b").performClick()
        settle()
        tag("variable-edit-TOKEN").performScrollTo().performClick()
        tag("variable-save").assertIsNotEnabled()
        tag("variable-value").performTextInput("abc")
        tag("variable-save").assertIsNotEnabled()
        tag("variable-value").performTextInput("d")
        tag("variable-save").performScrollTo().performClick()
        settle()
        val office = all.getValue("office")
        assertEquals(JsonPrimitive("b"), office.params("projects.setSecret").single()["project"])
        assertTrue(all.getValue("laptop").params("projects.setSecret").isEmpty())
        tag("variable-add").performScrollTo().performClick()
        tag("variable-name").performTextInput("ZONE")
        tag("variable-secret").performScrollTo().performClick()
        tag("variable-value").performTextInput("west")
        tag("variable-save").performScrollTo().performClick()
        settle()
        val sent = office.params("projects.setVariables").single()
        assertEquals(JsonArray(listOf(JsonPrimitive("ZONE"))), sent["changed"])
        assertTrue("abcd" !in sent.toString())
        assertTrue(all.getValue("laptop").params("projects.setVariables").isEmpty())
    }

    private fun scrollTo(name: String) =
        tag("project-rows").performScrollToNode(hasTestTag(name)).let { tag(name) }

    private fun TestScope.open(name: String) {
        scrollTo(name)
        press(name)
    }

    private fun FakeMachine.chosen() = params("projects.setChoices")

    @Test
    fun anUnfinishedCommandSurvivesRotation() = runTest {
        shown("laptop" to listOf(atlas("a"))) { features = features + "folder-commands" }
        open("add-command")
        tag("command-name").performTextInput("Build")
        tag("command-line").performTextInput("make")
        compose.activityRule.scenario.recreate()
        settle()
        tag("command-name").assertTextContains("Build")
        tag("command-line").assertTextContains("make")
    }

    private fun command(name: String, line: String) = buildJsonObject {
        put("name", name)
        put("line", line)
    }

    private fun dev(page: String?, asked: Boolean = false) = buildJsonObject {
        put("name", "Dev")
        put("line", "make dev")
        if (page != null || asked) put("page", page)
    }

    @Test
    fun reviewComparesWholeCommandsAndNeverEditsPersonalCommands() = runTest {
        val line = "build " + "x".repeat(900) + "\u200b"
        val proposed = buildJsonObject {
            put("name", "Prepare")
            put("line", line)
            put("setup", true)
            put("waitForSetup", true)
            put("page", "http://localhost:3000/")
        }
        fun offers(state: String) =
            atlas("a") {
                putJsonObject("repositoryDefaults") {
                    put("icon", "")
                    put("worktreeByDefault", true)
                    putJsonArray("commands") {
                        addJsonObject {
                            put("command", proposed)
                            put("state", state)
                            if (state == "changed") put("previous", command("Prepare", "make old"))
                        }
                        addJsonObject {
                            put("command", command("Build", "make"))
                            put("state", "blocked")
                            put("reason", "A personal command has this name.")
                        }
                    }
                }
            }
        val method = "projects.reviewRepositoryCommand"
        val laptop =
            shown("laptop" to listOf(offers("changed"))) {
                    features += listOf("folder-commands", "repository-defaults")
                    answers(method) { buildJsonObject {} }
                    answers("worktrees.bases") {
                        bases().changed {
                            putJsonObject("defaults") {
                                put("worktreeByDefault", false)
                                put("worktreeByDefaultSource", "personal")
                            }
                        }
                    }
                    answers("projects.setWorktreeSettings") { buildJsonObject {} }
                }
                .getValue("laptop")
        scrollTo("icon-source").assertTextContains("Icon · whaleshark.json")
        scrollTo("place-source").assertTextContains("Work in · Personal")
        open("place-source")
        compose.onNodeWithText("✓ Personal · The folder").assertExists()
        press("reset-place-source")
        assertEquals(
            JsonNull,
            laptop.params("projects.setWorktreeSettings").last()["worktreeByDefault"],
        )
        scrollTo("review-commands").assertTextContains("Review repository commands (1)")
        open("review-commands")
        for (text in
            listOf(
                "Previously approved",
                "make old",
                "Proposed",
                line.marked(),
                "Setup · agent waits",
                "http://localhost:3000/",
                "A personal command has this name.",
            )) compose.onNodeWithText(text).assertExists()
        compose.onNodeWithText("Not now").performScrollTo().performClick()
        settle()
        assertTrue(laptop.params(method).isEmpty())
        open("review-commands")
        tag("review-command-0").performScrollTo().assertTextContains("Allow").performClick()
        settle()
        assertEquals(proposed, laptop.params(method).single()["command"])
        assertEquals(JsonPrimitive(true), laptop.params(method).single()["allow"])
        laptop.change(offers("approved"))
        settle()
        tag("review-command-0").performScrollTo().assertTextContains("Revoke").performClick()
        settle()
        assertEquals(JsonPrimitive(false), laptop.params(method).last()["allow"])
        assertTrue(laptop.chosen().isEmpty())
    }

    @Test
    fun olderServersKeepThePersonalCommandEditor() = runTest {
        shown("laptop" to listOf(folder())) { features += "folder-commands" }
        scrollTo("add-command").assertExists()
        tag("review-commands").assertDoesNotExist()
        scrollTo("project-place").assertExists()
        tag("place-source").assertDoesNotExist()
        tag("icon-source").assertDoesNotExist()
    }

    private val withPages = listOf("folder-commands", "command-pages")

    @Test
    fun waitingNeedsApprovalAndFollowsTheSelectedCommand() = runTest {
        val build = buildJsonObject {
            put("name", "Build")
            put("line", "make")
            put("setup", true)
            put("waitForSetup", true)
        }
        val laptop =
            shown("laptop" to listOf(folder(build))) {
                    features += listOf("folder-commands", "worktree-setup", "worktree-setup-wait")
                }
                .getValue("laptop")
        open("add-command")
        tag("command-wait").assertIsOff().assertIsNotEnabled()
        tag("command-name").performTextInput("Install")
        tag("command-line").performTextInput("make install")
        tag("command-setup").performScrollTo().performClick()
        tag("command-wait").performScrollTo().performClick().assertIsOn()
        tag("command-setup").performScrollTo().performClick()
        tag("command-wait").assertIsOff().assertIsNotEnabled()
        tag("command-setup").performScrollTo().performClick()
        tag("command-wait").performScrollTo().performClick()
        tag("save-command").performScrollTo()
        press("save-command")
        val sent = laptop.chosen().single()
        assertEquals(JsonArray(listOf(build)), sent["expectedCommands"])
        val commands = sent.getValue("commands").jsonArray
        assertEquals(JsonPrimitive(false), commands.first().jsonObject["waitForSetup"])
        assertEquals(JsonPrimitive(true), commands.last().jsonObject["waitForSetup"])
        laptop.change(folder(*commands.map { it.jsonObject }.toTypedArray()))
        settle()
        open("command-1")
        tag("command-wait").assertIsOn()
        tag("command-line").performTextReplacement("make new")
        tag("command-wait").assertIsOff().assertIsNotEnabled()
        tag("command-setup").performScrollTo().performClick()
        tag("command-wait").assertIsOff().assertIsEnabled()
    }

    @Test
    fun cleanupTransfersOnSaveAndEditingTheLineDisablesIt() = runTest {
        val stop = JsonObject(command("Stop", "make stop") + ("cleanup" to JsonPrimitive(true)))
        val laptop =
            shown("laptop" to listOf(folder(stop))) {
                    features += listOf("folder-commands", "worktree-archive-command")
                }
                .getValue("laptop")
        scrollTo("command-0").assertTextContains("Cleanup")
        open("add-command")
        tag("command-cleanup").assertIsOff().assertIsNotEnabled()
        tag("command-name").performTextInput("Down")
        tag("command-line").performTextInput("make down")
        tag("command-preview").assertTextEquals("make down")
        tag("command-cleanup").performScrollTo().performClick()
        compose.onNodeWithText("Saving replaces Stop as the cleanup command.").assertExists()
        assertTrue(laptop.chosen().isEmpty())
        tag("save-command").performScrollTo()
        press("save-command")
        val sent = laptop.chosen().single()
        assertEquals(JsonArray(listOf(stop)), sent["expectedCommands"])
        val commands = sent.getValue("commands").jsonArray
        assertEquals(JsonPrimitive(false), commands.first().jsonObject["cleanup"])
        assertEquals(JsonPrimitive(true), commands.last().jsonObject["cleanup"])
        laptop.change(folder(*commands.map { it.jsonObject }.toTypedArray()))
        settle()
        open("command-1")
        tag("command-cleanup").assertIsOn()
        tag("command-line").performTextReplacement("make new")
        tag("command-cleanup").assertIsOff()
        compose
            .onNodeWithText("Turn on cleanup again to approve the changed command.")
            .assertExists()
    }

    @Test
    fun setupTransfersOnSaveAndTheNewLineNeedsApproval() = runTest {
        val page = "http://localhost:5173/"
        val dev = JsonObject(dev(page) + ("setup" to JsonPrimitive(true)))
        val laptop =
            shown("laptop" to listOf(folder(dev))) {
                    features = features + withPages + "worktree-setup"
                }
                .getValue("laptop")
        scrollTo("command-0").assertTextContains("Setup")
        open("add-command")
        tag("command-setup").assertIsOff().assertIsNotEnabled()
        tag("command-wait").assertDoesNotExist()
        tag("command-cleanup").assertDoesNotExist()
        tag("command-name").performTextInput("Install")
        val line = "make install --prefix=local"
        tag("command-line").performTextInput(line)
        tag("command-preview").assertTextEquals(line)
        tag("command-setup").performScrollTo().performClick()
        compose.onNodeWithText("Saving will stop Dev from running automatically.").assertExists()
        assertTrue(laptop.chosen().isEmpty())
        tag("save-command").performScrollTo()
        press("save-command")
        val sent = laptop.chosen().single()
        assertEquals(JsonArray(listOf(dev)), sent["expectedCommands"])
        val manual = JsonObject(dev + ("setup" to JsonPrimitive(false)))
        val install = JsonObject(command("Install", line) + ("setup" to JsonPrimitive(true)))
        val requested = JsonObject(install + ("page" to JsonNull))
        assertEquals(JsonArray(listOf(manual, requested)), sent["commands"])

        laptop.change(folder(manual, install))
        settle()
        open("command-1")
        tag("command-setup").assertIsOn()
        tag("command-line").performTextReplacement("make new")
        tag("command-setup").assertIsOff().performScrollTo().performClick()
        tag("save-command").performScrollTo()
        press("save-command")
        val changed = laptop.chosen().last().getValue("commands").jsonArray.last().jsonObject
        assertEquals(JsonPrimitive(true), changed["setup"])
        assertEquals(JsonPrimitive("make new"), changed["line"])
        open("command-1")
        tag("command-setup").assertIsOn().performScrollTo().performClick()
        tag("save-command").performScrollTo()
        press("save-command")
        val kept = laptop.chosen().last().getValue("commands").jsonArray.last().jsonObject
        assertEquals(JsonPrimitive(false), kept["setup"])
        assertEquals(changed["line"], kept["line"])
    }

    @Test
    fun theAddressOfAPageIsSavedChangedAndTakenAway() = runTest {
        val laptop =
            shown("laptop" to listOf(folder())) { features = features + withPages }
                .getValue("laptop")
        open("add-command")
        tag("command-name").performTextInput("Dev")
        tag("command-line").performTextInput("make dev")
        for ((refused, words) in
            listOf(
                "example.com" to "The page takes a port or an address on this session’s computer.",
                "https://localhost:5173" to "Pages with https do not open here. Try http.",
            )) {
            tag("command-page").performTextReplacement(refused)
            press("save-command")
            compose.onNodeWithText(words, useUnmergedTree = true).assertExists()
            tag("command-page").assertTextContains(refused)
            assertTrue(laptop.chosen().isEmpty())
        }
        tag("command-page").performTextReplacement("5173")
        press("save-command")
        val first = dev("http://localhost:5173/")
        assertEquals(JsonArray(listOf(first)), laptop.chosen().last()["commands"])

        laptop.change(folder(first))
        settle()
        open("command-0")
        tag("command-page").assertTextContains("localhost:5173")
        tag("command-page").performTextReplacement("127.0.0.1:3000/admin")
        press("save-command")
        val second = dev("http://127.0.0.1:3000/admin")
        assertEquals(JsonArray(listOf(first)), laptop.chosen().last()["expectedCommands"])
        assertEquals(JsonArray(listOf(second)), laptop.chosen().last()["commands"])

        laptop.change(folder(second))
        settle()
        open("command-0")
        tag("command-page").performTextReplacement("")
        press("save-command")
        assertEquals(JsonArray(listOf(dev(null, asked = true))), laptop.chosen().last()["commands"])
    }

    @Test
    fun anEncryptedPageFromTheDesktopIsKept() = runTest {
        val page = "https://localhost:5173/"
        val laptop =
            shown("laptop" to listOf(folder(dev(page)))) { features = features + withPages }
                .getValue("laptop")
        open("command-0")
        tag("command-page").assertTextContains(page)
        tag("command-line").performTextReplacement("make start")
        press("save-command")
        val saved = laptop.chosen().single().getValue("commands").jsonArray.single().jsonObject
        assertEquals(JsonPrimitive(page), saved["page"])
        assertEquals(JsonPrimitive("make start"), saved["line"])
    }

    @Test
    fun withoutTheFeatureThereIsNoFieldForAPage() = runTest {
        val laptop =
            shown("laptop" to listOf(folder(dev(null)))) { features = features + "folder-commands" }
                .getValue("laptop")
        open("command-0")
        tag("command-page").assertDoesNotExist()
        tag("command-setup").assertDoesNotExist()
        tag("command-line").performTextReplacement("make start")
        press("save-command")
        val change = laptop.chosen().single()
        for (list in listOf("commands", "expectedCommands")) assertEquals(
            setOf("name", "line"),
            change.getValue(list).jsonArray.single().jsonObject.keys,
        )
    }

    private fun folder(vararg commands: JsonObject) =
        atlas("a") { put("commands", JsonArray(commands.toList())) }

    @Test
    fun changingOrRemovingTheOriginalCommandElsewhereBlocksTheEdit() = runTest {
        val laptop =
            shown("laptop" to listOf(folder(command("Build", "make")))) {
                    features = features + "folder-commands"
                }
                .getValue("laptop")
        open("command-0")
        tag("command-name").performTextReplacement("Compile")
        val commands = List(MAX_FOLDER_COMMANDS) { command("Test $it", "test $it") }
        laptop.change(folder(*commands.toTypedArray()))
        settle()
        tag("save-command").assertIsNotEnabled()
        compose.onNodeWithText("Remove").assertDoesNotExist()
        laptop.change(folder(command("Build", "other build")))
        settle()
        tag("save-command").assertIsNotEnabled()
        laptop.change(folder())
        settle()
        tag("save-command").assertIsNotEnabled()
        compose.onNodeWithText("This command changed or was removed.").assertExists()
        assertTrue(laptop.chosen().isEmpty())
    }

    @Test
    fun aCommandSurvivesReconnectionAndMovesWithItsOriginalRow() = runTest {
        val build = command("Build", "make")
        val test = command("Test", "make test")
        val laptop =
            shown("laptop" to listOf(folder(build))) {
                    features = features + "folder-commands"
                }
                .getValue("laptop")
        open("command-0")
        tag("command-name").performTextReplacement("Compile")
        tag("command-line").performTextReplacement("make all")
        laptop.drop()
        settle()
        tag("command-name").assertDoesNotExist()
        laptop.connect()
        settle()
        scrollTo("command-0")
        tag("command-name").assertTextContains("Compile")
        laptop.change(folder(test, build))
        settle()
        tag("command-line").assertTextContains("make all")
        press("save-command")
        assertEquals(JsonArray(listOf(test, build)), laptop.chosen().single()["expectedCommands"])
        val saved = laptop.chosen().single().getValue("commands").jsonArray
        assertEquals(test, saved.first())
        assertEquals(JsonPrimitive("Compile"), saved.last().jsonObject["name"])
    }

    @Test
    fun aFailedSaveKeepsTheCommandUntilTheRetrySucceeds() = runTest {
        val laptop =
            shown("laptop" to listOf(atlas("a"))) {
                    features = features + "folder-commands"
                    failNext("projects.setChoices", "conflict", "Commands changed.")
                }
                .getValue("laptop")
        open("add-command")
        tag("command-name").performTextInput("Build")
        tag("command-line").performTextInput("make all")
        press("save-command")
        tag("command-line").assertTextContains("make all")
        tag("command-name").assertTextContains("Build")
        compose.onNodeWithText("Commands changed.").assertExists()
        val test = command("Test", "make test")
        laptop.change(folder(test))
        settle()
        press("save-command")
        tag("command-name").assertDoesNotExist()
        assertEquals(
            JsonArray(listOf(test, command("Build", "make all"))),
            laptop.chosen().last()["commands"],
        )
    }

    @Test
    fun commandsStayWithTheChosenFolder() = runTest {
        val laptop =
            shown("laptop" to listOf(atlas("a"))) {
                    features = features + "folder-commands"
                }
                .getValue("laptop")
        open("add-command")
        tag("command-name").performTextInput("Build")
        tag("command-line").performTextInput("make")
        press("save-command")
        val saved = laptop.chosen().single()
        assertEquals(JsonPrimitive("a"), saved["project"])
        assertEquals("[{\"name\":\"Build\",\"line\":\"make\"}]", saved["commands"].toString())
    }

    @Test
    fun editingAndRemovingACommandKeepsTheOthersInOrder() = runTest {
        val build = command("Build", "make")
        val start = command("Start", "make start")
        val folder = folder(build, command("Test", "make test"), start)
        val laptop =
            shown("laptop" to listOf(folder)) {
                    features = features + "folder-commands"
                }
                .getValue("laptop")
        open("command-1")
        tag("command-name").performTextReplacement("Check")
        tag("command-line").performTextReplacement("make check")
        press("save-command")
        assertEquals(
            JsonArray(listOf(build, command("Check", "make check"), start)),
            laptop.chosen().single()["commands"],
        )
        open("command-1")
        laptop.failNext("projects.setChoices", "internal", "Could not save.")
        compose.onNodeWithText("Remove").performClick()
        settle()
        tag("command-name").assertTextContains("Check")
        compose.onNodeWithText("Could not save.").assertExists()
        compose.onNodeWithText("Remove").performClick()
        settle()
        assertEquals(JsonArray(listOf(build, start)), laptop.chosen().last()["commands"])
        tag("command-name").assertDoesNotExist()
    }

    @Test
    fun plainFolderOnAnOlderServerDoesNotOfferGit() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a"), FakeMachine.settings())) {
                failNext("worktrees.bases", "not_a_repository", "No Git")
            }
        scrollTo("project-trust").assertExists()
        assertTrue(all.getValue("laptop").params("worktrees.bases").isNotEmpty())
        tag("start-git").assertDoesNotExist()
    }

    @Test
    fun startsGitInTheProject() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a"), FakeMachine.settings())) {
                features = features + "git-init"
                failNext("worktrees.bases", "not_a_repository", "No Git")
                answers("worktrees.bases") { bases(commit = null) }
                answers("git.init") { buildJsonObject {} }
            }
        open("start-git")
        val params = all.getValue("laptop").params("git.init").single()
        assertEquals("a", params["target"]!!.jsonObject["project"]!!.jsonPrimitive.content)
        tag("project-rows").performScrollToNode(hasText(FIRST_COMMIT))
        tag("start-git").assertDoesNotExist()
        tag("project-place").assertDoesNotExist()
    }

    @Test
    fun insideAnotherRepository() = runTest {
        shown("laptop" to listOf(atlas("a"), FakeMachine.settings())) {
            features = features + "git-init"
            answers("worktrees.bases") { bases(nested = true) }
        }
        tag("project-rows").performScrollToNode(hasText(INSIDE_REPOSITORY))
        tag("start-git").assertDoesNotExist()
        scrollTo("project-place").assertTextContains("The folder")
    }

    @Test
    fun thePageSaysHowSessionsStartAndChangesIt() = runTest {
        val all = shown("laptop" to listOf(atlas("a"), FakeMachine.settings()))
        val laptop = all.getValue("laptop")
        scrollTo("project-permissions").assertTextContains("Ask for everything")
        scrollTo("project-place").assertTextContains("The folder")
        scrollTo("project-trust").assertTextContains("Ask first")
        assertControls()
        open("project-agent")
        tag("preset-automatic").assertIsSelected()
        press("all-models")
        press("agent-two")
        press("model-id-b")
        val agent = laptop.chosen().single().getValue("startAgent").jsonObject
        assertEquals(JsonPrimitive("two"), agent["agent"])
        assertEquals(JsonPrimitive("b"), agent["model"])
        scrollTo("project-agent").assertTextContains("Agent two · Name b", substring = true)
        open("project-permissions")
        tag("project-mode-default").assertIsSelected()
        press("project-mode-full-access")
        assertEquals(JsonPrimitive("full-access"), laptop.chosen().last()["startMode"])
        scrollTo("project-permissions").assertTextContains("Full access")
        open("project-permissions")
        press("project-mode-default")
        assertEquals(JsonNull, laptop.chosen().last()["startMode"])
        open("project-place")
        press("start-in-worktree")
        scrollTo("project-place").assertTextContains("A new worktree")
    }

    @Test
    fun theAgentGoesToEveryComputerAndPermissionsStayOnTheirOwn() = runTest {
        val all =
            shown(
                "laptop" to listOf(atlas("a"), FakeMachine.settings()),
                "office" to listOf(atlas("b"), FakeMachine.settings()),
            )
        tag("project-permissions").assertDoesNotExist()
        tag("project-trust").assertDoesNotExist()
        open("project-agent")
        press("all-models")
        press("model-id-b")
        for ((id, fake) in listOf("a" to "laptop", "b" to "office")) {
            val sent = all.getValue(fake).chosen().single()
            assertEquals(JsonPrimitive(id), sent["project"])
            assertEquals(JsonPrimitive("b"), sent.getValue("startAgent").jsonObject["model"])
        }
        open("project-on-office")
        press("project-mode-full-access")
        assertEquals(
            JsonPrimitive("full-access"),
            all.getValue("office").chosen().last()["startMode"],
        )
        assertEquals(1, all.getValue("laptop").chosen().size)
    }

    private fun FakeMachine.writesTexts() {
        features = features + GIT_TEXT_RULES
    }

    private fun gitText(style: String, rules: String) = buildJsonObject {
        put("style", style)
        put("rules", rules)
    }

    @Test
    fun automaticUpdatesStayOnTheChosenComputerAndShowTheLatestResult() = runTest {
        fun settings(on: Boolean) = FakeMachine.settings("gitAutoPull" to JsonPrimitive(on))
        val all =
            shown(
                "laptop" to listOf(atlas("a"), settings(true)),
                "office" to listOf(atlas("b"), settings(false)),
            ) {
                features += GIT_AUTO_PULL
            }
        val laptop = all.getValue("laptop")
        val office = all.getValue("office")
        val row = "project-auto-pull-a"
        scrollTo("project-auto-pull-b").assertTextContains("Use computer setting (Off)")
        scrollTo(row).assertTextContains("Use computer setting (On)")
        press(row)
        tag("auto-pull-inherit").assertIsSelected()
        press("auto-pull-false")
        assertEquals(JsonPrimitive(false), laptop.chosen().single()["gitAutoPull"])
        laptop.change(settings(false))
        settle()
        scrollTo(row).assertTextContains("Off")
        press(row)
        press("auto-pull-true")
        assertEquals(JsonPrimitive(true), laptop.chosen().last()["gitAutoPull"])
        laptop.change(
            atlas("a") {
                put("gitAutoPull", true)
                putJsonObject("gitAutoPullStatus") {
                    put("state", "skipped")
                    put("behind", 1)
                    put("reason", "agent-working")
                }
            }
        )
        settle()
        tag("project-rows")
            .performScrollToNode(hasText("1 commit behind · An agent is working here"))
        laptop.change(
            atlas("a") {
                put("gitAutoPull", true)
                putJsonObject("gitAutoPullStatus") {
                    put("state", "updated")
                    put("branch", "trunk")
                }
            }
        )
        settle()
        tag("project-rows").performScrollToNode(hasText("trunk was advanced"))
        open(row)
        press("auto-pull-inherit")
        assertEquals(JsonNull, laptop.chosen().last()["gitAutoPull"])
        scrollTo(row).assertTextContains("Use computer setting (Off)")
        assertTrue(office.chosen().isEmpty())
    }

    @Test
    fun browserAccessInheritsOverridesAndResetsOnOneComputer() = runTest {
        val laptop =
            shown(
                    "laptop" to
                        listOf(
                            atlas("a"),
                            FakeMachine.settings("agentBrowserAccess" to JsonPrimitive(false)),
                        )
                ) {
                    features += AGENT_BROWSER_ACCESS
                }
                .getValue("laptop")
        val access = "project-browser-access-a"
        scrollTo(access).assertIsOff()
        open(access)
        assertEquals(JsonPrimitive(true), laptop.chosen().single()["agentBrowserAccess"])
        scrollTo(access).assertIsOn()
        open("project-browser-reset-a")
        assertEquals(JsonNull, laptop.chosen().last()["agentBrowserAccess"])
        scrollTo(access).assertIsOff()
    }

    @Test
    fun titleInstructionsOverrideAndReturnToTheComputerEvenWithoutGit() = runTest {
        val laptop =
            shown(
                    "laptop" to
                        listOf(
                            atlas("a"),
                            FakeMachine.settings(
                                "titleInstructions" to JsonPrimitive("Use uppercase.")
                            ),
                        )
                ) {
                    features += SESSION_TITLE_INSTRUCTIONS
                    failNext("worktrees.bases", "not_a_repository", "No Git")
                }
                .getValue("laptop")
        val text = "Use German.\nNo full stop."
        scrollTo("project-title-instructions").performTextInput(text)
        settle()
        compose
            .onNodeWithText("Leave blank to follow the computer", substring = true)
            .assertExists()
        assertTrue(laptop.chosen().isEmpty())
        open("project-title-instructions-save")
        assertEquals(
            buildJsonObject {
                put("project", "a")
                put("titleInstructions", text)
            },
            laptop.chosen().single(),
        )
        tag("project-title-instructions-save").assertDoesNotExist()
        scrollTo("project-title-instructions").performTextReplacement("")
        settle()
        open("project-title-instructions-save")
        assertEquals(JsonPrimitive(""), laptop.chosen().last()["titleInstructions"])
        assertTrue(laptop.params("settings.update").isEmpty())
    }

    @Test
    fun refusedTitleInstructionsStayVisibleOnlyInTheEditedFolder() = runTest {
        val laptop =
            shown(
                    "laptop" to
                        listOf(
                            atlas("a"),
                            FakeMachine.project("b", "Beta", "/code/b"),
                            FakeMachine.settings(),
                        )
                ) {
                    features += SESSION_TITLE_INSTRUCTIONS
                }
                .getValue("laptop")
        val long = "é".repeat(1001)
        scrollTo("project-title-instructions").performTextReplacement(long)
        settle()
        scrollTo("project-title-instructions-save").assertIsNotEnabled()
        scrollTo("project-title-instructions").assert(hasText(long))
        compose.onNodeWithText("2,000 UTF-8 bytes", substring = true).assertExists()
        assertTrue(laptop.chosen().isEmpty())
        laptop.failNext("projects.setChoices", "failed", "Folder update refused.")
        scrollTo("project-title-instructions").performTextReplacement("My instructions.")
        settle()
        open("project-title-instructions-save")
        tag("project-rows").performScrollToNode(hasText("Folder update refused."))
        scrollTo("project-title-instructions").assert(hasText("My instructions."))
        press("back")
        press("project-row-b")
        scrollTo("project-title-instructions").assert(hasText(""))
        tag("project-title-instructions-save").assertDoesNotExist()
        assertEquals(1, laptop.chosen().size)
    }

    @Test
    fun clearingAJoinedFoldersTitleInstructionsCanBeRetried() = runTest {
        fun folder(id: String) =
            listOf(atlas(id) { put("titleInstructions", "Use German.") }, FakeMachine.settings())
        val all =
            shown("laptop" to folder("a"), "office" to folder("b")) {
                features += SESSION_TITLE_INSTRUCTIONS
            }
        val office = all.getValue("office")
        office.failNext("projects.setChoices", "failed", "Busy.")
        scrollTo("project-title-instructions").performTextReplacement("")
        settle()
        open("project-title-instructions-save")
        open("project-title-instructions-save")
        assertEquals(
            listOf(JsonPrimitive(""), JsonPrimitive("")),
            office.chosen().map { it["titleInstructions"] },
        )
        tag("project-title-instructions-save").assertDoesNotExist()
    }

    @Test
    fun titleInstructionsAreHiddenForAnOlderFolder() = runTest {
        shown("laptop" to listOf(atlas("a"), FakeMachine.settings()))
        scrollTo("project-trust").assertExists()
        tag("project-title-instructions").assertDoesNotExist()
    }

    @Test
    fun theFolderHasItsOwnWayToWriteCommitsWhoseRulesStay() = runTest {
        val laptop =
            shown(
                    "laptop" to
                        listOf(
                            atlas("a"),
                            FakeMachine.settings("gitTextStyle" to JsonPrimitive("conventional")),
                        )
                ) {
                    writesTexts()
                }
                .getValue("laptop")
        scrollTo("project-git-text")
            .assertHeightIsAtLeast(48.dp)
            .assertTextContains("As set for this computer (Conventional Commits)")
        tag("project-git-rules").assertDoesNotExist()
        press("project-git-text")
        tag("git-text-inherit").assertIsSelected()
        press("git-text-custom")
        assertEquals(gitText("custom", ""), laptop.chosen().last()["gitText"])
        scrollTo("project-git-text")
            .assertTextContains("until you write a rule below", substring = true)
        tag("project-git-rules").assertIsFocused().performTextInput("Start with TEA:")
        compose.activityRule.scenario.recreate()
        settle()
        scrollTo("project-git-text")
        tag("project-git-rules").assert(hasText("Start with TEA:"))
        laptop.drop()
        settle()
        tag("project-git-rules").assertDoesNotExist()
        laptop.connect()
        settle()
        press("project-git-rules-save")
        val kept = "Start with TEA:"
        assertEquals(gitText("custom", kept), laptop.chosen().last()["gitText"])
        press("project-git-text")
        press("git-text-repository")
        assertEquals(gitText("repository", kept), laptop.chosen().last()["gitText"])
        tag("project-git-rules").assertDoesNotExist()
        press("project-git-text")
        press("git-text-inherit")
        assertEquals(gitText("inherit", kept), laptop.chosen().last()["gitText"])
        assertTrue(laptop.params("settings.update").isEmpty())
    }

    @Test
    fun theWayToWriteCommitsGoesToEachComputerThatOffersItAndARefusalIsNamed() = runTest {
        val all =
            shown(
                "laptop" to listOf(atlas("a"), FakeMachine.settings()),
                "office" to listOf(atlas("b"), FakeMachine.settings()),
            ) {
                writesTexts()
            }
        val office = all.getValue("office")
        office.failNext("projects.setChoices", "failed", "The disk is full.")
        open("project-git-text")
        press("git-text-conventional")
        for (fake in all.values) assertEquals(
            gitText("conventional", ""),
            fake.chosen().single()["gitText"],
        )
        tag("project-rows").performScrollToNode(hasText("office did not change: The disk is full."))
    }

    @Test
    fun aFolderWithoutGitOrTheFeatureHasNoWayToWriteCommits() = runTest {
        shown("laptop" to listOf(atlas("a"), FakeMachine.settings())) {
            writesTexts()
            failNext("worktrees.bases", "not_a_repository", "No Git")
        }
        scrollTo("project-trust").assertExists()
        tag("project-git-text").assertDoesNotExist()
        tag("project-auto-pull-a").assertDoesNotExist()
    }

    @Test
    fun aPreferredAgentCanBeTurnedOffWithoutBeingMissing() = runTest {
        val folder = atlas("a") { startsWith("one", "b") }
        shown("laptop" to listOf(folder, FakeMachine.settings())) {
            features = features + FOLDER_AGENTS
        }
        open("folder-agent-a-one")
        scrollTo("project-agent")
        val hint = "The preferred agent is turned off for this folder on laptop."
        compose.onNodeWithText(hint, useUnmergedTree = true).assertExists()
        open("reset-folder-agent-a-one")
        scrollTo("project-agent")
        compose.onNodeWithText(hint, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun aComputerWithoutTheChosenModelIsNamed() = runTest {
        val start: JsonObjectBuilder.() -> Unit = { startsWith("one", "b") }
        val all =
            shown(
                "laptop" to listOf(atlas("a", start), FakeMachine.settings()),
                "office" to listOf(atlas("b", start), FakeMachine.settings()),
            )
        val hint = "office does not have it and starts with its default"
        scrollTo("project-agent")
        compose.onNodeWithText(hint).assertDoesNotExist()
        val office = all.getValue("office")
        office.drop()
        office.models["one"] = listing(model("a", default = true))
        office.connect()
        settle()
        scrollTo("project-agent")
        compose.onNodeWithText(hint, useUnmergedTree = true).assertExists()
    }

    @Test
    fun itsSessionsOfAllComputersAreListedAndOpen() = runTest {
        val many = (1..12).map { FakeMachine.session("s$it", "a") }
        shown(
            "laptop" to
                listOf(atlas("a"), FakeMachine.project("n", "notes", "/n")) +
                    many +
                    FakeMachine.session("other", "n"),
            "office" to listOf(atlas("b"), FakeMachine.session("far", "b")),
        )
        open("all-project-sessions")
        tag("all-project-sessions").assertDoesNotExist()
        for (id in listOf("s1", "s12", "far")) scrollTo("session-$id").assertExists()
        tag("session-other").assertDoesNotExist()
        val spoken = tag("session-far").fetchSemanticsNode().config.toString()
        assertTrue("on office" in spoken && "Atlas" !in spoken)
        open("session-far")
        tag("project-page").assertDoesNotExist()
        tag("message").assertExists()
    }

    @Test
    fun aPinnedFolderKeepsItsPageSessionsAndPositionThroughOneTapRestore() = runTest {
        val laptop =
            shown(
                    "laptop" to
                        listOf(
                            atlas("a"),
                            FakeMachine.project("b", "Apple", "/code/b"),
                            FakeMachine.session("s", "a"),
                            FakeMachine.settings(),
                        )
                ) {
                    features = features + FOLDER_PINS + FOLDER_ARCHIVE
                }
                .getValue("laptop")
        fromMenu("Atlas", "pin-folder")
        val pins = listOf("project:a\nshared:$SAME")
        assertEquals(pins, app.reading.pinnedFolders)
        tag("new-session-here").assertExists()
        compose.onNodeWithText("sessions and files will stay", substring = true).assertExists()
        press("archive-folder")
        tag("project-page").assertExists()
        tag("new-session-here").assertDoesNotExist()
        compose.onNodeWithText("Archived").assertExists()
        tag("archive-folder").assertTextEquals("Bring back")
        scrollTo("session-s").assertExists()
        scrollTo("project-agent").assertExists()
        assertEquals(pins, app.reading.pinnedFolders)
        press("back")
        fun top(id: String) = tag("project-row-$id").fetchSemanticsNode().boundsInRoot.top
        tag("project-row-a").assertContentDescriptionEquals("Atlas, /code/a")
        assertTrue(top("b") < top("a"))
        compose.onNodeWithText("Archived").assertExists()
        press("restore-folder-a")
        tag("project-page").assertDoesNotExist()
        compose.onNodeWithText("Archived").assertDoesNotExist()
        assertTrue(top("a") < top("b"))
        assertEquals(pins, app.reading.pinnedFolders)
        assertEquals(
            listOf(true, false),
            laptop.params("projects.setArchived").map {
                it.getValue("archived").jsonPrimitive.boolean
            },
        )
        assertTrue(laptop.params("projects.remove").isEmpty())
        press("project-row-a")
        tag("new-session-here").assertExists()
        open("session-s")
        tag("message").assertExists()
    }

    @Test
    fun switchesAndResetApplyOnlyOnTheChosenComputer() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a")), "office" to listOf(atlas("b"))) {
                features = features + FOLDER_AGENTS
            }
        val office = all.getValue("office")
        val toggle = "folder-agent-b-two"
        scrollTo(toggle).assertIsOn()
        open(toggle)
        scrollTo(toggle).assertIsOff()
        val change = office.chosen().single()
        assertEquals(JsonPrimitive("b"), change["project"])
        assertEquals(JsonPrimitive(false), change.getValue("agentOverride").jsonObject["enabled"])
        open("reset-folder-agent-b-two")
        scrollTo(toggle).assertIsOn()
        assertEquals(
            JsonNull,
            office.chosen().last().getValue("agentOverride").jsonObject["enabled"],
        )
        assertTrue(all.getValue("laptop").chosen().isEmpty())
        office.failNext("projects.setChoices", "failed", "Could not save.")
        open(toggle)
        tag("project-rows").performScrollToNode(hasText("Could not save."))
        scrollTo(toggle).assertIsOn()
    }

    @Test
    fun allOffKeepsTheDraftAndOpensTheSwitchesForThisFolder() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a"), FakeMachine.project("b", "Zoo"))) {
                features = features + FOLDER_AGENTS
            }
        press("new-session-here")
        tag("message").performTextReplacement("Keep this")
        all.getValue("laptop")
            .change(
                atlas("a") {
                    putJsonObject("agentOverrides") {
                        put("one", false)
                        put("two", false)
                    }
                }
            )
        testScheduler.runCurrent()
        tag("start").assertIsNotEnabled()
        tag("message").assertTextContains("Keep this")
        press("choose-folder-agents")
        tag("folder-agent-a-one").assertIsDisplayed().assertIsOff()
        press("folder-agent-a-one")
        open("new-session-here")
        tag("message").assertTextContains("Keep this")
        tag("start").assertIsEnabled()
    }

    @Test
    fun aNewSessionStartsInTheProject() = runTest {
        shown("laptop" to listOf(FakeMachine.project("z", "zoo", "/z"), atlas("a")))
        press("new-session-here")
        tag("project-page").assertDoesNotExist()
        tag("message").assertExists()
        tag("new-project").assertTextContains("Atlas", substring = true)
    }

    @Test
    fun anOlderServerOnlyShowsWhatItCanDo() = runTest {
        computers("laptop" to listOf(atlas("a"), FakeMachine.settings()))
        openSettings("projects")
        press("project-row-a")
        tag("archive-folder").assertDoesNotExist()
        tag("new-session-here").assertExists()
        scrollTo("project-trust").assertExists()
        for (name in
            listOf(
                "project-agent",
                "project-permissions",
                "project-place",
                "add-command",
                "folder-agent-a-one",
            )) tag(name).assertDoesNotExist()
        press("menu-Atlas")
        tag("change-icon").assertDoesNotExist()
        tag("pin-folder").assertDoesNotExist()
        tag("remove-project").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w600dp-h320dp-land-mdpi")
    fun theIconIsOneOfItsPicturesOrTheLetter() = checkIcons()

    @Test
    @Config(qualifiers = "w600dp-h320dp-land-mdpi", fontScale = 2f)
    fun theIconListFitsWithLargeText() = checkIcons()

    private fun checkIcons() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a")), "office" to listOf(atlas("b"))) {
                answers("projects.icons") {
                    buildJsonObject {
                        putJsonArray("icons") {
                            repeat(12) { index ->
                                addJsonObject {
                                    put("path", "public/logo$index.png")
                                    put("type", "image/png")
                                    put("data", png(index))
                                }
                            }
                        }
                    }
                }
            }
        fromMenu("Atlas", "change-icon")
        compose.waitUntil(10000) {
            settle()
            compose.onAllNodesWithTag("icon-public/logo11.png").fetchSemanticsNodes().isNotEmpty()
        }
        tag("icon-$LETTER_ICON").assertContentDescriptionEquals("The letter A")
        tag("icon-public/logo0.png").assertIsSelected()
        tag("icon-symbols").assertDoesNotExist()
        tag("save-icon").assertIsNotEnabled()
        tag("icon-$LETTER_ICON").performScrollTo().assertIsDisplayed()
        press("icon-$LETTER_ICON")
        for (fake in all.values) assertTrue(fake.chosen().isEmpty())
        tag("icon-preview").assertIsDisplayed()
        tag("save-icon").assertIsDisplayed()
        press("save-icon")
        for (fake in all.values) assertEquals(
            JsonPrimitive(LETTER_ICON),
            fake.chosen().single()["icon"],
        )
    }

    private fun FakeMachine.customIcons() {
        offerCustomIcons()
        answers("projects.icons") { buildJsonObject { putJsonArray("icons") {} } }
    }

    @Test
    fun aSavedPictureStaysInThePreviewWhenOnlyItsDuplicateIsOffered() = runTest {
        val picture = png(1)
        val saved = atlas("a") { put("icon", "public/logo.png") }
        shown("laptop" to listOf(saved)) {
            customIcons()
            projectIcons()
            icons["a"] = Triple("v1", "image/png", picture)
            answers("projects.icons") {
                buildJsonObject {
                    putJsonArray("icons") {
                        addJsonObject {
                            put("path", "logo.png")
                            put("type", "image/png")
                            put("data", picture)
                        }
                    }
                }
            }
        }
        fromMenu("Atlas", "change-icon")
        tag("icon-logo.png").assertIsNotSelected()
        tag("save-icon").assertIsNotEnabled()
        val preview =
            compose.onNode(
                hasTestTag("project-image") and hasAnyAncestor(hasTestTag("icon-preview")),
                useUnmergedTree = true,
            )
        preview.assertExists()
        press("icon-$LETTER_ICON")
        preview.assertDoesNotExist()
        tag("save-icon").assertIsEnabled()
    }

    @Test
    fun symbolSearchKeepsFocusWhenTheKeyboardShrinksTheCatalogue() =
        typeAcrossResize(IconPart.SYMBOLS, "search-symbols", "roc", "ket")

    @Test
    fun emojiInputKeepsFocusWhenTheKeyboardShrinksTheCatalogue() =
        typeAcrossResize(IconPart.EMOJI, "folder-emoji", "👍", "🏽")

    private fun typeAcrossResize(part: IconPart, field: String, first: String, rest: String) {
        val height = mutableStateOf(360.dp)
        val draft = FolderIconDraft("Atlas", FolderIconChoice())
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    Box(Modifier.requiredHeight(height.value)) {
                        FolderMarkPicker(draft, part, enabled = true, valid = true)
                    }
                }
            }
        }
        tag(field).performClick().performTextInput(first)
        tag(field).assertIsFocused()
        compose.runOnIdle { height.value = 200.dp }
        tag(field).assertIsFocused().performTextInput(rest)
        tag(field).assertTextContains(first + rest)
        compose.runOnIdle { height.value = 360.dp }
        tag(field).assertIsFocused().assertTextContains(first + rest)
    }

    @Test
    fun aMarkOpensOnItsSavedChoiceAndAnEditCanBeCancelled() = runTest {
        val stored =
            atlas("a") {
                put("icon", LETTER_ICON)
                putJsonObject("folderMark") {
                    put("kind", "initials")
                    put("color", 2)
                    put("value", "A3")
                }
            }
        val fake = shown("laptop" to listOf(stored)) { customIcons() }.getValue("laptop")
        fromMenu("Atlas", "change-icon")
        tag("icon-initials").assertIsSelected()
        tag("folder-initials").assertTextContains("A3")
        tag("icon-color-2").assertIsSelected().assertContentDescriptionEquals("Purple")
        tag("folder-initials").performTextReplacement("bad")
        tag("save-icon").assertIsNotEnabled()
        tag("folder-initials").performTextReplacement("茶٣")
        tag("save-icon").assertIsEnabled()
        compose.onNodeWithText("茶٣ · Purple").assertExists()
        press("icon-emoji")
        tag("folder-emoji").performTextReplacement("ab")
        tag("save-icon").assertIsNotEnabled()
        tag("folder-emoji").performTextReplacement("🚀🚀")
        tag("save-icon").assertIsNotEnabled()
        tag("folder-emoji").performTextReplacement("👨🏾‍🚀")
        tag("save-icon").assertIsEnabled()
        tag("folder-emoji").performClick().performKeyInput { pressKey(Key.Escape) }
        settle()
        tag("save-icon").assertDoesNotExist()
        assertTrue(fake.chosen().isEmpty())
        fromMenu("Atlas", "change-icon")
        tag("folder-initials").assertTextContains("A3")
        press("cancel-icon")
        assertTrue(fake.chosen().isEmpty())
        fromMenu("Atlas", "automatic-icon")
        tag("icon-preview").assertDoesNotExist()
        val reset = fake.chosen().single()
        assertEquals(JsonNull, reset["icon"])
        assertEquals(JsonNull, reset["folderMark"])
        press("menu-Atlas")
        tag("automatic-icon").assertDoesNotExist()
    }

    @Test
    fun aFailedResetCanBeRetriedAndLeavesTheOtherFolderBeginningWithAAlone() = runTest {
        val amber =
            FakeMachine.project("other", "Amber", "/amber").sessionData {
                put("icon", LETTER_ICON)
                putJsonObject("folderMark") {
                    put("kind", "emoji")
                    put("value", "🌱")
                }
            }
        val fake = shown("laptop" to listOf(atlas("a"), amber)) { customIcons() }.getValue("laptop")
        fromMenu("Atlas", "change-icon")
        press("icon-initials")
        tag("folder-initials").assertTextContains("AT")
        tag("folder-initials").performTextReplacement("A7")
        press("icon-color-1")
        press("save-icon")
        fun mark(id: String) = fake.directory.snapshot.value.project(id)?.folderMark
        val atlas = FolderMark.Initials("A7", 1)
        assertEquals(atlas, mark("a"))
        assertEquals(FolderMark.Emoji("🌱"), mark("other"))
        fake.failNext("projects.setChoices", "failed", "The disk is full.")
        fromMenu("Atlas", "automatic-icon")
        compose.onNodeWithText("The disk is full.").assertExists()
        assertEquals(atlas, mark("a"))
        press("retry-automatic-icon")
        tag("retry-automatic-icon").assertDoesNotExist()
        assertTrue(checkNotNull(fake.directory.snapshot.value.project("a")).iconChoice.automatic)
        assertEquals(FolderMark.Emoji("🌱"), mark("other"))
    }

    @Test
    fun aPictureFailureCanBeRetriedAndDoesNotStopSymbolSearchOrSave() = runTest {
        val fake =
            shown("laptop" to listOf(atlas("a"))) {
                    customIcons()
                    failNext("projects.icons", "busy", "Try later.")
                }
                .getValue("laptop")
        fromMenu("Atlas", "change-icon")
        compose.onNodeWithText("Try later.").assertExists()
        tag("icon-$LETTER_ICON").assertIsEnabled()
        press("retry-icons")
        assertEquals(2, fake.params("projects.icons").size)
        compose.onNodeWithText("There is no picture", substring = true).assertExists()
        press("icon-symbols")
        tag("search-symbols").performTextInput("launch")
        tag("icon-color-6").assertContentDescriptionEquals("Red").performClick()
        tag("mark-catalogue").performScrollToNode(hasTestTag("symbol-rocket"))
        tag("symbol-rocket").assertContentDescriptionEquals("Rocket").performClick()
        compose.onNodeWithText("Rocket · Red").assertExists()
        assertTrue(fake.chosen().isEmpty())
        val saving = fake.hold("projects.setChoices")
        press("save-icon")
        tag("save-icon").assertIsNotEnabled()
        saving.complete(Unit)
        settle()
        tag("save-icon").assertDoesNotExist()
        val sent = fake.chosen().single()
        assertEquals(JsonPrimitive(LETTER_ICON), sent["icon"])
        assertEquals(
            buildJsonObject {
                put("kind", "symbol")
                put("name", "rocket")
                put("color", 6)
            },
            sent["folderMark"],
        )
        fromMenu("Atlas", "change-icon")
        tag("icon-symbols").assertIsSelected()
        compose.onNodeWithText("Rocket · Red").assertExists()
    }

    @Test
    fun anEmojiDraftSurvivesOneComputerRefusingAndCanBeRetried() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a")), "office" to listOf(atlas("b"))) {
                customIcons()
            }
        val office = all.getValue("office")
        office.failNext("projects.setChoices", "failed", "The disk is full.")
        fromMenu("Atlas", "change-icon")
        press("icon-emoji")
        tag("folder-emoji").performTextReplacement("🇳🇿")
        press("save-icon")
        compose.onNodeWithText("office did not change. The disk is full.").assertExists()
        tag("folder-emoji").assertTextContains("🇳🇿")
        tag("save-icon").assertIsEnabled()
        press("save-icon")
        tag("save-icon").assertDoesNotExist()
        for (fake in all.values) {
            val request = fake.chosen().last()
            assertEquals(JsonPrimitive(LETTER_ICON), request["icon"])
            assertEquals(JsonPrimitive("🇳🇿"), request.getValue("folderMark").jsonObject["value"])
        }
        assertEquals(2, office.chosen().size)
    }

    @Test
    fun oneOlderComputerLeavesOnlyTheLetterAndPicturesAndTheBestPictureCanBeKept() = runTest {
        val all =
            shown("laptop" to listOf(atlas("a")), "office" to listOf(atlas("b"))) {
                customIcons()
                answers("projects.icons") {
                    buildJsonObject {
                        putJsonArray("icons") {
                            addJsonObject {
                                put("path", "public/logo.png")
                                put("type", "image/png")
                                put("data", png(1))
                            }
                        }
                    }
                }
            }
        val office = all.getValue("office")
        office.drop()
        office.offerCustomIcons(false)
        office.connect()
        settle()
        fromMenu("Atlas", "change-icon")
        tag("icon-symbols").assertDoesNotExist()
        tag("icon-emoji").assertDoesNotExist()
        tag("icon-initials").assertDoesNotExist()
        tag("icon-public/logo.png").assertContentDescriptionEquals("public/logo.png")
        press("icon-public/logo.png")
        press("save-icon")
        for (fake in all.values) {
            val sent = fake.chosen().single()
            assertEquals(setOf("project", "icon"), sent.keys)
            assertEquals(JsonPrimitive("public/logo.png"), sent["icon"])
        }
    }

    @Test
    fun theDetailsOfASessionLeadToItsProjectAndBack() = runTest {
        computers("laptop" to listOf(atlas("a"), FakeMachine.session("s", "a")))
        more("s")
        press("menu-Details")
        compose.onNode(hasText("Atlas") and hasClickAction()).performClick()
        settle()
        tag("project-page").assertExists()
        press("back")
        tag("project-page").assertDoesNotExist()
        tag("projects").assertDoesNotExist()
        assertTrue(compose.onAllNodesWithTag("session-s").fetchSemanticsNodes().isNotEmpty())
    }

    private fun png(index: Int): String {
        val out = ByteArrayOutputStream()
        Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888)
            .apply {
                eraseColor(android.graphics.Color.HSVToColor(floatArrayOf(index * 30f, .65f, .8f)))
            }
            .compress(Bitmap.CompressFormat.PNG, 100, out)
        return Base64.getEncoder().encodeToString(out.toByteArray())
    }
}
