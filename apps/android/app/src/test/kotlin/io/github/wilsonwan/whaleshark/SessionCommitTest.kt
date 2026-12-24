package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedForge
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SessionCommitTest : ShellFixture() {
    private fun TestScope.settle() =
        repeat(6) {
            compose.waitForIdle()
            testScheduler.runCurrent()
            compose.waitForIdle()
        }

    private fun TestScope.openChanges() {
        tap("session-s1")
        settle()
        tap("menu-New session")
        tap("session-changes")
        settle()
    }

    private fun TestScope.press(name: String) {
        tap(name)
        settle()
    }

    private fun openMenu() {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("changes-page")))
            .performClick()
    }

    private fun exists(name: String) =
        compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()

    private val reading = ScriptedForge().answer("pullRequests.get", JsonObject(emptyMap()))

    private fun FakeMachine.pull(linked: JsonElement = JsonNull, base: String = "main") =
        answers("pullRequests.get") {
            JsonObject(
                reading + mapOf("pullRequest" to linked, "suggestedBase" to JsonPrimitive(base))
            )
        }

    private fun FakeMachine.account(state: String) =
        answers("forge.account") {
            buildJsonObject {
                put("state", state)
                if (state == "signed-in") put("login", "octo") else put("message", "Signed out.")
            }
        }

    private fun JsonObject.paths() = getValue("paths").jsonArray.map { it.jsonPrimitive.content }

    @Test
    fun allFilesAreCommittedThenPushedThenOffered() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        files.status =
            files.status(files.changed("a.kt"), files.untracked("b.kt"), branch = "topic")
        files.after["git.commit"] =
            files.status(branch = "topic", upstream = files.upstream(ahead = 1))
        files.after["git.push"] =
            files.status(branch = "topic", upstream = files.upstream(ahead = 0))
        files.ahead = true
        openChanges()
        assertFalse(exists("choose-all"))
        assertFalse(exists("choose-0"))
        tag("git-next").assertTextEquals("Commit")
        press("git-next")
        tag("git-problem").assertTextEquals("Write a commit message.")
        assertTrue(fake.params("git.commit").isEmpty())

        tag("git-message").performTextInput("Add the form")
        press("git-next")
        assertEquals(JsonPrimitive(true), fake.params("git.stage").single()["all"])
        assertEquals(
            "Add the form",
            fake.params("git.commit").single().getValue("message").jsonPrimitive.content,
        )
        assertFalse(exists("git-problem"))
        assertFalse(exists("git-message"))
        tag("git-upstream").assertTextEquals("origin/topic, 1 ahead")
        tag("git-next").assertTextEquals("Push")
        press("git-next")
        assertEquals(1, fake.params("git.push").size)
        tag("git-upstream").assertTextEquals("origin/topic, up to date")
        tag("git-next").assertTextEquals("Open pull request")
    }

    @Test
    fun onlyTheChosenFilesAreStaged() = runTest {
        val fake = openList()
        val files = fake.files
        val renamed =
            JsonObject(
                files.changed("new.kt", staged = "renamed", unstaged = null) +
                    ("oldPath" to JsonPrimitive("old.kt"))
            )
        files.status = files.status(renamed, files.changed("a.kt"), files.changed("b.kt"))
        files.after["git.commit"] = files.status(files.changed("a.kt"), branch = "topic")
        fake.pull()
        files.ahead = true
        openChanges()
        openMenu()
        press("choose-files")
        press("choose-1")
        tag("git-next").assertTextEquals("Commit 2 of 3 files")
        tag("choose-all")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.ToggleableState,
                    ToggleableState.Indeterminate,
                )
            )
        tag("git-message").performTextInput("Rename it")
        press("git-next")
        assertEquals(JsonPrimitive(true), fake.params("git.unstage").single()["all"])
        assertEquals(listOf("new.kt", "old.kt", "b.kt"), fake.params("git.stage").single().paths())
        tag("choose-0").assertIsOff()
        tag("git-next").assertTextEquals("Push")
        press("choose-0")
        tag("choose-0").assertIsOn()
        tag("git-next").assertTextEquals("Commit")
    }

    @Test
    fun aFailureSaysWhyAndKeepsTheMessage() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        tag("git-message").performTextInput("Break it")
        fake.failNext("git.commit", "hook_failed", "The hook said no.")
        press("git-next")
        tag("git-problem").assertTextEquals("The hook said no.")
        tag("git-message").assert(hasText("Break it"))
        press("back")
        tap("menu-New session")
        press("session-changes")
        tag("git-message").assert(hasText("Break it"))
        fake.failNext("git.stage", "unknown_method", "Unknown method")
        press("git-next")
        tag("git-problem").assertTextContains("The server is too old", substring = true)
    }

    @Test
    fun anUntrustedFolderIsTrustedFirst() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(trust = "untrusted"), FakeMachine.session("s1")),
            )
        openList(fake)
        fake.files.status = fake.files.status(fake.files.changed("a.kt"))
        openChanges()
        assertFalse(exists("git-next"))
        press("git-trust")
        assertEquals(1, fake.params("projects.setTrust").size)
        tag("git-next").assertTextEquals("Commit")
        assertFalse(exists("git-trust"))
    }

    @Test
    fun conflictsGoToTheAgent() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.conflicted("a.kt"), operation = "merge")
        openChanges()
        assertFalse(exists("choose-0"))
        assertFalse(exists("git-next"))
        press("git-ask")
        compose
            .onNodeWithText("Resolve the Git conflicts in this folder and finish the merge.")
            .assertExists()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun whatTheRemoteHasIsPulledFirst() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(upstream = files.upstream(ahead = 0, behind = 2))
        files.after["git.pull"] = files.status(upstream = files.upstream(ahead = 1, behind = 1))
        openChanges()
        tag("git-next").assertTextEquals("Pull")
        press("git-next")
        assertEquals(1, fake.params("git.pull").size)
        tag("git-ask").assertExists()
        assertFalse(exists("git-next"))
    }

    @Test
    fun theFormOpensAPullRequestAndClosesByItself() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        fake.account("signed-in")
        files.status = files.status(files.changed("a.kt"), branch = "topic")
        openChanges()
        openMenu()
        press("git-publish")
        val asked = fake.params("pullRequests.generate").single()
        assertEquals(JsonPrimitive(true), asked["includeChanges"])
        assertEquals("main", asked.getValue("base").jsonPrimitive.content)
        tag("pull-title").assert(hasText("Fix login"))
        tag("pull-body").assert(hasText("Keep the cookie."))
        tag("pull-commit").assert(hasText("Fix login"))
        tag("pull-title").performTextReplacement("Fix the login")
        tag("pull-draft").performScrollTo().performClick()

        fake.failNext(
            "pullRequests.publish",
            "rejected",
            "Committed abc1234. The push was refused.",
        )
        press("git-next")
        tag("git-problem").assertTextEquals("Committed abc1234. The push was refused.")
        tag("pull-title").assert(hasText("Fix the login"))

        press("git-next")
        val plan = fake.params("pullRequests.publish").last()
        assertEquals("Fix the login", plan.getValue("title").jsonPrimitive.content)
        assertEquals(JsonPrimitive(true), plan["draft"])
        assertEquals(JsonPrimitive(true), plan.getValue("commit").jsonObject["all"])
        assertFalse(exists("pull-form"))
        tag("changes-page").assertExists()
    }

    @Test
    fun writingAgainAsksBeforeItReplacesEdits() = runTest {
        val fake = openList()
        fake.pull()
        fake.account("signed-in")
        fake.files.status = fake.files.status(branch = "topic", upstream = fake.files.upstream(0))
        fake.files.ahead = true
        openChanges()
        press("git-next")
        assertFalse(exists("pull-commit"))
        tag("pull-title").performTextReplacement("Mine")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()
        assertFalse(exists("pull-form"))
        press("git-next")
        tag("pull-title").assert(hasText("Mine"))
        press("pull-write")
        press("cancel")
        assertEquals(1, fake.params("pullRequests.generate").size)
        press("pull-write")
        press("confirm")
        tag("pull-title").assert(hasText("Fix login"))
    }

    @Test
    fun withoutASignInTheFormOffersIt() = runTest {
        val fake = openList()
        fake.pull()
        fake.account("signed-out")
        fake.files.status = fake.files.status(branch = "topic", upstream = fake.files.upstream(0))
        fake.files.ahead = true
        openChanges()
        press("git-next")
        tag("pull-form").assertExists()
        assertFalse(exists("git-next"))
        compose.onNodeWithText("GitHub is not signed in", substring = true).assertExists()
    }

    @Test
    fun aBranchWithNothingOfItsOwnOffersNothing() = runTest {
        val fake = openList()
        fake.pull()
        fake.files.status = fake.files.status(branch = "topic")
        openChanges()
        assertFalse(exists("git-next"))
        openMenu()
        assertFalse(exists("git-publish"))
        tag("git-fetch").assertExists()
    }
}
