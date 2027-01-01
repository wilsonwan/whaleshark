package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

private const val CLONE = "0b2c4f1e-6d3a-4c58-9e7f-1a2b3c4d5e6f"
private const val SECOND = "1b2c4f1e-6d3a-4c58-9e7f-1a2b3c4d5e6f"

private fun repository(name: String, private: Boolean = false, description: String = "") =
    buildJsonObject {
        put("owner", "sample")
        put("name", name)
        put("private", private)
        put("description", description)
    }

internal fun folder(path: String, used: Long? = null) = buildJsonObject {
    put("path", path)
    put("used", used)
}

internal fun places(
    before: List<JsonObject> = emptyList(),
    usual: String = "~/projects",
    inUsual: List<JsonObject> = emptyList(),
    complete: Boolean = true,
) = buildJsonObject {
    put("home", "/home")
    put("before", JsonArray(before))
    put("usual", usual)
    put("inUsual", JsonArray(inUsual))
    put("complete", complete)
}

private fun page(vararg repositories: JsonObject, next: String? = null) = buildJsonObject {
    put("repositories", JsonArray(repositories.toList()))
    put("next", next)
    put("complete", true)
}

private fun clone(
    state: String,
    id: String = CLONE,
    name: String = "tide-tables",
    project: String? = null,
    code: String? = null,
    message: String? = null,
    percent: Int? = null,
    speed: Long? = null,
    details: String? = null,
) = buildJsonObject {
    put("id", id)
    put("url", "https://github.com/sample/tide-tables.git")
    put("parent", "/home/projects")
    put("name", name)
    put("phase", "receiving")
    put("percent", percent)
    put("bytesPerSecond", speed)
    put("gitDetails", details)
    put("received", null as Long?)
    put("startedAt", 1)
    put("endedAt", if (state == "running") null else 2)
    put("project", project)
    put("code", code)
    put("message", message)
    put("state", state)
}

private fun clones(vararg clones: JsonObject) = buildJsonObject {
    put("clones", JsonArray(clones.toList()))
}

private suspend fun FakeMachine.tell(vararg clones: JsonObject) =
    emit(Event(CLONES_CHANGED, clones(*clones)))

class FindProjectTest : ShellFixture() {
    private val older = listOf(NEW_FOLDER, GITHUB_REPOSITORIES, GITHUB_SIGN_IN)
    private val features = older + PROJECT_PLACES
    private val tides = repository("tide-tables", description = "Tide tables for small harbours")
    private val notes = repository("harbour-notes", private = true)

    /** What a page asks once it shows is answered only after the page was drawn. */
    private fun TestScope.settle() =
        repeat(3) {
            testScheduler.runCurrent()
            compose.waitForIdle()
        }

    private fun TestScope.pause() {
        compose.mainClock.advanceTimeBy(1000)
        settle()
    }

