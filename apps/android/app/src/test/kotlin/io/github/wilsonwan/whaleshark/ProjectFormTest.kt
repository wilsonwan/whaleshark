package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private const val QUESTION = "project-folder-question"

/** The page on which a project is made. */
class ProjectFormTest : ShellFixture() {
    private val own =
        listOf("tide-tables", "harbour-notes").map { name ->
            buildJsonObject {
                put("owner", "sample")
                put("name", name)
                put("private", false)
                put("description", "Sample $name")
            }
        }

    private fun TestScope.settle() =
        repeat(4) {
            testScheduler.runCurrent()
            compose.waitForIdle()
        }

    private fun TestScope.press(vararg names: String) {
        for (name in names) {
            tag(name).reach().performClick()
            settle()
        }
    }

    private fun TestScope.write(name: String, text: String) {
        tag(name).performTextReplacement(text)
        settle()
    }

    private suspend fun TestScope.open(
        vararg folders: JsonObject = arrayOf(FakeMachine.project()),
        names: Boolean = true,
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, folders.toList())
        fake.features =
            listOf(NEW_FOLDER, GITHUB_REPOSITORIES, GITHUB_SIGN_IN, PROJECT_PLACES, NO_FOLDER)
        fake.missions()
        if (names) fake.features = fake.features + MISSION_LOOKS + MISSION_NAMES + MISSION_EDITS
        fake.folders[null] = folderResult()
        fake.answers("projects.places") {
            buildJsonObject {
                put("home", "/home")
                putJsonArray("before") {
                    addJsonObject {
                        put("path", "/home/bay")
                        put("used", null as Long?)
                    }
                }
                put("usual", "~/projects")
                putJsonArray("inUsual") {}
                put("complete", true)
            }
        }
        fake.answers("projects.toTrust") { buildJsonObject { put("holds", false) } }
        fake.answers("projects.repositories") { buildJsonObject { putJsonArray("projects") {} } }
        fake.answers("forge.repositories") {
            buildJsonObject {
                put("repositories", JsonArray(own))
                put("next", null as String?)
                put("complete", true)
            }
        }
        fake.answers("clones.subscribe") { clonesOf() }
        fake.answers("projects.clone") { buildJsonObject { put("clone", cloneId(1)) } }
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        press("place-MISSIONS", "project-new")
        return fake
    }

    private fun count(name: String) =
        compose.onAllNodesWithTag(name, useUnmergedTree = true).fetchSemanticsNodes().size

    private fun assertForm() {
        tag("project-form").assertExists()
        tag("new-project").assertDoesNotExist()
        assertEquals(0, compose.onAllNodes(openSheet).fetchSemanticsNodes().size)
    }

    @Test
    fun theNameHasTheKeyboardAndIsEnough() = runTest {
        val fake = open()
        tag("project-title").assertIsFocused()
        tag("project-send").assertIsNotEnabled().assertTextEquals("Create project")
        tag("project-goal").assertExists()
        tag("project-needs-both").assertDoesNotExist()
        write("project-title", "  ")
        tag("project-send").assertIsNotEnabled()
        write("project-title", "Tea")
        press("project-send")
        val sent = fake.params("missions.create").single()
        assertEquals("Tea", sent.getValue("title").jsonPrimitive.content)
        assertEquals("\u2615\uFE0E", sent.getValue("icon").jsonPrimitive.content)
        assertEquals("pink", sent.getValue("color").jsonPrimitive.content)
        assertEquals(JsonPrimitive(true), sent["endless"])
        assertFalse("goal" in sent)
        assertFalse("folders" in sent)
        tag("project-greeting").assertExists()
    }

    @Test
    fun theNextKeyLeadsToTheGoalAndBackKeepsTheKeyboardInIt() = runTest {
        open()
        tag("project-title").performImeAction()
        settle()
        tag("project-goal").assertIsFocused()
        press("project-context", "project-add-folder")
        tag(QUESTION).assertExists()
        press("project-folder-not-now")
        assertForm()
        tag("project-goal").assertIsFocused()
        press("project-look")
        dismissSheet()
        settle()
        tag("project-title").assertIsFocused()
    }

    @Test
    fun anUnknownNameHasNoColour() = runTest {
        val fake = open()
        write("project-title", "Tea")
        write("project-title", "Moss")
        press("project-send")
        val sent = fake.params("missions.create").single()
        assertEquals(JsonPrimitive(""), sent["icon"] ?: JsonPrimitive(""))
        assertFalse("color" in sent)
    }

    @Test
    fun theExamplesOfAGoalTakeTurnsAndStop() = runTest {
        open()
        fun example() =
            compose
                .onAllNodesWithTag("goal-example", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .last()
                .config[SemanticsProperties.Text]
                .single()
                .text
        val shown = mutableListOf(example())
        repeat(5) {
            compose.mainClock.advanceTimeBy(4_400)
            settle()
            shown += example()
        }
        assertEquals(3, shown.toSet().size)
        assertEquals(1, shown.takeLast(3).toSet().size)
        write("project-goal", "A good cup.")
        assertEquals(0, count("goal-example"))
    }

    @Test
    fun theSheetChoosesAndStaysOpen() = runTest {
        val fake = open()
        write("project-title", "Tea")
        press("project-look")
        tag("look-icons").performScrollToNode(hasTestTag("icon-coffee"))
        tag("icon-coffee").assertIsSelected()
        tag("look-pink").assertIsSelected()
        press("look-green")
        tag("look-green").assertIsSelected()
        tag("look-search").assertIsNotFocused()
        write("look-search", "rocket")
        press("icon-rocket")
        tag("icon-rocket").assertIsSelected().assertContentDescriptionEquals("Rocket")
        write("look-search", "zzz")
        tag("look-nothing").assertExists()
        write("look-search", "\uD83C\uDF35")
        press("icon-\uD83C\uDF35")
        press("look-reset")
        tag("look-reset").assertIsNotEnabled()
        write("look-search", "rocket")
        press("icon-rocket", "look-green")
        dismissSheet()
        settle()
        assertForm()
        write("project-title", "Garden")
        press("project-send")
        val sent = fake.params("missions.create").single()
        assertEquals("\uD83D\uDE80\uFE0E", sent.getValue("icon").jsonPrimitive.content)
        assertEquals("green", sent.getValue("color").jsonPrimitive.content)
    }

    @Test
    fun noFolderIsThereByItselfAndTheQuestionComesOnce() = runTest {
        val hidden = FakeMachine.project("own", "Own", "/own", withoutFolder = true)
        val fake = open(FakeMachine.project(), FakeMachine.project("q", "Notes", "/notes"), hidden)
        tag("project-folder-p").assertDoesNotExist()
        write("project-title", "Tea")
        press("project-context")
        tag("project-add-repository").assertExists()
        press("project-add-folder")
        tag(QUESTION).assertExists()
        tag("project-folder-not-now").assertIsFocused()
        compose.onNodeWithText("office", substring = true).assertExists()
        dismissSheet()
        settle()
        assertForm()
        tag("project-title").assertTextContains("Tea")
        press("project-context", "project-add-folder", "project-folder-agree")
        tag("project-in-own").assertDoesNotExist()
        tag("project-in-p").assertExists()
        write("project-folder-search", "note")
        tag("project-in-p").assertDoesNotExist()
        press("project-in-q")
        assertForm()
        tag("project-folder-q").assertExists()
        press("project-context", "project-add-folder")
        tag(QUESTION).assertDoesNotExist()
        tag("project-in-q").assertDoesNotExist()
        press("project-in-p", "project-folder-out-p", "project-send")
        assertEquals(
            JsonArray(listOf(JsonPrimitive("q"))),
            fake.params("missions.create").single()["folders"],
        )
    }

    @Test
    fun aFolderTheAppDoesNotKnowIsAddedWithoutASession() = runTest {
        val fake = open()
        press("project-context", "project-add-folder", "project-folder-agree")
        press("project-folder-elsewhere", "found-/home/bay")
        assertForm()
        val added = checkNotNull(fake.added)
        tag("project-folder-$added").assertExists()
        assertEquals(1, fake.params("projects.add").size)
        assertTrue(fake.params("sessions.create").isEmpty())
        press("back", "confirm")
        tag("projects").assertExists()
    }

    @Test
    fun trustIsAskedBeforeTheFolderIsAdded() = runTest {
        open { answers("projects.toTrust") { buildJsonObject { put("holds", true) } } }
        press("project-context", "project-add-folder", "project-folder-agree")
        press("project-folder-elsewhere", "found-/home/bay")
        compose.onNodeWithText("Trust this folder?").assertExists()
        press("trust-new")
        assertForm()
        assertEquals(1, compose.onAllNodes(folderRow).fetchSemanticsNodes().size)
    }

    @Test
    fun aNewFolderWithoutAFirstCommitSaysSoBeforeItIsAdded() = runTest {
        val fake = open { noCommit = buildJsonObject { put("reason", "identity") } }
        press("project-context", "project-add-folder", "project-folder-agree")
        press("project-folder-elsewhere")
        write("find", "site")
        press("make-folder")
        compose.onNodeWithText("No first commit yet").assertExists()
        tag("first-commit-step").assertExists()
        val added = checkNotNull(fake.added)
        press("first-commit-go-on")
        assertForm()
        tag("project-folder-$added").assertExists()
        assertTrue(fake.params("sessions.create").isEmpty())
    }

    private val folderRow =
        SemanticsMatcher("a folder of the project") { node ->
            node.config.getOrNull(SemanticsProperties.TestTag).orEmpty().let {
                it.startsWith("project-folder-") && !it.startsWith("project-folder-out")
            }
        }

    @Test
    fun aRepositoryIsClonedAndStandsInTheForm() = runTest {
        val fake = open()
        press("project-context", "project-add-repository", "project-folder-agree")
        val before = fake.params("forge.repositories").size
        press("repositories-refresh")
        assertEquals(before + 1, fake.params("forge.repositories").size)
        assertEquals(JsonPrimitive(true), fake.params("forge.repositories").last()["refresh"])
        write("find-repository", "zzz")
        compose.onNodeWithText("No repository of yours has that name.").assertExists()
        write("find-repository", "tide")
        press("repository-sample/tide-tables")
        assertEquals(1, fake.params("projects.clone").size)
        val url = "https://github.com/sample/tide-tables.git"
        fake.emit(Event(CLONES_CHANGED, clonesOf(cloneOf(url, cloneId(1)))))
        settle()
        compose.onNodeWithText("You can close this.", substring = true).assertExists()
        fake.change(
            FakeMachine.project("t", "tide-tables", "/home/projects/tide-tables", "trusted")
        )
        fake.emit(Event(CLONES_CHANGED, clonesOf(cloneOf(url, cloneId(1), "done", "t"))))
        settle()
        assertForm()
        tag("project-folder-t").assertExists()
        assertTrue(fake.params("sessions.create").isEmpty())
    }

    @Test
    fun closingTheSheetLetsTheCloneGoOn() = runTest {
        val fake = open()
        press("project-context", "project-add-repository", "project-folder-agree")
        press("repository-sample/tide-tables")
        dismissSheet()
        settle()
        assertForm()
        val url = "https://github.com/sample/tide-tables.git"
        fake.change(
            FakeMachine.project("t", "tide-tables", "/home/projects/tide-tables", "trusted")
        )
        fake.emit(Event(CLONES_CHANGED, clonesOf(cloneOf(url, cloneId(1), "done", "t"))))
        settle()
        assertForm()
        tag("project-folder-t").assertDoesNotExist()
        assertTrue(fake.params("clones.cancel").isEmpty())
    }

    @Test
    fun withoutASignInTheOneOfTheAppIsOffered() = runTest {
        open { failNext("forge.repositories", "forge_signed_out", "gh is not signed in.") }
        press("project-context", "project-add-repository", "project-folder-agree")
        tag("repositories-sign-in").assertExists()
    }

    @Test
    fun anOlderServerNeedsAGoalAndAFolder() = runTest {
        val fake = open(names = false)
        tag("project-needs-both").assertExists()
        tag("project-folder-p").assertExists()
        write("project-title", "Tea")
        press("project-look")
        tag("look-green").assertDoesNotExist()
        dismissSheet()
        settle()
        press("project-send")
        tag("project-form-problem").assert(hasAnyDescendant(hasText("Say what the goal is.")))
        write("project-goal", "A good cup.")
        press("project-send")
        val sent = fake.params("missions.create").single()
        assertFalse("color" in sent)
        assertEquals("\u2615\uFE0E", sent.getValue("icon").jsonPrimitive.content)
        assertEquals(JsonArray(listOf(JsonPrimitive("p"))), sent["folders"])
        tag("project-greeting").assertDoesNotExist()
        compose.onNodeWithText("The coordinator has not started yet.").assertExists()
    }

    @Test
    fun turningThePhoneKeepsTheFormAndItsSheet() = runTest {
        open()
        write("project-title", "Tea")
        press("project-look", "look-green")
        for ((width, height) in listOf(900 to 400, 400 to 900)) {
            RuntimeEnvironment.setQualifiers("w${width}dp-h${height}dp")
            compose.activityRule.scenario.recreate()
            settle()
            tag("look-green").assertIsSelected()
        }
        dismissSheet()
        settle()
        tag("project-title").assertTextContains("Tea")
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun everythingCanBeReachedOnASmallPhoneWithLargeText() = runTest {
        open()
        write("project-title", "Tea")
        tag("project-send").assertIsDisplayed().assertHeightIsAtLeast(touchTarget)
        tag("project-context").performScrollTo().assertIsDisplayed()
        press("project-context", "project-add-folder")
        tag("project-folder-not-now").assertIsDisplayed()
        tag("project-folder-agree").assertIsDisplayed()
        press("project-folder-not-now")
        tag("project-look").performScrollTo()
        press("project-look")
        tag("look-icons").performScrollToNode(hasTestTag("icon-rocket"))
        press("icon-rocket")
        tag("icon-rocket").assertIsSelected()
    }

    @Test
    fun aChangeAsksTheSameBeforeAFolder() = runTest {
        val fake = open()
        write("project-title", "Tea")
        press("project-send")
        val made = ScriptedMissions.id("made-1")
        fake.change(
            FakeMachine.session("coach").sessionData {
                putJsonObject("mission") { put("id", made) }
            }
        )
        fake.change(
            fake.missions.add(
                "made-1",
                "Tea",
                goal = "Tea",
                session = "coach",
                folders = listOf(ScriptedMissions.PRIVATE),
                endless = true,
                opening = "waits",
                standIn = listOf("goal", "folder"),
            )
        )
        settle()
        press("project-overview", "overview-RULES")
        press("project-goal-add")

        assertEquals(
            "",
            tag("project-goal").fetchSemanticsNode().config[SemanticsProperties.EditableText].text,
        )
        assertEquals(0, compose.onAllNodes(folderRow).fetchSemanticsNodes().size)
        press("project-context", "project-add-folder")
        tag(QUESTION).assertExists()
        press("project-folder-agree", "project-in-p", "project-send")
        val sent = fake.params("missions.update").single()
        assertEquals(made, sent.getValue("id").jsonPrimitive.content)
        assertFalse("goal" in sent)
        assertEquals(
            listOf(ScriptedMissions.PRIVATE, "p"),
            sent.getValue("folders").jsonArray.map { it.jsonPrimitive.content },
        )
        assertEquals(
            listOf(ScriptedMissions.PRIVATE),
            sent.getValue("ifUnchanged").jsonObject.getValue("folders").jsonArray.map {
                it.jsonPrimitive.content
            },
        )
        tag("overview").assertExists()
    }
}
