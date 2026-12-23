package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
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
) = buildJsonObject {
    put("id", id)
    put("url", "https://github.com/sample/tide-tables.git")
    put("parent", "/home/projects")
    put("name", name)
    put("phase", "receiving")
    put("percent", percent)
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

class RepositoryScreenTest : ShellFixture() {
    private val features = listOf(NEW_FOLDER, GITHUB_REPOSITORIES, GITHUB_SIGN_IN)
    private val tides = repository("tide-tables", description = "Tide tables for small harbours")
    private val notes = repository("harbour-notes", private = true)

    /** What a page asks once it shows is answered only after the page was drawn. */
    private fun TestScope.settle() =
        repeat(3) {
            testScheduler.runCurrent()
            compose.waitForIdle()
        }

    private suspend fun TestScope.connected(
        vararg entities: JsonObject,
        features: List<String> = this@RepositoryScreenTest.features,
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, entities.toList())
        fake.features = features
        fake.folders[null] = folderResult()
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

    private suspend fun TestScope.openGitHub(
        vararg entities: JsonObject,
        features: List<String> = this@RepositoryScreenTest.features,
    ): FakeMachine {
        val fake = connected(*entities, features = features)
        openSettings("projects")
        awaitTag("projects")
        tap("add-project")
        settle()
        tap("project-github")
        settle()
        return fake
    }

    private fun type(text: String) = tag("repository").performTextReplacement(text)

    private fun row(name: String) = tag("repository-sample/$name")

    @Test
    fun onePressClonesAndTheProjectIsChosen() = runTest {
        val fake = openGitHub()
        row("harbour-notes").assertExists()
        compose.onNodeWithContentDescription("Private").assertExists()
        row("tide-tables").performClick()
        settle()
        assertEquals(
            buildJsonObject { put("url", "https://github.com/sample/tide-tables.git") },
            fake.params("projects.clone").single(),
        )
        fake.tell(clone("running", percent = 42))
        settle()
        compose.onNodeWithText("Downloading").assertExists()
        compose.onNodeWithText("42%").assertExists()
        fake.tell(clone("done", project = "tides"))
        settle()
        tag("following-clone").assertExists()
        fake.change(FakeMachine.project("tides", "tide-tables", "/home/projects/tide-tables"))
        settle()
        tag("following-clone").assertDoesNotExist()
        tag("project-row-tides").assertIsSelected()
        tap("back")
        tap("place-SESSIONS")
        tap("new-session")
        settle()
        tag("new-project").assertContentDescriptionEquals("Project: tide-tables")
    }

    @Test
    fun theSearchFindsWhatIsNotLoadedAndMoreCanBeRead() = runTest {
        val fake = connected()
        fake.answers("forge.repositories") { params ->
            when {
                "query" in params -> page(repository("tide-clock"))
                "cursor" in params -> page(tides, repository("old-charts"))
                else -> page(tides, notes, next = "2")
            }
        }
        openSettings("projects")
        tap("add-project")
        tap("project-github")
        settle()
        type("tide")
        settle()
        row("tide-tables").assertExists()
        row("harbour-notes").assertDoesNotExist()
        compose.mainClock.advanceTimeBy(1000)
        settle()
        row("tide-clock").assertExists()
        type("")
        settle()
        tag("repositories").performScrollToNode(hasTestTag("more-repositories"))
        tap("more-repositories")
        settle()
        tag("repositories").performScrollToNode(hasTestTag("repository-sample/old-charts"))
        tag("more-repositories").assertDoesNotExist()
    }

    @Test
    fun aRepositoryThatIsAProjectOpensIt() = runTest {
        val fake = connected(FakeMachine.project("tides", "tide-tables", "/tides"))
        fake.answers("projects.repositories") {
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
        openSettings("projects")
        tap("add-project")
        tap("project-github")
        settle()
        compose.onNodeWithText("Already a project", useUnmergedTree = true).assertExists()
        row("tide-tables").performClick()
        settle()
        tag("project-row-tides").assertIsSelected()
        assertTrue(fake.params("projects.clone").isEmpty())
    }

    @Test
    @Config(fontScale = 2f)
    fun withLargeTextTheWaysAreUnderEachOther() = runTest {
        openGitHub()
        val ways = listOf("project-new", "project-github", "project-existing")
        val places = ways.map { tag(it).fetchSemanticsNode().boundsInRoot }
        assertEquals(1, places.map { it.width }.distinct().size)
        assertTrue(places.zipWithNext().all { (upper, lower) -> upper.bottom <= lower.top })
    }

    @Test
    fun anAddressClonesIntoTheChosenFolder() = runTest {
        val fake = openGitHub()
        type("https://github.com/settings/keys")
        compose.onNodeWithText("This GitHub address does not name a repository.").assertExists()
        tag("repository-offered").assertDoesNotExist()
        type("https://github.com/other/app/pull/12")
        tag("repository-offered").assertTextContains("other/app")
        tag("repository-folder").assertDoesNotExist()
        tap("repository-where")
        tag("repository-folder").performTextReplacement("a/b")
        tap("repository-offered")
        assertTrue(fake.params("projects.clone").isEmpty())
        compose.onNodeWithText("Choose another name for the folder.").assertExists()
        tag("repository-folder").performTextReplacement("mine")
        tap("repository-place")
        settle()
        tap("place-use")
        fake.failNext("projects.clone", "already_exists", "There is already a folder named mine.")
        tap("repository-offered")
        settle()
        assertEquals(
            buildJsonObject {
                put("url", "https://github.com/other/app.git")
                put("parent", "/home")
                put("name", "mine")
            },
            fake.params("projects.clone").single(),
        )
        compose.onNodeWithText("There is already a folder named mine.").assertExists()
    }

    @Test
    fun withoutASignInTheAppsOwnIsOfferedAndTheListFollows() = runTest {
        val fake = connected()
        fake.failNext("forge.repositories", "forge_signed_out", "gh is not signed in.")
        openSettings("projects")
        tap("add-project")
        tap("project-github")
        settle()
        tag("no-repositories").assertExists()
        type("other/public")
        tag("repository-offered").assertExists()
        type("")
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
        row("tide-tables").assertExists()
        assertEquals(JsonPrimitive(true), fake.params("forge.repositories").last()["refresh"])
    }

    @Test
    fun anAccountWithoutRepositoriesSaysSo() = runTest {
        val fake = connected()
        fake.answers("forge.repositories") { page() }
        openSettings("projects")
        tap("add-project")
        tap("project-github")
        settle()
        compose
            .onNodeWithText("This GitHub account has no repositories yet.", substring = true)
            .assertExists()
    }

    @Test
    fun aCloneStaysVisibleElsewhereWithCancelAndTryAgain() = runTest {
        val fake = openGitHub(FakeMachine.project())
        row("tide-tables").performClick()
        settle()
        fake.tell(clone("running"))
        settle()
        tap("back")
        tag("clone-$CLONE").assertExists()
        tap("back")
        tap("place-SESSIONS")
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
        val fake = connected(FakeMachine.project())
        tap("new-session")
        settle()
        tap("new-project")
        tap("new-project-github")
        settle()
        row("tide-tables").performClick()
        settle()
        fake.change(FakeMachine.project("tides", "tide-tables", "/home/projects/tide-tables"))
        fake.tell(clone("done", project = "tides"))
        settle()
        tag("projects").assertDoesNotExist()
        tag("new-project").assertContentDescriptionEquals("Project: tide-tables")
    }

    @Test
    fun anOlderServerGetsTheAddressAlone() = runTest {
        val fake = openGitHub(features = listOf(NEW_FOLDER))
        assertTrue(fake.params("forge.repositories").isEmpty())
        assertTrue(fake.params("projects.repositories").isEmpty())
        type("sample/tide-tables")
        tap("repository-offered")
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