    private suspend fun TestScope.connected(
        vararg entities: JsonObject,
        features: List<String> = this@FindProjectTest.features,
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, entities.toList())
        fake.features = features
        fake.folders[null] = folderResult()
        fake.answers("projects.places") { places() }
        fake.answers("projects.toTrust") { buildJsonObject { put("holds", false) } }
        fake.answers("forge.repositories") { page(tides, notes) }
        fake.answers("projects.repositories") {
            buildJsonObject { putJsonArray("projects") {} }
        }
        fake.answers("clones.subscribe") { clones() }
        fake.answers("projects.clone") { buildJsonObject { put("clone", CLONE) } }
        fake.answers("clones.cancel") { buildJsonObject {} }
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        return fake
    }

    private suspend fun TestScope.openAdding(
        vararg entities: JsonObject,
        features: List<String> = this@FindProjectTest.features,
        prepare: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake = connected(*entities, features = features).apply(prepare)
        openSettings("projects")
        awaitTag("projects")
        tap("add-project")
        settle()
        return fake
    }

    private fun TestScope.type(text: String) {
        tag("find").performTextReplacement(text)
        settle()
    }

    private fun TestScope.paste(text: String) {
        compose.runOnUiThread {
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .setPrimaryClip(ClipData.newPlainText("copied", text))
        }
        tag("find").performSemanticsAction(SemanticsActions.PasteText)
        settle()
    }

    private fun row(name: String) = tag("repository-sample/$name")

    private fun said(text: String) = compose.onNodeWithText(text, substring = true)

    private fun newSessionIn(project: String) {
        tag("projects").assertDoesNotExist()
        tag("new-project").assertContentDescriptionEquals("Folder: $project")
    }

    @Test
    fun anArchivedPinStaysOutOfRecentFoldersAndSearchUntilItComesBack() = runTest {
        fun atlas(archived: Boolean) =
            FakeMachine.project("a", "Atlas", "/work/atlas", archived = archived)
        val fake =
            openAdding(atlas(true), features = features + FOLDER_PINS + FOLDER_ARCHIVE) {
                answers("projects.places") { places(before = listOf(folder("/work/atlas"))) }
                folders["/work/atlas/"] = folderResult("/work/atlas", "a")
            }
        compose.runOnIdle { app.reading.setPins(listOf("project:a")) }
        tag("found-/work/atlas").assertDoesNotExist()
        type("Atlas")
        tag("found-/work/atlas").assertDoesNotExist()
        type("/work/atlas/")
        pause()
        tag("found-/work/atlas").assertDoesNotExist()
        fake.change(atlas(false))
        settle()
        tap("found-/work/atlas")
        settle()
        newSessionIn("Atlas")
        assertTrue(fake.params("projects.add").isEmpty())
    }

    @Test
    fun aPinnedPathMatchPrecedesTwentyNameMatches() = runTest {
        val folders = (1..20).map { FakeMachine.project("w$it", "workshop$it", "/code/w$it") }
        openAdding(
            FakeMachine.project("atlas", "atlas", "/work/atlas"),
            *folders.toTypedArray(),
            features = features + FOLDER_PINS,
        )
        compose.runOnIdle { app.reading.setPins(listOf("project:atlas")) }
        type("work")
        tag("found-/work/atlas").assertExists()
    }

    @Test
    fun withoutTypingTheFoldersOfTheComputerAreOffered() = runTest {
        val now = System.currentTimeMillis()
        val fake = openAdding {
            answers("projects.places") {
                places(
                    before =
                        (1..7).map { folder("/home/code/bay-$it", now - 3 * 86_400_000L) } +
                            folder("/srv/pier"),
                    usual = "~/code",
                    inUsual = listOf(folder("/home/code/quay")),
                )
            }
        }
        compose.onNodeWithText("Agents worked here before").assertExists()
        compose.onNodeWithText("~/code").assertExists()
        tag("found-/home/code/bay-1").assertTextContains("~/code/bay-1 · 3 days ago")
        tag("found-/home/code/quay").assertTextContains("~/code/quay")
        tag("found-/srv/pier").assertDoesNotExist()
        tap("show-all")
        tag("found-/srv/pier").assertExists()
        tag("look-elsewhere").assertExists()
        assertControls()
        tap("found-/home/code/bay-1")
        settle()
        assertEquals(
            buildJsonObject { put("path", "/home/code/bay-1") },
            fake.params("projects.add").single(),
        )
        assertTrue(fake.params("forge.repositories").isEmpty())
        newSessionIn("bay-1")
    }

    @Test
    fun theComputerIsAskedAgainUntilItHasLookedEverywhere() = runTest {
        var asked = 0
        openAdding {
            answers("projects.places") {
                asked++
                if (asked == 1) places(complete = false)
                else places(before = listOf(folder("/home/bay")))
            }
        }
        compose.onNodeWithText("Looking for folders…").assertExists()
        compose.mainClock.advanceTimeBy(2000)
        settle()
        tag("found-/home/bay").assertExists()
        compose.onNodeWithText("Looking for folders…").assertDoesNotExist()
        assertEquals(2, asked)
    }

    @Test
    fun aFolderFirstShownWithoutAConnectionCanBeAddedOnceItIsBack() = runTest {
        val fake = openAdding {
            answers("projects.places") { places(before = listOf(folder("/home/bay"))) }
        }
        fake.drop()
        type("bay")
        type("")
        tag("found-/home/bay").assertIsNotEnabled()
        fake.connect()
        settle()
        tap("found-/home/bay")
        settle()
        assertEquals(1, fake.params("projects.add").size)
        newSessionIn("bay")
    }

    @Test
    fun aLostConnectionIsSaidOnce() = runTest {
        val fake = openAdding { answers("projects.places") { places(complete = false) } }
        val gate = fake.hold("projects.places")
        compose.mainClock.advanceTimeBy(2000)
        settle()
        fake.drop()
        gate.complete(Unit)
        settle()
        compose.onAllNodesWithText("connection", substring = true).assertCountEquals(0)
        compose.onNodeWithText("Looking for folders…").assertDoesNotExist()
        compose.onNodeWithText("Not up to date", substring = true).assertExists()
    }

    @Test
    fun trustIsAskedOnlyWhereThereIsSomethingToTrust() = runTest {
        val fake = openAdding {
            answers("projects.places") { places(before = listOf(folder("/home/bay"))) }
            answers("projects.toTrust") { buildJsonObject { put("holds", true) } }
        }
        tap("found-/home/bay")
        settle()
        compose.onNodeWithText("Trust this folder?").assertExists()
        tag("new-project").assertDoesNotExist()
        assertControls()
        fake.failNext("projects.setTrust", "internal", "The disk is full.")
        tap("trust-new")
        settle()
        compose.onNodeWithText("The disk is full.").assertExists()
        tap("distrust-new")
        settle()
        assertEquals(
            JsonPrimitive("untrusted"),
            fake.params("projects.setTrust").last()["trust"],
        )
        newSessionIn("bay")
    }

    @Test
    fun aProjectThatStartsTrustedAsksNothing() = runTest {
        val fake = openAdding {
            answers("projects.places") { places(before = listOf(folder("/home/bay"))) }
            publishProjects = false
        }
        tap("found-/home/bay")
        settle()
        fake.change(
            FakeMachine.project(checkNotNull(fake.added), "bay", "/home/bay", trust = "trusted")
        )
        settle()
        assertTrue(fake.params("projects.toTrust").isEmpty())
        newSessionIn("bay")
    }

    @Test
    fun aTypedRepositoryIsLookedUpOnceTheTypingPauses() = runTest {
        val fake = openAdding {
            answers("forge.repository") {
                buildJsonObject {
                    put("repository", repository("buoy", description = "Finds buoys"))
                }
            }
        }
        type("sample/bu")
        type("sample/buoy")
        said("Clone into ~/projects").assertExists()
        row("buoy").assertTextContains("Looking it up…")
        assertTrue(fake.params("forge.repository").isEmpty())
        pause()
        assertEquals(JsonPrimitive("buoy"), fake.params("forge.repository").single()["name"])
        row("buoy").assertTextContains("Finds buoys")
        compose.onNodeWithText("Public", useUnmergedTree = true).assertExists()
        row("buoy").performClick()
        settle()
        assertEquals(
            buildJsonObject { put("url", "https://github.com/sample/buoy.git") },
            fake.params("projects.clone").single(),
        )
    }

    @Test
    fun aCloneCommandShowsAndClonesTheRepositoryInIt() = runTest {
        val command = "git clone -b fix/tides https://github.com/sample/buoy.git my-copy"
        val fake = openAdding {
            answers("forge.repository") {
                buildJsonObject {
                    put("repository", repository("buoy", description = "Finds buoys"))
                }
            }
        }
        paste("$command\n")
        pause()
        said("Clone into ~/projects").assertExists()
        assertEquals(JsonPrimitive("buoy"), fake.params("forge.repository").single()["name"])
        row("buoy").assertTextContains("Finds buoys")
        tag("find").assertTextContains(command, substring = true)
        compose.activityRule.scenario.recreate()
        awaitTag("find")
        settle()
        tag("find").assertTextContains(command, substring = true)
        fake.failNext("projects.clone", "network_failed", "GitHub could not be reached.")
        row("buoy").performClick()
        settle()
        compose.onNodeWithText("GitHub could not be reached.").assertExists()
        type("gh repo clone sample/tide-tables")
        compose.onNodeWithText("GitHub could not be reached.").assertDoesNotExist()
        type(command)
        row("buoy").performClick()
        settle()
        assertEquals(
            List(2) { buildJsonObject { put("url", "https://github.com/sample/buoy.git") } },
            fake.params("projects.clone"),
        )
    }

    @Test
    fun aRepositoryThatGitHubDoesNotShowCanStillBeCloned() = runTest {
        val fake = openAdding()
        fake.failNext("forge.repository", "not_found", "Not found")
        type("sample/hidden")
        pause()
        said("GitHub shows no such repository to office.").assertExists()
        fake.failNext("projects.clone", "network_failed", "GitHub could not be reached.")
        row("hidden").performClick()
        settle()
        compose.onNodeWithText("GitHub could not be reached.").assertExists()
        type("sample/hidden2")
        compose.onNodeWithText("GitHub could not be reached.").assertDoesNotExist()
        assertEquals(1, fake.params("projects.clone").size)
    }

    @Test
    fun aCloneArrivesInANewSession() = runTest {
        val fake = openAdding()
        type("tables")
        pause()
        row("tide-tables").performClick()
        settle()
        tag("find").assertDoesNotExist()
        tag("message").assertIsFocused().performTextInput("Keep writing")
        fake.tell(clone("running", name = "tide-tables-2", percent = 42, speed = 2048))
        settle()
        tag("incoming-folder").assertTextContains("tide-tables-2")
        said("Downloading · 42% · 2 KiB/s").assertExists()
        compose.mainClock.advanceTimeBy(10100)
        settle()
        said("No progress").assertExists()
        fake.tell(clone("running", name = "tide-tables-2", percent = 43))
        settle()
        said("No progress").assertDoesNotExist()
        fake.tell(clone("done", project = "tides"))
        settle()
        tag("clone-strip").assertExists()
        fake.answers("projects.toTrust") { buildJsonObject { put("holds", true) } }
        fake.change(FakeMachine.project("tides", "tide-tables", "/home/projects/tide-tables"))
        settle()
        tag("trust-step").assertExists()
        compose.onNodeWithText("/home/projects/tide-tables").assertExists()
        fake.change(FakeMachine.project("tides", "tide-tables", "/work/tide-tables"))
        settle()
        compose.onNodeWithText("/work/tide-tables").assertExists()
        compose.onNodeWithText("/home/projects/tide-tables").assertDoesNotExist()
        tap("trust-new")
        settle()
        newSessionIn("tide-tables")
        tag("message").assertTextContains("Keep writing")
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    private suspend fun TestScope.waitForClone(): FakeMachine {
        val fake = openAdding(FakeMachine.project())
        type("sample/tide-tables")
        pause()
        row("tide-tables").performClick()
        settle()
        fake.tell(clone("running", percent = 20))
        settle()
        tag("message").performTextInput("Check tides")
        tag("message").performKeyInput { pressKey(Key.Enter) }
        settle()
        tag("edit-clone").assertExists()
        assertTrue(fake.params("sessions.start").isEmpty())
        return fake
    }

    @Test
    fun aWaitingCloneKeepsTheAgentAndModelShownAtSend() = runTest {
        val own =
            FakeMachine.project().sessionData {
                putJsonObject("startAgent") {
                    put("agent", "two")
                    put("model", "b")
                    put("thinkingLevel", JsonNull)
                    put("fast", false)
                }
            }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(own, FakeMachine.settings()),
                agents = catalogue(capable("one", "models"), capable("two", "models")),
            )
        fake.features = features
        fake.models["one"] = fullList
        fake.models["two"] = fullList
        fake.answers("clones.subscribe") { clones() }
        fake.answers("projects.toTrust") { buildJsonObject { put("holds", false) } }
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        val form = machine.newSession
        form.open("p")
        testScheduler.runCurrent()
        machine.clones.write(CLONE, "Tables")
        form.edit("Check tides")
        val snapshot = machine.link.directory.snapshot.value
        val sent = form.choices(snapshot, snapshot.projectList(null))
        assertEquals("two", sent.agent?.id)
        assertEquals("b", sent.choice.model)
        assertTrue(checkNotNull(machine.clones.incoming).send(sent))
        form.close()
        fake.change(FakeMachine.project("tides", "Tables", "/work/tides"))
        fake.tell(clone("done", project = "tides"))
        testScheduler.runCurrent()
        val start = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("tides"), start["project"])
        assertEquals(JsonPrimitive("two"), start["agent"])
        assertEquals(JsonPrimitive("b"), start["model"])
        assertEquals(JsonPrimitive("ask"), start["mode"])
        assertEquals(JsonPrimitive("Check tides"), fake.params("sessions.send").single()["text"])
    }

    private suspend fun TestScope.finishWaitingClone(fake: FakeMachine) {
        settle()
        tag("edit-clone").assertExists()
        tag("message").assertTextContains("Check tides")
        assertTrue(fake.params("sessions.start").isEmpty())
        fake.tell(clone("done", project = "tides"))
        settle()
        fake.change(FakeMachine.project("tides", "Tables", "/work/tides"))
        settle()
        assertEquals(JsonPrimitive("tides"), fake.params("sessions.start").single()["project"])
        assertEquals(JsonPrimitive("Check tides"), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun proposedMessagesLeaveTheWaitingSendInItsClonedFolder() = runTest {
        val fake = waitForClone()
        compose.runOnIdle {
            val machine = shell.machines.value!!.single().sessions!!
            val form = machine.newSession
            assertTrue(checkNotNull(blocked(machine)).contains("Edit"))
            assertFalse(form.propose("p", "Fix issue 7", StartedFrom(false, 7)))
            assertFalse(form.propose("p", "Create an automation"))
            assertFalse(form.propose(null, "Check diagnostics"))
        }
        finishWaitingClone(fake)
    }

    @Test
    fun newSessionHereKeepsTheWaitingClone() = runTest {
        val fake = waitForClone()
        systemBack()
        settle()
        openSettings("projects")
        awaitTag("project-row-p")
        tap("project-row-p")
        settle()
        tap("new-session-here")
        finishWaitingClone(fake)
    }

    @Test
    fun anotherCloneCannotTakeAWaitingMessage() = runTest {
        val fake = waitForClone()
        systemBack()
        settle()
        fake.answers("projects.clone") { buildJsonObject { put("clone", SECOND) } }
        openSettings("projects")
        awaitTag("projects")
        tap("add-project")
        settle()
        type("harbour")
        pause()
        row("harbour-notes").performClick()
        settle()
        assertEquals(2, fake.params("projects.clone").size)
        fake.tell(clone("running"), clone("done", SECOND, "harbour-notes", project = "p"))
        finishWaitingClone(fake)
    }

    @Test
    fun choosingAnotherFolderMovesTheDraftAndIgnoresLateCompletion() = runTest {
        val fake = waitForClone()
        tap("edit-clone")
        settle()
        tap("new-project")
        tap("new-project-p")
        settle()
        fake.tell(clone("done", project = "tides"))
        fake.change(FakeMachine.project("tides", "Tables", "/work/tides"))
        settle()
        newSessionIn("Demo")
        tag("clone-strip").assertDoesNotExist()
        tag("message").assertTextContains("Check tides")
        assertTrue(fake.params("sessions.start").isEmpty())
        tap("start")
        settle()
        assertEquals(JsonPrimitive("p"), fake.params("sessions.start").single()["project"])
    }

    @Test
    fun returnSendsOnceWhenTheCloneAndFolderAreBothThere() = runTest {
        val fake = waitForClone()
        fake.tell(clone("done", project = "tides"))
        settle()
        assertTrue(fake.params("sessions.start").isEmpty())
        fake.change(FakeMachine.project("tides", "Tables", "/work/tides"))
        settle()
        fake.tell(clone("done", project = "tides"))
        settle()
        val start = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("tides"), start["project"])
        assertNull(start["worktree"])
        assertEquals(JsonPrimitive("Check tides"), fake.params("sessions.send").single()["text"])
        awaitTag("conversation")
    }

    @Test
    fun aBackgroundCloneKeepsItsNoticeUntilTrustIsAnswered() = runTest {
        val fake = waitForClone()
        systemBack()
        settle()
        fake.answers("projects.toTrust") { buildJsonObject { put("holds", true) } }
        fake.change(FakeMachine.project("tides", "Tables", "/work/tides"))
        fake.tell(clone("done", project = "tides"))
        settle()
        tag("trust-step").assertDoesNotExist()
        said("Needs your answer").assertExists()
        tap("open-clone-draft")
        settle()
        tag("trust-step").assertExists()
        assertTrue(fake.params("sessions.start").isEmpty())
        tap("distrust-new")
        settle()
        tag("open-clone-draft").assertDoesNotExist()
        assertEquals(JsonPrimitive("tides"), fake.params("sessions.start").single()["project"])
        assertEquals(JsonPrimitive("Check tides"), fake.params("sessions.send").single()["text"])
    }

    @Test
    fun aWaitingMessageFollowsTheComputerAfterReconnectingAndLeavingTheForm() = runTest {
        val fake = waitForClone()
        systemBack()
        settle()
        tap("open-clone-draft")
        settle()
        tag("edit-clone").assertExists()
        systemBack()
        settle()
        fake.change(FakeMachine.project("tides", "Tables", "/work/tides"))
        settle()
        assertTrue(fake.params("sessions.start").isEmpty())
        fake.drop()
        settle()
        fake.answers("clones.subscribe") { clones(clone("done", project = "tides")) }
        fake.connect()
        settle()
        assertEquals(JsonPrimitive("tides"), fake.params("sessions.start").single()["project"])
        assertEquals(1, fake.params("sessions.send").size)
        tag("conversation").assertDoesNotExist()
    }

    @Test
    fun aLostCloneDoesNotSendEvenIfAnOldCompletionTurnsUp() = runTest {
        val fake = waitForClone()
        fake.drop()
        settle()
        fake.connect()
        settle()
        said("outcome is unknown").assertExists()
        tag("edit-clone").assertDoesNotExist()
        fake.tell(clone("done", project = "p"))
        settle()
        tag("message").assertTextContains("Check tides")
        assertTrue(fake.params("sessions.start").isEmpty())
        tap("new-project")
        tap("new-project-p")
        settle()
        newSessionIn("Demo")
        tag("clone-strip").assertDoesNotExist()
        tag("message").assertTextContains("Check tides")
    }

    @Test
    fun cancellingAWaitingCloneRestoresTheComposer() = runTest {
        val fake = waitForClone()
        tap("stop-draft-clone")
        settle()
        assertEquals(JsonPrimitive(CLONE), fake.params("clones.cancel").single()["clone"])
        fake.tell(clone("cancelled"))
        settle()
        tag("message").assertTextContains("Check tides").performTextReplacement("Still here")
        tag("retry-draft-clone").assertExists()
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun editAndFailureKeepTheMessageAndRetryNeedsAnotherSend() = runTest {
        val fake = waitForClone()
        tap("edit-clone")
        settle()
        tag("message").assertTextContains("Check tides").performTextReplacement("Later")
        tap("start")
        settle()
        fake.tell(
            clone("failed", code = "git_failed", message = "Stopped", details = "First\nLast")
        )
        settle()
        tap("clone-details")
        said("First\nLast").assertExists()
        dialogBack()
        fake.answers("projects.clone") { buildJsonObject { put("clone", SECOND) } }
        tap("retry-draft-clone")
        settle()
        fake.tell(clone("done", project = "p"))
        settle()
        said("outcome is unknown").assertDoesNotExist()
        fake.tell(clone("done", project = "p"), clone("cancelled", id = SECOND))
        settle()
        tag("message").assertTextContains("Later")
        said("Cloning stopped").assertExists()
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun aNameFindsFoldersProjectsAndOwnRepositories() = runTest {
        val fake =
            openAdding(FakeMachine.project("h", "Harbour", "/work/harbour")) {
                answers("projects.places") {
                    places(
                        before = listOf(folder("/home/old/harbour-map"), folder("/home/bay")),
                        inUsual = listOf(folder("/home/projects/new-harbour")),
                    )
                }
            }
        type("harbour")
        pause()
        tag("found-/home/old/harbour-map").assertExists()
        tag("found-/home/projects/new-harbour").assertExists()
        tag("found-/home/bay").assertDoesNotExist()
        row("harbour-notes").assertExists()
        compose.onNodeWithText("Private", useUnmergedTree = true).assertExists()
        row("tide-tables").assertExists()
        tap("found-/work/harbour")
        settle()
        assertTrue(fake.params("projects.add").isEmpty())
        newSessionIn("Harbour")
    }

    @Test
    fun theSearchAsksForWhatIsNotLoaded() = runTest {
        openAdding {
            answers("forge.repositories") { params ->
                if ("query" in params) page(repository("tide-clock"))
                else page(tides, notes, next = "2")
            }
        }
        type("tide")
        row("tide-tables").assertExists()
        pause()
        row("tide-clock").assertExists()
    }

    @Test
    fun aRepositoryThatIsAProjectOpensIt() = runTest {
        val fake =
            openAdding(FakeMachine.project("tides", "tide-tables", "/tides")) {
                answers("projects.repositories") {
                    buildJsonObject {
                        putJsonArray("projects") {
                            addJsonObject {
                                put("project", "tides")
                                put("owner", "Sample")
                                put("name", "Tide-Tables")
                            }
                        }
                    }
                }
            }
        type("sample/tide-tables")
        pause()
        compose.onNodeWithText("Already added · Public", useUnmergedTree = true).assertExists()
        fake.change(FakeMachine.project("tides", "tide-tables", "/tides", archived = true))
        settle()
        row("tide-tables").assertDoesNotExist()
        fake.change(FakeMachine.project("tides", "tide-tables", "/tides"))
        settle()
        row("tide-tables").performClick()
        settle()
        assertTrue(fake.params("projects.clone").isEmpty())
        newSessionIn("tide-tables")
    }

    @Test
    fun aTypedPathShowsTheFoldersItMayMean() = runTest {
        fun entry(name: String, readable: Boolean = true) = buildJsonObject {
            put("name", name)
            put("git", false)
            put("link", false)
            put("readable", readable)
        }
        val fake = openAdding {
            folders["/srv"] =
                folderResult(
                    "/srv",
                    null,
                    entry("bay-old"),
                    entry("bay"),
                    entry("pier"),
                    entry("bay-locked", readable = false),
                )
        }
        type("/srv/bay")
        compose.onNodeWithText("Looking…").assertExists()
        pause()
        tag("found-/srv/bay-old").assertExists()
        tag("found-/srv/pier").assertDoesNotExist()
        tag("found-/srv/bay-locked").assertIsNotEnabled()
        type("/srv/none")
        compose.onNodeWithText("There is no such folder.").assertExists()
        type("/srv/bay")
        tap("found-/srv/bay")
        settle()
        assertEquals(JsonPrimitive("/srv/bay"), fake.params("projects.add").single()["path"])
        assertTrue(fake.params("forge.repositories").isEmpty())
    }

    @Test
    fun aTypedFolderShowsItselfAndWhatItHolds() = runTest {
        openAdding {
            folders["~/work/"] =
                folderResult(
                    "/home/work",
                    "/home",
                    buildJsonObject {
                        put("name", "bay")
                        put("git", false)
                        put("link", false)
                        put("readable", true)
                    },
                )
        }
        type("~/work/")
        pause()
        tag("found-/home/work").assertTextEquals("work", "~/work")
        tag("found-/home/work/bay").assertTextEquals("bay", "~/work/bay")
    }

    @Test
    fun aNameMakesANewFolderInTheUsualPlace() = runTest {
        val fake = openAdding {
            answers("projects.places") {
                places(usual = "~/code", inUsual = listOf(folder("/home/code/taken")))
            }
        }
        for (none in listOf("-x", "..", "taken")) {
            type(none)
            tag("make-folder").assertDoesNotExist()
        }
        type("My game")
        compose.onNodeWithText("~/code/My game").assertExists()
        fake.failNext("projects.create", "already_exists", "Taken")
        tap("make-folder")
        settle()
        said("There is already something named My game in ~/code.").assertExists()
        tap("make-folder")
        settle()
        assertEquals(2, fake.params("projects.create").size)
        assertEquals(JsonPrimitive("My game"), fake.params("projects.create").last()["name"])
        newSessionIn("My game")
    }

    /** A computer whose usual folder holds [taken], and that says which names are free there. */
    private suspend fun TestScope.openNaming(
        vararg taken: String,
        prepare: FakeMachine.() -> Unit = {},
    ) =
        openAdding(features = features + NEW_FOLDER_COMMIT) {
            answers("projects.places") {
                places(inUsual = taken.map { folder("/home/projects/$it") })
            }
            answers("projects.freeName") { params ->
                val name = params.getValue("name").jsonPrimitive.content
                val free = (sequenceOf(name) + (2..99).asSequence().map { "$name-$it" })
                buildJsonObject { put("name", free.first { it !in taken }) }
            }
            prepare()
        }

    private fun FakeMachine.made() =
        params("projects.create").map { it.getValue("name").jsonPrimitive.content }

    @Test
    fun aTakenNameIsOfferedWithANumberOnceThatIsKnown() = runTest {
        val fake = openNaming("site", "site-2")
        type("sit")
        type("site")
        tag("make-folder").assertDoesNotExist()
        assertTrue(fake.params("projects.freeName").isEmpty())
        pause()
        tag("found-/home/projects/site").assertExists()
        tag("make-folder")
            .assertTextContains("Make a new folder site-3")
            .assertTextContains("~/projects/site-3")
        pause()
        assertEquals(
            listOf(buildJsonObject { put("name", "site") }),
            fake.params("projects.freeName"),
        )
        tap("make-folder")
        settle()
        assertEquals(listOf("site-3"), fake.made())
        newSessionIn("site-3")
    }

    @Test
    fun aRefusedNameIsMadeWithANumberByTheSecondPress() = runTest {
        val fake =
            openNaming("site") {
                answers("projects.places") { places() }
                failNext("projects.create", "already_exists", "Taken")
            }
        type("site")
        tap("make-folder")
        settle()
        said("There is already something named site in ~/projects. Press again to make site-2.")
            .assertExists()
        tag("find").assertTextContains("site")
        tag("make-folder").assertTextContains("~/projects/site-2")
        tap("make-folder")
        settle()
        assertEquals(listOf("site", "site-2"), fake.made())
        newSessionIn("site-2")
    }

    @Test
    fun withoutAFreeNameTheTypedOneStands() = runTest {
        val fake = openNaming()
        fake.failNext("projects.freeName", "already_exists", "All are taken")
        type("site")
        pause()
        tag("make-folder").assertTextContains("~/projects/site")
        fake.failNext("projects.create", "already_exists", "Taken")
        fake.failNext("projects.freeName", "already_exists", "All are taken")
        tap("make-folder")
        settle()
        said("There is already something named site in ~/projects. Choose another name.")
            .assertExists()
    }

    @Test
    fun aLateAnswerForAnOlderNameChangesNothing() = runTest {
        val fake = openNaming("site")
        val gate = fake.hold("projects.freeName")
        type("site")
        pause()
        type("other")
        gate.complete(Unit)
        settle()
        tag("make-folder").assertTextContains("~/projects/other")
        pause()
        tag("make-folder").assertTextContains("~/projects/other")
        type("site")
        tag("make-folder").assertDoesNotExist()
    }

    private suspend fun TestScope.goOnWithoutACommit(
        reason: String,
        vararg words: String,
        message: String? = null,
    ) {
        val fake = openNaming {
            noCommit = buildJsonObject {
                put("reason", reason)
                if (message != null) put("message", message)
            }
        }
        type("site")
        tap("make-folder")
        settle()
        compose.onNodeWithText("No first commit yet").assertExists()
        for (part in words) said(part).assertExists()
        assertControls()
        fake.drop()
        settle()
        tag("first-commit-go-on").assertIsNotEnabled()
        for (part in words) said(part).assertExists()
        fake.connect()
        settle()
        tap("first-commit-go-on")
        settle()
        newSessionIn("site")
    }

    @Test
    fun aNewFolderWithoutGitSaysSoBeforeTheSessionOpens() = runTest {
        goOnWithoutACommit("no-git", "Git is missing or did not start on office.")
    }

    @Test
    fun aNewFolderWhoseCommitWasRefusedSaysWhyBeforeTheSessionOpens() = runTest {
        val words = "Git could not make the first commit"
        goOnWithoutACommit("failed", words, "error: not today", message = "error: not today")
    }

    @Test
    fun aReasonFromANewerServerIsShownAsAFailure() = runTest {
        goOnWithoutACommit("from-later", "Git could not make the first commit")
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-mdpi", fontScale = 2f)
    fun withoutANameForGitTheCommandsAreWithinReachAndTrustComesAfter() = runTest {
        val fake = openNaming {
            noCommit = buildJsonObject { put("reason", "identity") }
            answers("projects.toTrust") { buildJsonObject { put("holds", true) } }
        }
        type("site")
        tag("find-project").performScrollToNode(hasTestTag("make-folder"))
        tap("make-folder")
        settle()
        said("Git on office does not know your name and email address").assertExists()
        for ((copy, command) in
            listOf(
                "copy-git-name" to "git config --global user.name \"Your Name\"",
                "copy-git-address" to "git config --global user.email \"you@example.com\"",
            )) {
            tag(copy).performScrollTo().assertIsDisplayed().performClick()
            val clipboard = compose.activity.getSystemService(ClipboardManager::class.java)
            assertEquals(command, clipboard.primaryClip!!.getItemAt(0).text)
        }
        tag("first-commit-go-on").performScrollTo().assertIsDisplayed().performClick()
        settle()
        compose.onNodeWithText("Trust this folder?").assertExists()
        assertEquals(listOf("site"), fake.made())
    }

    @Test
    fun goingBackFromAFolderWithoutACommitLeavesItInTheList() = runTest {
        val fake = openNaming { noCommit = buildJsonObject { put("reason", "identity") } }
        type("site")
        tap("make-folder")
        settle()
        tap("back")
        settle()
        tag("project-row-${fake.added}").assertExists()
        tag("new-project").assertDoesNotExist()
    }

    @Test
    fun aWrongAddressSaysSoAndOffersNothing() = runTest {
        openAdding()
        type("https://github.com/settings/keys")
        said("This GitHub address does not name a repository.").assertExists()
        compose.onNodeWithText("Clone into", substring = true).assertDoesNotExist()
        type("https://github.com/other/app/pull/12")
        tag("repository-other/app").assertExists()
    }

    @Test
    fun withoutASignInTheAppsOwnIsOfferedAndTheListFollows() = runTest {
        val fake = openAdding()
        fake.failNext("forge.repositories", "forge_signed_out", "gh is not signed in.")
        fake.failNext("forge.repository", "forge_signed_out", "gh is not signed in.")
        tag("no-repositories").assertDoesNotExist()
        type("sample/tide-tables")
        pause()
        said("gh is not signed in. You can still clone it.").assertExists()
        tag("find-project").performScrollToNode(hasTestTag("no-repositories"))
        tap("repositories-sign-in")
        tap("github-start")
        settle()
        fake.signInChange(
            fake.forge.example("signIn").getValue("run"),
            "state" to "signed-in",
            "login" to "octocat",
            "git" to "set-up",
        )
        settle()
        tap("github-done")
        settle()
        row("tide-tables").assertTextContains("Tide tables for small harbours")
        assertEquals(JsonPrimitive(true), fake.params("forge.repositories").last()["refresh"])
    }

    @Test
    fun aCloneThatFailedWhileAwayOffersAnotherTry() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = features
        fake.answers("clones.subscribe") { clones() }
        fake.answers("projects.clone") { buildJsonObject { put("clone", CLONE) } }
        fake.connect()
        val worker = StandardTestDispatcher(testScheduler)
        suspend fun reopen(): MachineSessions {
            val list = ProjectsToBring(backgroundScope, app, worker).also { it.load() }
            return MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                worker,
                machineId = "m",
                toBring = list,
            )
        }
        val first = reopen()
        testScheduler.runCurrent()
        first.clones.begin(
            first.connection!!,
            CloneRequest("https://github.com/sample/tide-tables.git"),
        )
        testScheduler.runCurrent()
        first.cancel()
        val message = "GitHub could not be reached."
        fake.answers("clones.subscribe") {
            clones(clone("failed", code = "network_failed", message = message))
        }
        val again = reopen()
        app.sessions = { _, _ -> again }
        openSavedMachine()
        settle()
        tap("place-SESSIONS")
        settle()
        said(message).assertExists()
        tag("clone-again").assertTextContains("Try again").assertIsEnabled()
        tap("dismiss-clone")
        settle()
        val dismissed = reopen()
        testScheduler.runCurrent()
        assertTrue(dismissed.clones.known?.single()?.state is CloneState.Failed)
        assertTrue(dismissed.clones.open.isEmpty())
    }

    @Test
    @Config(qualifiers = "w560dp-h360dp-land-mdpi")
    fun cloneActionsAndListsStayReachableInLandscape() = runTest {
        val fake = connected(FakeMachine.project(), FakeMachine.session("s1"))
        fake.tell(clone("running"), clone("running", SECOND))
        settle()
        fake.tell(
            clone("failed", code = "network_failed", message = "GitHub could not be reached."),
            clone(
                "failed",
                SECOND,
                "tide-tables-2",
                code = "network_failed",
                message = "The connection was lost.",
            ),
        )
        settle()
        fun checkPage(row: String) {
            val retry =
                compose.onNode(
                    hasTestTag("clone-again") and hasAnyAncestor(hasTestTag("clone-$SECOND"))
                )
            retry.performScrollTo().assertIsDisplayed()
            tag(row).performScrollTo().assertIsDisplayed()
        }
        checkPage("session-s1")
        openSettings("projects")
        awaitTag("projects")
        checkPage("project-row-p")
    }

    @Test
    fun aCloneStaysVisibleElsewhereWithCancelAndTryAgain() = runTest {
        val fake = openAdding(FakeMachine.project())
        type("sample/tide-tables")
        pause()
        row("tide-tables").performClick()
        settle()
        fake.tell(clone("running"))
        settle()
        systemBack()
        settle()
        tag("clone-$CLONE").assertExists()
        tap("cancel-clone")
        settle()
        assertEquals(
            CLONE,
            fake.params("clones.cancel").single().getValue("clone").jsonPrimitive.content,
        )
        fake.tell(
            clone(
                "failed",
                name = "tide-tables-2",
                code = "network_failed",
                message = "GitHub could not be reached.",
            )
        )
        settle()
        compose.onNodeWithText("GitHub could not be reached.").assertExists()
        fake.answers("projects.clone") { buildJsonObject { put("clone", SECOND) } }
        tap("clone-again")
        settle()
        assertNull(fake.params("projects.clone").last()["name"])
        tag("clone-$CLONE").assertDoesNotExist()
        fake.tell(clone("running", id = SECOND))
        settle()
        tag("clone-$SECOND").assertExists()
        fake.tell(clone("cancelled", id = SECOND))
        settle()
        tag("clone-$SECOND").assertDoesNotExist()
    }

    @Test
    fun newSessionLeadsThereAndGoesOnWithTheProject() = runTest {
        connected(FakeMachine.project())
        tap("new-session")
        settle()
        tap("new-project")
        tap("new-project-add")
        settle()
        type("My game")
        tap("make-folder")
        settle()
        newSessionIn("My game")
    }

    @Test
    fun theTextStaysThroughARecreation() = runTest {
        openAdding()
        type("My game")
        compose.activityRule.scenario.recreate()
        awaitTag("find")
        tag("find").assertTextContains("My game")
    }

    @Test
    fun aServerWithoutPlacesStillTakesNamesAndRepositories() = runTest {
        val fake = openAdding(features = older)
        assertTrue(fake.params("projects.places").isEmpty())
        type("sample/other")
        pause()
        assertTrue(fake.params("forge.repository").isEmpty())
        row("other").assertExists()
        type("My game")
        pause()
        assertTrue(fake.params("projects.freeName").isEmpty())
        tap("make-folder")
        settle()
        assertTrue(fake.params("projects.toTrust").isEmpty())
        newSessionIn("My game")
    }

    @Test
    fun anOlderServerGetsTheAddressAlone() = anOlderServerGetsTheAddressOf("sample/tide-tables")

    @Test
    fun anOlderServerGetsTheAddressInACloneCommand() =
        anOlderServerGetsTheAddressOf("gh repo clone sample/tide-tables -- --depth 1")

    private fun anOlderServerGetsTheAddressOf(text: String) = runTest {
        val fake = openAdding(features = emptyList())
        type("game")
        tag("make-folder").assertDoesNotExist()
        type(text)
        pause()
        assertTrue(fake.params("forge.repositories").isEmpty())
        assertTrue(fake.params("projects.repositories").isEmpty())
        row("tide-tables").performClick()
        settle()
        assertEquals(
            buildJsonObject {
                put("url", "https://github.com/sample/tide-tables.git")
                put("parent", "/home")
                put("name", "tide-tables")
            },
            fake.params("projects.clone").single(),
        )
    }
}
