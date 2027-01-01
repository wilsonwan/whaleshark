package io.github.wilsonwan.whaleshark

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment

internal fun folderResult(
    path: String = "/home",
    project: String? = null,
    vararg entries: JsonObject,
) = buildJsonObject {
    put("path", path)
    put("parent", if (path == "/") null else path.substringBeforeLast('/').ifEmpty { "/" })
    put("home", "/home")
    if (project != null) put("project", project)
    put("entries", JsonArray(entries.toList()))
    put("truncated", false)
}

class ProjectsScreenTest : ShellFixture() {
    private suspend fun TestScope.openProjects(
        vararg entities: JsonObject,
        features: List<String> = emptyList(),
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, entities.toList())
        fake.features = features
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        openSettings("projects")
        awaitTag("projects")
        return fake
    }

    private fun twice(name: String) {
        val click = tag(name).fetchSemanticsNode().config[SemanticsActions.OnClick].action!!
        compose.runOnIdle { repeat(2) { assertTrue(click()) } }
    }

    private fun enter(name: String) {
        tag(name).performClick().performKeyInput { pressKey(Key.Enter) }
    }

    @Test
    fun sheetsFollowTheDirectoryAndOnlyWriteDeliberateChanges() = runTest {
        val path = "/" + "abc".repeat(60) + "\n\u202E"
        val fake =
            openProjects(
                FakeMachine.project(),
                FakeMachine.project("b", "apple", "/b", "untrusted"),
                FakeMachine.project("a", "Apple", path, "trusted"),
                FakeMachine.project("old", "Older", "/old", null),
            )
        assertEquals(
            listOf("a", "b", "p", "old"),
            fake.directory.snapshot.value.projects().map { it.id },
        )
        tag("project-row-a")
            .assertContentDescriptionEquals("Apple, /" + "abc".repeat(60) + "⟨U+000A⟩⟨U+202E⟩")
        tag("project-row-b").assertContentDescriptionEquals("apple, /b")
        tag("project-row-p").assertContentDescriptionEquals("Demo, /demo")
        assertControls()
        tap("project-row-old")
        tag("project-trust").assertDoesNotExist()
        tap("back")
        tap("project-row-p")
        tag("project-trust").assertTextContains("Ask first")
        tap("project-trust")
        tag("trust-ask").assertIsSelected()
        assertControls()
        compose.activityRule.scenario.recreate()
        awaitTag("trust-ask")
        testScheduler.runCurrent()
        assertTrue(fake.params("projects.setTrust").isEmpty())
        fake.failNext("projects.setTrust", "later", "Try\nagain")
        twice("trust-trusted")
        testScheduler.runCurrent()
        compose.onNodeWithText("Try again").assertExists()
        tag("project-trust").assertTextContains("Ask first")
        fake.publishProjects = false
        tap("project-trust")
        tap("trust-trusted")
        testScheduler.runCurrent()
        tag("project-trust").assertTextContains("Ask first")
        fake.change(FakeMachine.project(trust = "trusted"))
        testScheduler.runCurrent()
        tag("project-trust").assertTextContains("Allowed")
        assertEquals(2, fake.params("projects.setTrust").size)
        tap("menu-Demo")
        tap("rename-project")
        tag("rename").assertTextContains("Demo").performTextReplacement(" Demo  ")
        tag("rename-submit").assertIsNotEnabled()
        enter("rename")
        tag("rename").performTextReplacement("a\u0085")
        tag("rename-submit").assertIsNotEnabled()
        tag("rename").performTextReplacement("x".repeat(1001))
        tag("rename-submit").assertIsNotEnabled()
        tag("rename").performTextReplacement("  Work  ")
        RuntimeEnvironment.setQualifiers("w840dp-h650dp")
        compose.activityRule.scenario.recreate()
        awaitTag("rename")
        tag("rename").assertTextContains("  Work  ")
        fake.failNext("projects.rename", "not_allowed", "Refused")
        enter("rename")
        testScheduler.runCurrent()
        compose.onNodeWithText("Refused").assertExists()
        assertEquals(JsonPrimitive("Work"), fake.params("projects.rename").single()["name"])
        fake.publishProjects = true
        twice("rename-submit")
        testScheduler.runCurrent()
        tag("rename").assertDoesNotExist()
        tap("back")
        tag("project-row-p").assertContentDescriptionEquals("Work, /demo")
        assertEquals(2, fake.params("projects.rename").size)
        fake.drop()
        testScheduler.runCurrent()
        compose.onNodeWithText("Not up to date · Not connected").assertExists()
        tag("add-project").assertIsNotEnabled()
        tap("project-row-p")
        tag("project-trust").assertDoesNotExist()
        tag("new-session-here").assertDoesNotExist()
        tap("menu-Work")
        tag("rename-project").assertIsNotEnabled()
    }

    @Test
    fun permissionAndEmptyDirectory() = runTest {
        openProjects()
        compose.onNodeWithText("No folders on office yet.").assertExists()
        val saved = shell.machines.value!!.single()
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(listOf(saved.entry.copy(addresses = listOf(Address("192.168.1.3", 22)))))
        shell.load()
        assertNull(shell.machines.value!!.single().sessions)
        compose.onNodeWithText("Needs access to your local network").assertExists()
        tag("add-project").assertIsNotEnabled()
        compose.onNodeWithText("No folders on office yet.").assertDoesNotExist()
    }

    private fun openFolders() {
        tap("add-project")
        tap("look-elsewhere")
    }

    @Test
    fun navigationMarksEnterAndListingFailures() = runTest {
        val fake = openProjects()
        val entry = buildJsonObject {
            put("name", "git\t\u200b")
            put("git", true)
            put("link", true)
            put("readable", true)
            put("project", "p")
        }
        val locked = entry.changed {
            put("name", "private")
            put("readable", false)
        }
        val home = folderResult("/home", null, entry, locked).changed { put("truncated", true) }
        fake.folders[null] = home
        fake.folders["/home"] = home
        fake.folders["/"] = folderResult("/", null, entry)
        fake.folders["/git\t\u200b"] = folderResult("/real")
        fake.folders["/real"] = folderResult("/real")
        fake.folders["~/alias "] = folderResult("/real")
        openFolders()
        tag("folder-loading").assertExists()
        tag("folder-add").assertIsNotEnabled()
        testScheduler.runCurrent()
        assertEquals(buildJsonObject { put("hidden", false) }, fake.params("folders.list").single())
        tag("folder-0")
            .assertContentDescriptionEquals(
                "git⟨U+0009⟩⟨U+200B⟩, Git repository, Link, already added"
            )
        tag("folder-1")
            .assertIsNotEnabled()
            .assertContentDescriptionEquals(
                "private, Git repository, Link, already added, No access"
            )
        compose
            .onNodeWithText("Some folders are not shown. Type a path to open one.")
            .assertExists()
        assertControls()
        tap("folder-up")
        testScheduler.runCurrent()
        tag("folder-up").assertIsNotEnabled()
        tap("folder-0")
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("/git\t\u200b"), fake.params("folders.list").last()["path"])
        compose.onNodeWithText("No folders here. Hidden folders are not shown.").assertExists()
        tap("show-hidden")
        testScheduler.runCurrent()
        compose.onNodeWithText("No folders here").assertExists()
        tap("folder-home")
        testScheduler.runCurrent()
        tag("folder").assertTextContains("/home")
        for (path in listOf("relative", "/bad\u0000", "/" + "🦈".repeat(4096))) {
            tag("folder").performTextReplacement(path)
            tag("folder-submit").assertIsNotEnabled()
            tag("folder-add").assertIsNotEnabled()
        }
        assertEquals(5, fake.params("folders.list").size)
        fake.failNext("folders.list", "too_large", "Too big")
        tag("folder").performTextReplacement("~/alias ")
        enter("folder")
        testScheduler.runCurrent()
        compose.onNodeWithText("Too big").assertExists()
        tag("folder-0").assertDoesNotExist()
        tag("folder-add").assertIsNotEnabled()
        tag("folder-up").assertIsEnabled()
        tag("folder-home").assertIsEnabled()
        tap("folder-retry")
        testScheduler.runCurrent()
        assertEquals(
            buildJsonObject {
                put("path", "~/alias ")
                put("hidden", true)
            },
            fake.params("folders.list").last(),
        )
        tag("folder").assertTextContains("/real")
        tag("folder-add").assertIsEnabled()
        val back = { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.runOnUiThread(back)
        tag("find").assertExists()
        compose.runOnUiThread(back)
        tag("add-project").assertExists()
        tap("back")
        tag("home").assertExists()
    }

    @Test
    fun addedProjectAppearsOnceAndIsAvailableInNewSession() = runTest {
        val fake = openProjects(FakeMachine.project())
        fake.folders[null] = folderResult("/added")
        openFolders()
        testScheduler.runCurrent()
        tag("folder-add").assertIsEnabled()
        val gate = fake.hold("projects.add")
        twice("folder-add")
        testScheduler.runCurrent()
        compose.activityRule.scenario.recreate()
        awaitTag("folder-add")
        tag("folder-add").assertIsNotEnabled()
        assertEquals(1, fake.params("folders.list").size)
        assertEquals(JsonPrimitive("/added"), fake.params("projects.add").single()["path"])
        gate.complete(Unit)
        testScheduler.runCurrent()
        tag("new-project").assertContentDescriptionEquals("Folder: added").performClick()
        tag("new-project-added-2").assertExists()
        assertTrue(fake.params("projects.setTrust").isEmpty())
    }

    @Test
    fun duplicatesWaitForTheMatchingProjectAndKeepTheRefusalVisible() = runTest {
        val fake = openProjects(FakeMachine.project("wrong", "home", "/elsewhere"))
        fake.folders[null] = folderResult()
        fake.folders["/home"] = folderResult("/home", "right")
        fake.failNext("projects.add", "already_added", "Already there")
        openFolders()
        testScheduler.runCurrent()
        tap("folder-add")
        testScheduler.runCurrent()
        compose.onNodeWithText("Already there").assertExists()
        tag("folder-add").assertIsNotEnabled()
        tag("folder-open").assertDoesNotExist()
        fake.change(FakeMachine.project("right", "New name", "/home"))
        testScheduler.runCurrent()
        tap("folder-open")
        compose.onNodeWithText("New name").assertExists()
        tap("back")
        tap("back")
        tap("back")
        openFolders()
        testScheduler.runCurrent()
        compose.onNodeWithText("/home is already added.").assertExists()
        tag("folder-add").assertIsNotEnabled()
        tag("folder-open").assertIsEnabled()
        assertEquals(1, fake.params("projects.add").size)
    }

    @Test
    fun anEditSurvivesFoldingAndARetryCannotAddAnUnlistedPath() = runTest {
        val fake = openProjects()
        fake.folders[null] = folderResult()
        fake.folders["/home"] = folderResult()
        val gate = fake.hold("folders.list")
        openFolders()
        testScheduler.runCurrent()
        tag("folder").performTextReplacement("~/work")
        RuntimeEnvironment.setQualifiers("w600dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("folder")
        gate.complete(Unit)
        testScheduler.runCurrent()
        tag("folder").assertTextContains("~/work")
        tag("folder-add").assertIsNotEnabled()
        assertEquals(1, fake.params("folders.list").size)
        fake.drop()
        testScheduler.runCurrent()
        tag("folder-submit").assertIsNotEnabled()
        tag("show-hidden").assertIsNotEnabled()
        fake.connect()
        testScheduler.runCurrent()
        tag("folder").assertTextContains("~/work")
        tag("folder-add").assertIsNotEnabled()
        tag("folder").performTextReplacement("/home")
        fake.failNext("projects.add", "already_added", "Duplicate")
        fake.failNext("folders.list", "timed_out", "Waited too long")
        tap("folder-add")
        testScheduler.runCurrent()
        compose.onNodeWithText("Duplicate").assertExists()
        tag("folder-retry").assertExists()
        fake.change(FakeMachine.project(path = "/home"))
        testScheduler.runCurrent()
        tag("folder-open").assertIsEnabled()
        tag("folder-add").assertIsNotEnabled()
    }

    @Test
    fun aListingIdCannotOpenAProjectAtAnotherPath() = runTest {
        val fake = openProjects(FakeMachine.project("wrong", "home", "/elsewhere"))
        fake.folders[null] = folderResult("/home", "wrong")
        openFolders()
        testScheduler.runCurrent()
        tag("folder-add").assertIsNotEnabled()
        tag("folder-open").assertDoesNotExist()
        fake.change(FakeMachine.project("right", "Here", "/home"))
        testScheduler.runCurrent()
        tap("folder-open")
        compose.onNodeWithText("Here").assertExists()
    }

    @Test
    fun aDuplicateRefreshCannotRedirectOpenToAnotherRealPath() = runTest {
        val fake = openProjects(FakeMachine.project("other", "Other", "/other"))
        fake.folders[null] = folderResult()
        fake.folders["/home"] = folderResult("/other", "other")
        fake.failNext("projects.add", "already_added", "Duplicate")
        openFolders()
        testScheduler.runCurrent()
        tap("folder-add")
        testScheduler.runCurrent()
        compose.onNodeWithText("Duplicate").assertExists()
        tag("folder-open").assertDoesNotExist()
        tag("folder").assertTextContains("/home")
        tag("folder-add").assertIsNotEnabled()
        fake.change(FakeMachine.project("right", "Original", "/home"))
        testScheduler.runCurrent()
        tap("folder-open")
        compose.onNodeWithText("Original").assertExists()
    }

    @Test
    fun aDuplicateListingIdNeedsTheExactDirectoryPath() = runTest {
        val fake = openProjects(FakeMachine.project("wrong", "home", "/elsewhere"))
        fake.folders[null] = folderResult()
        fake.folders["/home"] = folderResult("/home", "wrong")
        fake.failNext("projects.add", "already_added", "Duplicate")
        openFolders()
        testScheduler.runCurrent()
        tap("folder-add")
        testScheduler.runCurrent()
        compose.onNodeWithText("/home is already added.").assertExists()
        tag("folder-open").assertDoesNotExist()
        fake.change(FakeMachine.project("wrong", "Moved", "/home"))
        testScheduler.runCurrent()
        tap("folder-open")
        compose.onNodeWithText("Moved").assertExists()
    }

    @Test
    fun dismissingALostAddWarningNeverRepeatsTheWrite() = runTest {
        val fake = openProjects()
        fake.folders[null] = folderResult()
        fake.folders["/home"] = folderResult()
        fake.publishProjects = false
        val gate = fake.hold("projects.add")
        openFolders()
        testScheduler.runCurrent()
        tap("folder-add")
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        fake.restart()
        gate.complete(Unit)
        testScheduler.runCurrent()
        val warning = compose.onNodeWithText("The connection was lost. The outcome is unknown.")
        warning.assertExists()
        tag("folder-add").assertIsNotEnabled()
        assertControls()
        tap("dismiss-add-error")
        warning.assertDoesNotExist()
        tag("folder-add").assertIsEnabled()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("projects.add").size)
    }

    @Test
    fun anotherDeviceFinishingTheArchiveClearsThePreviousFailure() = runTest {
        val fake = openProjects(FakeMachine.project(), features = listOf("folder-archive"))
        tap("project-row-p")
        fake.failNext("projects.setArchived", "failed", "No room.")
        tap("archive-folder")
        testScheduler.runCurrent()
        val failure = compose.onNodeWithText("No room.", substring = true)
        failure.assertExists()
        fake.change(FakeMachine.project(archived = true))
        testScheduler.runCurrent()
        tag("archive-folder").assertTextEquals("Bring back")
        failure.assertDoesNotExist()
        fake.change(FakeMachine.project())
        testScheduler.runCurrent()
        tag("archive-folder").assertTextEquals("Archive folder")
        failure.assertDoesNotExist()
        assertEquals(1, fake.params("projects.setArchived").size)
    }

    @Test
    fun aFailedArchiveStaysOnThePageAndCanBeRetriedOnce() = runTest {
        val fake =
            openProjects(
                FakeMachine.project(),
                FakeMachine.session("s"),
                features = listOf("folder-archive"),
            )
        tap("project-row-p")
        val gate = fake.stall("projects.setArchived")
        fake.failNext("projects.setArchived", "not_allowed", "Storage is full.")
        twice("archive-folder")
        testScheduler.runCurrent()
        tag("archive-folder").assertIsNotEnabled()
        tag("new-session-here").assertExists()
        assertEquals(1, fake.params("projects.setArchived").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        compose.onNodeWithText("Storage is full.", substring = true).assertExists()
        tag("new-session-here").assertExists()
        tag("archive-folder").assertIsEnabled().performClick()
        testScheduler.runCurrent()
        tag("project-page").assertExists()
        tag("new-session-here").assertDoesNotExist()
        compose.onNodeWithText("Storage is full.", substring = true).assertDoesNotExist()
        tag("archive-folder").assertTextEquals("Bring back").performClick()
        testScheduler.runCurrent()
        tag("new-session-here").assertExists()
        assertEquals(3, fake.params("projects.setArchived").size)
        assertTrue(fake.params("projects.removal").isEmpty())
        assertTrue(fake.params("projects.remove").isEmpty())
    }

    @Test
    fun savedSecretsCanBeWithdrawnAndRestoredOnThisComputer() = runTest {
        val fake =
            openProjects(
                FakeMachine.project(secrets = listOf("TOKEN")),
                features = listOf("message-secrets"),
            )
        tap("project-row-p")
        tap("saved-secrets")
        fun awaitAction(name: String) {
            compose.waitUntil(10000) {
                testScheduler.runCurrent()
                compose
                    .onAllNodes(hasTestTag(name) and isEnabled())
                    .fetchSemanticsNodes()
                    .isNotEmpty()
            }
        }
        awaitAction("remove-secret-TOKEN")
        tap("remove-secret-TOKEN")
        awaitAction("restore-secret-0")
        assertEquals(JsonNull, fake.params("projects.setSecret").single()["value"])
        tag("remove-secret-TOKEN").assertDoesNotExist()
        tap("restore-secret-0")
        awaitAction("remove-secret-TOKEN")
        assertEquals(JsonPrimitive("p"), fake.params("projects.restoreSecret").single()["project"])
        tag("restore-secret-0").assertDoesNotExist()
    }
}
