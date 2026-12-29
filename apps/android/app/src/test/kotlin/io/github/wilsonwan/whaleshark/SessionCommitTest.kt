package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedForge
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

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

    private fun TestScope.way(name: String) {
        press("commit-ways")
        press(name)
    }

    private suspend fun TestScope.reconnect(fake: FakeMachine) {
        fake.drop()
        settle()
        fake.connect()
        settle()
    }

    private fun assertOff(name: String, reason: String) {
        tag(name).assertIsNotEnabled().assertTextContains(reason)
        assertEquals(2, tag(name).fetchSemanticsNode().config[SemanticsProperties.Text].size)
    }

    private fun assertOn(name: String) {
        tag(name).assertIsEnabled()
        assertEquals(1, tag(name).fetchSemanticsNode().config[SemanticsProperties.Text].size)
    }

    private fun exists(name: String) =
        compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()

    private val reading = ScriptedForge().answer("pullRequests.get", JsonObject(emptyMap()))

    private fun FakeMachine.pull(
        linked: JsonElement = JsonNull,
        base: String = "main",
        on: String? = null,
        repository: Boolean = true,
    ) =
        answers("pullRequests.get") {
            JsonObject(
                reading +
                    mapOf("pullRequest" to linked, "suggestedBase" to JsonPrimitive(base)) +
                    listOfNotNull(
                        on?.let { "branch" to JsonPrimitive(it) },
                        ("repository" to JsonNull).takeIf { !repository },
                    )
            )
        }

    private fun JsonObject.state(state: String) =
        JsonObject(this + ("state" to JsonPrimitive(state)))

    private fun linked(branch: String) = buildJsonObject {
        put("number", 42)
        put("state", "open")
        put("title", "Add the form")
        put("url", "https://github.com/acme/widget/pull/42")
        put("head", branch)
        put("base", "main")
        put("headCommit", "a".repeat(40))
        put("linkedBy", "published")
        put("checkedAt", 1)
        putJsonObject("checks") {
            put("summary", "pending")
            putJsonObject("counts") {
                put("passed", 1)
                put("failed", 0)
                put("pending", 1)
                put("skipped", 0)
            }
            putJsonArray("items") {}
            put("truncated", false)
        }
    }

    private fun FakeMachine.account(state: String) =
        answers("forge.account") {
            buildJsonObject {
                put("state", state)
                if (state == "signed-in") put("login", "octo") else put("message", "Signed out.")
            }
        }

    private fun JsonObject.paths() = getValue("paths").jsonArray.map { it.jsonPrimitive.content }

    private suspend fun TestScope.openWithCheckedPush(): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = fake.features + "git-push-expected"
        openList(fake)
        return fake
    }

    @Test
    fun switchingBranchesAfterCommitStopsThePush() = runTest {
        val fake = openWithCheckedPush()
        val files = fake.files
        fake.pull()
        files.status = files.status(files.changed("a.kt"), branch = "topic")
        files.after["git.commit"] =
            files.status(branch = "main").with("head" to JsonPrimitive("b".repeat(40)))
        openChanges()
        tag("git-message").performTextInput("Add the form")
        press("git-next")
        assertEquals(1, fake.params("git.commit").size)
        assertTrue(fake.params("git.push").isEmpty())
        tag("git-problem")
            .assertTextEquals(
                "Committed, but the repository, branch or commit changed. Nothing was pushed."
            )
    }

    @Test
    fun fetchAndPullFromTheMenuCanBeStopped() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-stop")
        openList(fake)
        fake.files.status = fake.files.status(upstream = fake.files.upstream(ahead = 0, behind = 1))
        fake.answers("git.stop") { JsonObject(emptyMap()) }
        openChanges()
        for (action in listOf("fetch", "pull")) {
            val gate = fake.hold("git.$action")
            fake.failNext("git.$action", "git_interrupted", "Stopped.")
            openMenu()
            press("git-$action")
            tag("git-next").assertTextEquals("Stop")
            press("git-next")
            assertEquals(
                fake.params("git.$action").single().getValue("run"),
                fake.params("git.stop").last().getValue("run"),
            )
            gate.complete(Unit)
            settle()
            tag("git-problem").assertTextEquals("Stopped.")
        }
    }

    @Test
    fun onlyAServerWithGitStopGetsAPullRunId() = runTest {
        val fake = openList()
        fake.files.status = fake.files.status(upstream = fake.files.upstream(ahead = 0, behind = 1))
        val gate = fake.hold("git.pull")
        openChanges()
        press("git-next")
        tag("git-next").assertTextEquals("Pulling…").assertIsNotEnabled()
        assertFalse("run" in fake.params("git.pull").single())
        gate.complete(Unit)
        settle()

        fake.features = fake.features + "git-stop"
        fake.restart()
        settle()
        val again = fake.hold("git.pull")
        press("git-next")
        tag("git-next").assertTextEquals("Stop").assertIsEnabled()
        assertTrue("run" in fake.params("git.pull").last())
        again.complete(Unit)
        settle()
    }

    @Test
    fun aNewerPushDestinationStopsThePullRequestOffer() = runTest {
        val fake = openList()
        fake.pull()
        val files = fake.files
        files.ahead = true
        files.status =
            files
                .status(
                    branch = "topic",
                    upstream = files.upstream(ahead = 1, name = "origin/main"),
                )
                .with("pushAhead" to JsonPrimitive(0), "pushBehind" to JsonPrimitive(1))
        openChanges()
        tag("git-upstream").assertTextEquals("origin/main, 1 ahead")
        assertFalse(exists("git-next"))
    }

    @Test
    fun aNewerUpstreamOffersPullAndNoPublishWhenItIsThePushBranch() = runTest {
        val fake = openList()
        fake.pull()
        val files = fake.files
        files.ahead = true
        files.status =
            files
                .status(branch = "topic", upstream = files.upstream(ahead = 0, behind = 1))
                .with("pushBehind" to JsonPrimitive(1))
        openChanges()
        tag("git-next").assertTextEquals("Pull")
        openMenu()
        assertOff("git-publish", "Bring the remote commits into this branch first")
    }

    @Test
    fun aDivergedPushDestinationStopsThePushOffer() = runTest {
        val files = openList().files
        files.status =
            files
                .status(
                    branch = "topic",
                    upstream = files.upstream(ahead = 2, name = "origin/main"),
                )
                .with("pushAhead" to JsonPrimitive(1), "pushBehind" to JsonPrimitive(1))
        openChanges()
        tag("git-upstream").assertTextEquals("origin/main, 2 ahead")
        assertFalse(exists("git-next"))
    }

    @Test
    fun pushingToAForkLeavesMainAheadOfItsUpstream() = runTest {
        val files = openList().files
        val status = files.status(upstream = files.upstream(ahead = 1, name = "origin/main"))
        files.status = status
        files.after["git.push"] = status.with("pushAhead" to JsonPrimitive(0))
        openChanges()
        press("git-next")
        tag("git-upstream").assertTextEquals("origin/main, 1 ahead")
        assertFalse(exists("git-next"))
    }

    @Test
    fun ordinaryPushChecksTheDisplayedBranch() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-push-checkout")
        openList(fake)
        fake.files.status = fake.files.status(upstream = fake.files.upstream(ahead = 1))
        openChanges()
        press("git-next")
        val checkout = fake.params("git.push").single().getValue("checkout").jsonObject
        assertEquals(JsonPrimitive("/work/app"), checkout["root"])
        assertEquals(JsonPrimitive("main"), checkout["branch"])
        assertEquals(JsonPrimitive("a".repeat(40)), checkout["head"])
    }

    @Test
    fun ordinaryPushRechecksTheBranchOnOlderServers() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(upstream = files.upstream(ahead = 1))
        openChanges()
        files.status = files.status(branch = "other")
        press("git-next")
        assertTrue(fake.params("git.push").isEmpty())
        tag("git-problem").assertTextEquals("The checkout changed. Refresh and try again.")
    }

    @Test
    fun aPushCheckedWhileAwayIsShownOnceOnReturn() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-stop")
        openList(fake)
        fake.files.status = fake.files.status(upstream = fake.files.upstream(ahead = 1))
        val gate = fake.hold("git.push")
        val message = "The remote already has this commit."
        fake.answers("git.stop") { JsonObject(emptyMap()) }
        fake.failNext("git.push", "git_interrupted", message)
        openChanges()
        press("git-next")
        tag("git-next").assertTextEquals("Stop")
        press("git-next")
        press("back")
        gate.complete(Unit)
        settle()
        tap("menu-New session")
        press("session-changes")
        tag("git-problem").assertTextEquals(message)
        press("back")
        tap("menu-New session")
        press("session-changes")
        assertFalse(exists("git-problem"))
    }

    @Test
    fun onlyThePushAfterACommitCanBeStopped() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-stop", "git-push-expected")
        openList(fake)
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        files.after["git.commit"] =
            files
                .status(upstream = files.upstream(ahead = 1))
                .with("head" to JsonPrimitive("b".repeat(40)))
        val commit = fake.hold("git.commit")
        val push = fake.hold("git.push")
        fake.answers("git.stop") { JsonObject(emptyMap()) }
        fake.failNext("git.push", "git_interrupted", "Push stopped.")
        openChanges()
        tag("git-message").performTextInput("Change")
        press("git-next")
        tag("git-next").assertTextEquals("Committing…").assertIsNotEnabled()
        commit.complete(Unit)
        settle()
        tag("git-next").assertTextEquals("Stop").assertIsEnabled()
        press("git-next")
        assertEquals(
            fake.params("git.push").single().getValue("run"),
            fake.params("git.stop").single().getValue("run"),
        )
        val reads = fake.params("git.status").size
        push.complete(Unit)
        settle()
        tag("git-problem").assertTextEquals("Push stopped.")
        assertTrue(fake.params("git.status").size > reads)
    }

    private suspend fun TestScope.openWithEdit(staged: String? = null): FakeMachine {
        val fake = openList()
        fake.pull()
        fake.account("signed-in")
        val files = fake.files
        files.commitText = "Save"
        files.status = files.status(files.changed("a.kt", staged = staged), branch = "topic")
        openChanges()
        return fake
    }

    private suspend fun TestScope.openMixedChanges(
        checked: Boolean = false,
        index: String? = null,
    ): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        if (checked) fake.features = fake.features + "pull-publish-expected"
        if (index != null)
            fake.features = fake.features + listOf("git-commit-checkout", "git-commit-index")
        openList(fake)
        fake.pull()
        fake.account("signed-in")
        val files = fake.files
        files.commitText = "Save"
        files.status =
            files.status(
                files.changed("a.kt", staged = "modified"),
                files.changed("b.kt"),
                branch = "topic",
            )
        if (index != null) files.status = files.status!!.with("index" to JsonPrimitive(index))
        openChanges()
        return fake
    }

    @Test
    fun untouchedPickerCommitsOnlyTheCheckedStagedChanges() = runTest {
        val fake = openMixedChanges()
        way("choose-files")
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        way("commit-only")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertTrue(fake.params("git.stage").isEmpty())
        assertNotEquals(JsonPrimitive(true), fake.params("git.commit").single()["all"])
    }

    private fun TestScope.reselectAll() {
        way("choose-files")
        press("choose-all")
    }

    @Test
    fun excludedEditsOnDiskCanStayOutOfTheCommit() = runTest {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                files.changed("a", staged = "modified", unstaged = null),
                files.changed("b"),
            )
        files.commitText = "Save"
        openChanges()
        reselectAll()
        press("choose-0")
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.unstage").single().paths())
        assertEquals(listOf("b"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun selectedRenameDescribesBothPaths() = runTest {
        val fake = openMixedChanges(checked = true)
        val files = fake.files
        val rename =
            JsonObject(
                files.changed("new", staged = "renamed", unstaged = null) +
                    ("oldPath" to JsonPrimitive("old"))
            )
        files.status = files.status(rename, files.changed("b.kt"), branch = "topic")
        press("back")
        tap("menu-New session")
        press("session-changes")
        reselectAll()
        press("choose-1")
        press("git-write")
        openMenu()
        press("git-publish")
        for (method in listOf("git.writeMessage", "pullRequests.generate")) assertEquals(
            listOf("new", "old"),
            fake.params(method).last().paths(),
        )
    }

    @Test
    fun excludedStagedWorkIsNeverReset() = runTest {
        val fake = openMixedChanges()
        reselectAll()
        press("choose-0")
        way("commit-only")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem")
            .assertTextEquals("Excluded files have staged changes that differ from disk.")
    }

    @Test
    fun excludedStagedWorkStopsPublication() = runTest {
        val fake = openMixedChanges(checked = true)
        reselectAll()
        press("choose-0")
        openMenu()
        press("git-publish")
        press("git-next")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("pullRequests.publish").isEmpty())
        tag("git-problem")
            .assertTextEquals("Excluded files have staged changes that differ from disk.")
    }

    @Test
    fun mixedChangesCommitAllAfterReselecting() = runTest {
        val fake = openMixedChanges()
        reselectAll()
        way("commit-only")
        assertEquals(listOf("a.kt", "b.kt"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun mixedChangesPublishAllAfterReselecting() = runTest {
        val fake = openMixedChanges()
        reselectAll()
        way("commit-publish")
        assertEquals(listOf("a.kt", "b.kt"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("pullRequests.publish").size)
    }

    @Test
    fun mixedChangesSuggestTextForTheIndex() = runTest {
        val fake = openMixedChanges()
        assertEquals(JsonPrimitive(true), fake.params("git.writeMessage").single()["staged"])
    }

    @Test
    fun mixedChangesShowTheStagedCount() = runTest {
        openMixedChanges()
        openMenu()
        press("git-publish")
        tag("pull-plan").assertTextContains("Commits 1 of 2 changed files", substring = true)
    }

    @Test
    fun stagingAnUncheckedFileElsewhereStopsCommitAndPush() = runTest {
        val fake = openMixedChanges()
        way("choose-files")
        val files = fake.files
        files.status =
            files.status(
                files.changed("a.kt", staged = "modified"),
                files.changed("b.kt", staged = "modified"),
                branch = "topic",
            )
        press("git-next")
        assertTrue(fake.params("git.commit").isEmpty())
        assertTrue(fake.params("git.push").isEmpty())
        tag("git-problem").assertExists()
    }

    @Test
    fun preparedCommitChecksTheReviewedIndex() = runTest {
        val index = "c".repeat(64)
        val fake = openMixedChanges(index = index)
        way("choose-files")
        way("commit-only")
        val checkout = fake.params("git.commit").single().getValue("checkout").jsonObject
        assertEquals(JsonPrimitive(index), checkout["index"])
        assertTrue(fake.params("git.stage").isEmpty())
    }

    @Test
    fun publicationChecksTheIndexReturnedByStaging() = runTest {
        val fake = openMixedChanges(checked = true, index = "c".repeat(64))
        val files = fake.files
        reselectAll()
        val updated = JsonPrimitive("d".repeat(64))
        files.after["git.stage"] = files.status!!.with("index" to updated)
        way("commit-publish")
        val stage = fake.params("git.stage").single().getValue("expected").jsonObject
        assertEquals(JsonPrimitive("c".repeat(64)), stage["index"])
        val publish = fake.params("pullRequests.publish").single().getValue("expected").jsonObject
        assertEquals(updated, publish["index"])
    }

    @Test
    fun preparedCommitKeepsTheStagedVersion() = runTest {
        val fake = openWithEdit("modified")
        way("commit-only")
        assertEquals(1, fake.params("git.commit").size)
        assertTrue(fake.params("git.stage").isEmpty())
    }

    @Test
    fun proposingForSelectedFilesLeavesTheIndexAlone() = runTest {
        val fake = openMixedChanges()
        reselectAll()
        press("choose-1")
        openMenu()
        press("git-publish")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertTrue(fake.params("git.stage").isEmpty())
        assertEquals(
            JsonPrimitive(false),
            fake.params("pullRequests.generate").single()["includeChanges"],
        )
    }

    @Test
    fun selectedFilesAreOnlyStagedOnConfirmationWithTheReviewedCheckout() = runTest {
        val fake = openMixedChanges(checked = true)
        reselectAll()
        press("choose-1")
        openMenu()
        press("git-publish")
        assertEquals(listOf("a.kt"), fake.params("pullRequests.generate").single().paths())
        assertTrue(fake.params("git.unstage").isEmpty())
        assertTrue(fake.params("git.stage").isEmpty())
        press("git-next")
        assertTrue(fake.params("git.unstage").isEmpty())
        for (method in listOf("git.stage", "pullRequests.publish")) {
            val expected = fake.params(method).single().getValue("expected").jsonObject
            assertEquals(reading["repository"], expected["repository"])
            assertEquals(JsonPrimitive("topic"), expected["branch"])
            assertEquals(JsonPrimitive("a".repeat(40)), expected["head"])
        }
    }

    @Test
    fun existingPullLeavesTheUnusedDescriptionAvailable() = runTest {
        val fake = openWithEdit()
        openMenu()
        press("git-publish")
        tag("pull-body").performTextReplacement("My description")
        val result = fake.forge.example("pullRequests.publish")
        fake.answers("pullRequests.publish") {
            JsonObject(result + ("created" to JsonPrimitive(false)))
        }
        press("git-next")
        tag("pull-body").assert(hasText("My description"))
        tag("pull-note").assertTextContains("already open", substring = true)
    }

    @Test
    fun aChangedCheckoutStopsPublicationOnAnOlderServer() = runTest {
        val fake = openWithEdit()
        openMenu()
        press("git-publish")
        fake.files.status = fake.files.status(fake.files.changed("b.kt"), branch = "other")
        press("git-next")
        assertTrue(fake.params("pullRequests.publish").isEmpty())
        tag("git-problem").assertExists()
    }

    @Test
    fun changingTheRemoteBeforeSelectedPublicationKeepsTheIndexOnOlderServers() = runTest {
        val fake = openMixedChanges()
        reselectAll()
        press("choose-1")
        openMenu()
        press("git-publish")
        fake.answers("pullRequests.get") {
            JsonObject(reading + ("repository" to JsonNull))
        }
        press("git-next")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("pullRequests.publish").isEmpty())
    }

    @Test
    fun reopeningAfterFailedPublicationUsesTheStagedIndex() = runTest {
        val fake = openMixedChanges(checked = true, index = "c".repeat(64))
        reselectAll()
        openMenu()
        press("git-publish")
        val updated = JsonPrimitive("d".repeat(64))
        fake.files.after["git.stage"] = fake.files.status!!.with("index" to updated)
        fake.failNext("pullRequests.publish", "git_failed", "The hook said no.")
        press("git-next")
        tag("git-problem").assertTextEquals("The hook said no.")
        press("git-next")
        tag("git-problem").assertTextContains("Reopen the form", substring = true)
        assertEquals(1, fake.params("git.stage").size)
        press("back")
        openMenu()
        press("git-publish")
        press("git-next")
        val expected = fake.params("git.stage").last().getValue("expected").jsonObject
        assertEquals(updated, expected["index"])
        assertFalse(exists("pull-form"))
    }

    @Test
    fun refreshingTheHeadRequiresReviewBeforePublishing() = runTest {
        val fake = openWithEdit()
        openMenu()
        press("git-publish")
        fake.drop()
        settle()
        fake.files.status =
            requireNotNull(fake.files.status).with("head" to JsonPrimitive("b".repeat(40)))
        fake.connect()
        settle()
        press("git-next")
        tag("git-problem").assertExists()
        assertTrue(fake.params("pullRequests.publish").isEmpty())
    }

    @Test
    fun anUnknownBaseWaitsForAChoice() = runTest {
        val fake = openList()
        fake.account("signed-in")
        fake.answers("pullRequests.get") {
            JsonObject(reading + mapOf("pullRequest" to JsonNull, "suggestedBase" to JsonNull))
        }
        fake.files.status = fake.files.status(fake.files.changed("a.kt"), branch = "topic")
        fake.hold("pullRequests.generate")
        openChanges()
        openMenu()
        press("git-publish")
        tag("pull-title").performTextReplacement("Mine")
        tag("pull-commit").performTextReplacement("Save")
        press("git-next")
        tag("git-problem").assertExists()
        tag("pull-base").performTextReplacement("release")
        settle()
        assertTrue(fake.params("pullRequests.publish").isEmpty())
    }

    @Test
    fun changingBaseDiscardsThePendingDescription() = runTest {
        val fake = openWithEdit()
        val writing = fake.hold("pullRequests.generate")
        openMenu()
        press("git-publish")
        assertEquals(JsonPrimitive("main"), fake.params("pullRequests.generate").single()["base"])
        tag("pull-base").performTextReplacement("develop")
        writing.complete(Unit)
        settle()
        tag("pull-title").assert(hasText(""))
        tag("pull-body").assert(hasText(""))
        press("pull-write")
        assertEquals(JsonPrimitive("develop"), fake.params("pullRequests.generate").last()["base"])
    }

    @Test
    fun clearingBaseKeepsTheSuggestedDestination() = runTest {
        val fake = openWithEdit()
        openMenu()
        press("git-publish")
        tag("pull-base").performTextClearance()
        press("git-next")
        assertEquals(JsonPrimitive("main"), fake.params("pullRequests.publish").single()["base"])
    }

    @Test
    fun returningToTheBranchRestoresTheDescription() = runTest {
        val fake = openWithEdit()
        openMenu()
        press("git-publish")
        tag("pull-body").performTextReplacement("Keep my notes")
        for (branch in listOf("main", "another", "topic")) {
            fake.drop()
            settle()
            fake.files.status = fake.files.status(fake.files.changed("a.kt"), branch = branch)
            fake.answers("pullRequests.get") {
                JsonObject(
                    reading +
                        mapOf(
                            "pullRequest" to JsonNull,
                            "branch" to JsonPrimitive(branch),
                            "suggestedBase" to JsonPrimitive("main"),
                        )
                )
            }
            fake.connect()
            settle()
            assertFalse(exists("pull-form"))
            if (branch == "another") {
                openMenu()
                press("git-publish")
                press("git-next")
                assertEquals(1, fake.params("pullRequests.publish").size)
                assertFalse(exists("pull-form"))
            }
        }
        openMenu()
        press("git-publish")
        tag("pull-body").assert(hasText("Keep my notes"))
    }

    @Test
    fun preparedProposalKeepsTheStagedVersion() = runTest {
        val fake = openWithEdit("modified")
        openMenu()
        press("git-publish")
        assertEquals(1, fake.params("pullRequests.generate").size)
        assertTrue(fake.params("git.stage").isEmpty())
    }

    private fun FakeMachine.stageEdit() {
        files.status = files.status(files.changed("a.kt", staged = "modified"), branch = "topic")
    }

    private fun FakeMachine.assertStoppedBeforePublishing() {
        assertTrue(params("pullRequests.publish").isEmpty())
        assertTrue(params("git.stage").isEmpty())
    }

    @Test
    fun preparedPublishChecksForNewlyStagedChangesOnOlderServers() = runTest {
        val fake = openWithEdit()
        openMenu()
        press("git-publish")
        fake.stageEdit()
        press("git-next")
        fake.assertStoppedBeforePublishing()
    }

    @Test
    fun preparedQuickPublishChecksForNewlyStagedChangesOnOlderServers() = runTest {
        val fake = openWithEdit()
        fake.stageEdit()
        way("commit-publish")
        fake.assertStoppedBeforePublishing()
    }

    @Test
    fun automaticCommitStopsForNewlyStagedChangesOnOlderServers() = runTest {
        val fake = openList()
        val files = fake.files
        files.commitText = "Save"
        files.status = files.status(files.changed("a"), files.changed("b"))
        openChanges()
        files.status = files.status(files.changed("a", staged = "modified"), files.changed("b"))
        press("git-next")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        assertTrue(fake.params("git.push").isEmpty())
        tag("git-problem").assertExists()
    }

    @Test
    fun automaticCommitUsesTheServerWhenTheIndexIsStillEmpty() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-auto-stage", "git-commit-checkout")
        openList(fake)
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        tag("git-message").performTextInput("Save")
        way("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        val commit = fake.params("git.commit").single()
        assertEquals(JsonPrimitive(true), commit["all"])
        val checkout = commit.getValue("checkout").jsonObject
        assertEquals(JsonPrimitive("/work/app"), checkout["root"])
        assertEquals(JsonPrimitive("main"), checkout["branch"])
        assertEquals(JsonPrimitive("a".repeat(40)), checkout["head"])
    }

    @Test
    fun olderServerRechecksTheBranchBeforeStagingForCommit() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        tag("git-message").performTextInput("Save")
        files.status = files.status(files.changed("a.kt"), branch = "topic")
        way("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The checkout changed. Refresh and try again.")
    }

    @Test
    fun allFilesAreCommittedThenPushedThenOffered() = runTest {
        val fake = openWithCheckedPush()
        val files = fake.files
        fake.pull()
        files.status =
            files.status(files.changed("a.kt"), files.untracked("b.kt"), branch = "topic")
        files.after["git.commit"] =
            files
                .status(branch = "topic", upstream = files.upstream(ahead = 1))
                .with("head" to JsonPrimitive("b".repeat(40)))
        files.after["git.push"] =
            files
                .status(
                    branch = "topic",
                    upstream = files.upstream(ahead = 1, name = "origin/main"),
                )
                .with("pushAhead" to JsonPrimitive(0))
        files.ahead = true
        openChanges()
        assertFalse(exists("choose-all"))
        assertFalse(exists("choose-0"))
        tag("git-next").assertTextEquals("Commit and push")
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
        assertEquals(1, fake.params("git.push").size)
        val expected = fake.params("git.push").single().getValue("expected").jsonObject
        assertEquals(JsonPrimitive("/work/app"), expected["root"])
        assertEquals(JsonPrimitive("topic"), expected["branch"])
        assertEquals(JsonPrimitive("b".repeat(40)), expected["head"])
        tag("git-upstream").assertTextEquals("origin/main, 1 ahead")
        tag("git-next").assertTextEquals("Open a PR")
    }

    @Test
    fun excludedReplacementIsNotStagedWithARename() = runTest {
        val fake = openList()
        val files = fake.files
        val renamed =
            JsonObject(
                files.changed("new.kt", staged = "renamed", unstaged = null) +
                    ("oldPath" to JsonPrimitive("old.kt"))
            )
        files.status = files.status(renamed, files.untracked("old.kt"))
        files.commitText = "Rename"
        openChanges()
        reselectAll()
        press("choose-1")
        way("commit-only")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertEquals(listOf("new.kt"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    private suspend fun TestScope.openExcludedReplacement(): FakeMachine {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                files.changed(".env", staged = "deleted", unstaged = null),
                files.changed("b"),
                files.untracked(".env", leftOut = true),
            )
        files.commitText = "Save b"
        openChanges()
        way("choose-files")
        return fake
    }

    @Test
    fun deselectingADeletionKeepsItOutOfTheCommit() = runTest {
        val fake = openExcludedReplacement()
        tag("choose-0").assertIsOn()
        press("choose-0")
        press("choose-1")
        tag("choose-0").assertIsOff()
        way("commit-only")
        assertEquals(listOf(".env"), fake.params("git.unstage").single().paths())
        assertEquals(listOf("b"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun choosingAnotherFileLeavesTheExcludedReplacementOut() = runTest {
        val fake = openExcludedReplacement()
        press("choose-1")
        tag("choose-0").assertIsOn()
        tag("git-left-out").assertExists()
        tag("git-message").performTextReplacement("Save b")
        way("commit-only")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertEquals(listOf("b"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    private suspend fun TestScope.openPagedSelection(
        allStaged: Boolean = false,
        index: String? = null,
    ): FakeMachine {
        val fake = openList()
        val files = fake.files
        val a = files.changed("a", "modified", null)
        val b = if (allStaged) files.changed("b", "modified", null) else files.changed("b")
        val c = if (allStaged) files.changed("c", "modified", null) else files.changed("c")
        val counts =
            "counts" to files.status(a, b, c).getValue("repository").jsonObject.getValue("counts")
        fake.answers("git.status") { params ->
            if ("after" in params) files.status(c).with(counts)
            else
                buildJsonObject {
                    val first = files.status(a, b).with("truncated" to JsonPrimitive(true), counts)
                    for ((key, value) in first) put(key, value)
                    if (index != null)
                        put(
                            "repository",
                            first.with("index" to JsonPrimitive(index)).getValue("repository"),
                        )
                    putJsonObject("next") {
                        put("group", if (allStaged) 1 else 2)
                        put("path", "b")
                    }
                }
        }
        files.commitText = "Save a and b"
        openChanges()
        way("choose-files")
        return fake
    }

    @Test
    fun changedIndexRestartsPaging() = runTest {
        val fake = openPagedSelection(index = "b".repeat(64))
        tag("choose-1").assertIsOff()
        val files = fake.files
        val a = files.changed("a", "modified", null)
        val b = files.changed("b", "modified", null)
        val c = files.changed("c")
        val index = "index" to JsonPrimitive("c".repeat(64))
        val current = files.status(a, b, c).with(index)
        fake.answers("git.status") { params ->
            if ("after" in params)
                files
                    .status(c)
                    .with(
                        index,
                        "counts" to current.getValue("repository").jsonObject.getValue("counts"),
                    )
            else current
        }
        press("more-changes")
        tag("choose-1").assertIsOn()
    }

    @Test
    fun replacedStagedFileOnLaterPageStopsCommit() = runTest {
        val fake = openPagedSelection(allStaged = true)
        val files = fake.files
        val a = files.changed("a", "modified", null)
        val b = files.changed("b", "modified", null)
        val d = files.changed("d", "modified", null)
        val counts =
            "counts" to files.status(a, b, d).getValue("repository").jsonObject.getValue("counts")
        fake.answers("git.status") { params ->
            if ("after" in params) files.status(d).with(counts)
            else
                buildJsonObject {
                    for ((key, value) in
                        files.status(a, b).with(counts, "truncated" to JsonPrimitive(true))) put(
                        key,
                        value,
                    )
                    putJsonObject("next") {
                        put("group", 1)
                        put("path", "b")
                    }
                }
        }
        way("commit-only")
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertExists()
    }

    @Test
    fun uncheckingOneFileKeepsStagedFilesOnLaterPages() = runTest {
        val fake = openPagedSelection(allStaged = true)
        press("choose-0")
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        val saved = changes.work.written
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.unstage").single().paths())
        assertTrue(fake.params("git.stage").isEmpty())
        assertEquals(1, fake.params("git.commit").size)
        assertEquals(setOf("a", "b", "c"), saved.known)
        assertEquals(setOf("a"), saved.left)
    }

    @Test
    fun clearingAllLeavesLaterFilesUnchecked() = runTest {
        val fake = openPagedSelection()
        press("choose-all")
        press("choose-all")
        press("choose-1")
        tag("more-changes").assertDoesNotExist()
        tag("choose-2").assertIsOff()
        way("commit-only")
        assertEquals(listOf("b"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun choosingAnotherFileLeavesLaterUnstagedFilesOut() = runTest {
        val fake = openPagedSelection()
        press("choose-1")
        press("more-changes")
        tag("choose-2").assertIsOff()
        way("commit-only")
        assertEquals(listOf("b"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun anExclusionBeyondTheFirstPageSurvivesRefreshAndCommit() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-auto-stage")
        openList(fake)
        val files = fake.files
        files.status = files.status(files.changed("a"), files.changed("z"))
        openChanges()
        way("choose-files")
        press("choose-1")
        val partial = "truncated" to JsonPrimitive(true)
        files.status = files.status(files.changed("a")).with(partial)
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        files.after["git.commit"] = files.status(files.changed("b")).with(partial)
        tag("git-message").performTextInput("Commit a")
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.stage").single().paths())
        tag("git-message").performTextInput("Commit b")
        way("commit-only")
        assertEquals(2, fake.params("git.commit").size)
        assertEquals(listOf("b"), fake.params("git.stage").last().paths())
    }

    @Test
    fun clearingAllAlsoClearsLaterPages() = runTest {
        val fake = openPagedSelection()
        press("choose-all")
        press("choose-all")
        press("choose-0")
        tag("more-changes").assertDoesNotExist()
        tag("choose-2").assertIsOff()
        tag("git-message").performTextReplacement("Keep one")
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun refreshKeepsTheChosenFilesOnLaterPages() = runTest {
        val fake = openList()
        val files = fake.files
        val a = files.changed("a", "modified", null)
        val b = files.changed("b", "modified", null)
        val z = files.changed("z")
        val all = files.status(a, b, z)
        files.status = all
        openChanges()
        reselectAll()
        press("choose-2")
        fake.statusPages(all, files.status(a), "a", files.status(b, z))
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        tag("git-message").performTextInput("Keep both")
        way("commit-only")
        assertEquals(listOf("a", "b"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    private fun TestScope.reviewChangedIndex(fake: FakeMachine) {
        way("commit-only")
        assertTrue(fake.params("git.unstage").isEmpty())
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
    }

    @Test
    fun reviewedIndexRejectsReplacedContentsAfterRefresh() = runTest {
        val fake = openMixedChanges(index = "c".repeat(64))
        way("choose-files")
        press("choose-1")
        tag("git-message").performTextReplacement("Save both")
        fake.files.status = fake.files.status!!.withIndex("d".repeat(64))
        turn(fake)
        reviewChangedIndex(fake)
        way("commit-only")
        assertEquals(listOf("b.kt"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun reviewedIndexCanBeRenewedAfterAFileDisappears() = runTest {
        val fake = openMixedChanges(index = "c".repeat(64))
        way("choose-files")
        press("choose-1")
        tag("git-message").performTextReplacement("Save b")
        val files = fake.files
        files.status =
            files.status(files.changed("b.kt"), branch = "topic").withIndex("d".repeat(64))
        turn(fake)
        reviewChangedIndex(fake)
        press("choose-0")
        press("choose-0")
        way("commit-only")
        assertEquals(listOf("b.kt"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun choiceAfterRefreshStillRequiresTheStagedVersion() = runTest {
        val fake = openMixedChanges()
        way("choose-files")
        press("choose-1")
        tag("git-message").performTextReplacement("Save both")
        val files = fake.files
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"), branch = "topic")
        turn(fake)
        reviewChangedIndex(fake)
    }

    @Test
    fun choiceAfterRefreshKeepsInitiallyExcludedFilesUnchecked() = runTest {
        val fake = openList()
        val files = fake.files
        val a = files.changed("a")
        val b = files.changed("b")
        files.status = files.status(a, b, files.untracked(".env", leftOut = true))
        openChanges()
        way("choose-files")
        press("choose-1")
        files.status = files.status(files.changed(".env", "added", null), a, b)
        turn(fake)
        tag("choose-0").assertIsOff()
    }

    @Test
    fun fileChoiceKeepsANewFileUncheckedWhenItBecomesStaged() = runTest {
        val fake = openWithEdit()
        val files = fake.files
        val a = files.changed("a.kt")
        way("choose-files")
        press("choose-0")
        press("choose-0")
        files.status = files.status(a, files.untracked(".env", leftOut = true), branch = "topic")
        turn(fake)
        tag("choose-1").assertIsOff()
        files.status = files.status(files.changed(".env", "added", null), a, branch = "topic")
        turn(fake)
        tag("choose-0").assertIsOff()
        reviewChangedIndex(fake)
        way("commit-only")
        assertEquals(listOf(".env"), fake.params("git.unstage").single().paths())
        assertEquals(listOf("a.kt"), fake.params("git.stage").single().paths())
    }

    @Test
    fun fileChoiceStopsWhenTheStagedVersionDisappears() = runTest {
        val fake = openMixedChanges()
        way("choose-files")
        press("choose-1")
        tag("git-message").performTextReplacement("Save both")
        val files = fake.files
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"), branch = "topic")
        reviewChangedIndex(fake)
    }

    @Test
    fun fileChoiceCanSuggestTextForTheIndexAgain() = runTest {
        val fake = openMixedChanges()
        way("choose-files")
        press("choose-1")
        fake.files.commitText = "Save staged a"
        press("choose-1")
        tag("git-write").assertExists()
        tag("git-message").assert(hasText("Save staged a"))
        assertEquals(JsonPrimitive(true), fake.params("git.writeMessage").last()["staged"])
    }

    @Test
    fun fileChoiceNeedsAManualMessageAboveThePathLimit() = runTest {
        val fake = openList()
        val files = fake.files
        val first = (1000..1999).map { files.changed("file-$it") }.toTypedArray()
        val last = files.changed("file-2000")
        fake.statusPages(
            files.status(*first, last),
            files.status(*first),
            "file-1999",
            files.status(last),
        )
        files.commitText = "Save all"
        openChanges()
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.moreChanges() }
        settle()
        tag("git-message").assert(hasText("Save all"))
        way("choose-files")
        way("choose-files")
        tag("git-write").assertDoesNotExist()
        compose.onNodeWithText("Too many files. Write a commit message.").assertExists()
    }

    @Test
    fun reviewedSelectionStillChecksTheIndexAfterRefresh() = runTest {
        val fake = openMixedChanges()
        way("choose-files")
        press("choose-1")
        press("choose-1")
        turn(fake)
        val files = fake.files
        files.status =
            files.status(
                files.changed("a.kt", staged = "modified"),
                files.changed("c.kt", "modified", null),
                files.changed("b.kt"),
                branch = "topic",
            )
        tag("git-message").performTextReplacement("Save staged a")
        reviewChangedIndex(fake)
        way("commit-only")
        assertEquals(listOf("c.kt"), fake.params("git.unstage").single().paths())
        assertTrue(fake.params("git.stage").isEmpty())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun reviewedSelectionPreservesANewlyStagedVersion() = runTest {
        val fake = openWithEdit()
        way("choose-files")
        press("choose-0")
        press("choose-0")
        val files = fake.files
        files.status = files.status(files.changed("a.kt", staged = "modified"), branch = "topic")
        reviewChangedIndex(fake)
        way("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun reviewedSelectionChecksExclusionsBeforeStaging() = runTest {
        val fake = openList()
        val files = fake.files
        val a = files.changed("a")
        files.status = files.status(files.changed(".env", "added", null), a)
        files.commitText = "Save a"
        openChanges()
        reselectAll()
        files.status = files.status(a, files.untracked(".env", leftOut = true))
        reviewChangedIndex(fake)
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.stage").single().paths())
    }

    @Test
    fun reviewedSelectionLoadsEveryPageWhenChoosingAll() = runTest {
        val fake = openPagedSelection()
        val page = fake.hold("git.status")
        way("choose-files")
        val work = app.shell.machines.value!!.single().sessions!!.changes("s1").work
        assertNotNull(work.refusal(GitStep.COMMIT))
        assertNotNull(work.refusal(GitStep.PUBLISH))
        page.complete(Unit)
        settle()
        way("commit-only")
        assertEquals(listOf("a", "b", "c"), fake.params("git.stage").single().paths())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun reselectingDoesNotIncludeANewlyExcludedFile() = runTest {
        val fake = openList()
        val files = fake.files
        val a = files.changed("a")
        files.status = files.status(files.changed(".env", "added", null), a)
        files.commitText = "Save a"
        openChanges()
        way("choose-files")
        way("choose-files")
        files.status = files.status(a, files.untracked(".env", leftOut = true))
        turn(fake)
        tag("git-left-out").assertExists()
        reviewChangedIndex(fake)
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.stage").single().paths())
    }

    @Test
    fun mixedVersionsSkipWorkingTreeSuggestions() = runTest {
        val fake = openMixedChanges(checked = true)
        val requests = fake.params("git.writeMessage").size
        way("choose-files")
        press("choose-1")
        assertFalse(exists("git-write"))
        openMenu()
        press("git-publish")
        assertEquals(
            JsonPrimitive(false),
            fake.params("pullRequests.generate").single()["includeChanges"],
        )
        assertEquals(requests, fake.params("git.writeMessage").size)
    }

    @Test
    fun aCleanExclusionDoesNotExpandTheCommit() = runTest {
        val fake = openList()
        val files = fake.files
        val a = files.changed("a")
        files.status = files.status(a, files.changed("b"))
        files.commitText = "Save a"
        openChanges()
        way("choose-files")
        press("choose-1")
        files.status = files.status(a)
        turn(fake)
        files.status = files.status(a, files.changed("c"))
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.stage").single().paths())
    }

    @Test
    fun newChangesWaitForAChoiceAfterATurn() = runTest {
        val fake = openList()
        val files = fake.files
        val a = files.changed("a")
        val b = files.changed("b")
        files.status = files.status(a, b)
        files.commitText = "Save a"
        openChanges()
        way("choose-files")
        press("choose-1")
        files.status = files.status(a, b, files.changed("c"))
        turn(fake)
        tag("choose-2").assertIsOff()
        tag("change-2").assertContentDescriptionContains("New since you chose", substring = true)
        way("commit-only")
        assertEquals(listOf("a"), fake.params("git.stage").single().paths())
    }

    @Test
    fun uncheckingAnotherFileKeepsTheStagedVersion() = runTest {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                files.changed("a", staged = "modified"),
                files.changed("b", "modified", null),
            )
        files.commitText = "Save staged a"
        openChanges()
        way("choose-files")
        press("choose-1")
        tag("git-message").performTextReplacement("Save staged a")
        way("commit-only")
        assertEquals(listOf("b"), fake.params("git.unstage").single().paths())
        assertTrue(fake.params("git.stage").isEmpty())
        assertNotEquals(JsonPrimitive(true), fake.params("git.commit").single()["all"])
    }

    @Test
    fun onlyTheChosenFilesAreStaged() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = fake.features + "git-commit-checkout"
        openList(fake)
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
        way("choose-files")
        press("choose-2")
        tag("git-next").assertTextEquals("Commit 2 of 3 files and push to main")
        tag("choose-all")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.ToggleableState,
                    ToggleableState.Indeterminate,
                )
            )
        tag("git-message").performTextInput("Rename it")
        way("commit-only")
        assertTrue(fake.params("git.push").isEmpty())
        assertTrue(fake.params("git.unstage").isEmpty())
        assertEquals(listOf("b.kt"), fake.params("git.stage").single().paths())
        val checkout = fake.params("git.commit").single().getValue("checkout")
        assertEquals(checkout, fake.params("git.stage").single()["expected"])
        tag("choose-0").assertIsOff()
        tag("git-next").assertTextEquals("Push")
        press("choose-0")
        tag("choose-0").assertIsOn()
        tag("git-next").assertTextEquals("Commit and push")
    }

    @Test
    fun aFileThatLikelyHoldsASecretWaitsUntilItIsIncluded() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        files.commitText = "Add the form"
        val secret = files.untracked(".env", leftOut = true)
        val other = files.untracked("server.key", leftOut = true)
        files.status = files.status(files.changed("a.kt"), secret, other, branch = "topic")
        files.after["git.commit"] = files.status(secret, branch = "topic")
        files.ahead = true
        openChanges()
        tag("git-left-out").assertTextEquals(".env and 1 more are left out")
        tag("git-next").assertTextEquals("Commit and push")
        way("commit-only")
        assertEquals(JsonPrimitive(true), fake.params("git.stage").single()["all"])
        tag("git-left-out").assertTextEquals(".env is left out")
        tag("git-next").assertTextEquals("Push")

        press("git-include")
        assertFalse(exists("git-left-out"))
        tag("git-next").assertTextEquals("Commit and push")
        tag("git-message").performTextInput("Add the settings")
        way("commit-only")
        val staged = fake.params("git.stage").drop(1)
        assertEquals(listOf(".env"), staged.single().paths())
        assertTrue(fake.params("git.unstage").isEmpty())
    }

    @Test
    fun aPullRequestTakesAnIncludedFileThatWasLeftOut() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        files.commitText = "Add the form"
        files.status =
            files.status(
                files.changed("a.kt"),
                files.untracked(".env", leftOut = true),
                branch = "topic",
            )
        openChanges()
        press("git-include")
        way("commit-publish")
        assertEquals(listOf("a.kt", ".env"), fake.params("git.stage").single().paths())
        val commit = fake.params("pullRequests.publish").single().getValue("commit").jsonObject
        assertEquals(JsonPrimitive(false), commit["all"])
    }

    @Test
    fun choosingNoFileKeepsTheWayBackToAllFiles() = runTest {
        val fake = openList()
        fake.files.status = fake.files.status(fake.files.changed("a.kt"), branch = "topic")
        openChanges()
        way("choose-files")
        press("choose-all")
        tag("git-next").assertTextEquals("Commit 0 of 1 files and push")
        way("choose-files")
        tag("git-next").assertTextEquals("Commit and push")
        assertFalse(exists("choose-all"))
    }

    @Test
    fun aLateMessageForBothFilesCannotReplaceTheMessageForOne() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"))
        files.commitText = "Change both"
        val both = fake.hold("git.writeMessage")
        openChanges()
        files.commitText = "Change a"
        way("choose-files")
        press("choose-1")
        both.complete(Unit)
        settle()
        tag("git-message").assert(hasText("Change a"))
        assertEquals(listOf("a.kt"), fake.params("git.writeMessage").last().paths())

        files.commitText = "Change both"
        press("choose-all")
        tag("git-message").assert(hasText("Change both"))
        tag("git-message").performTextReplacement("Mine")
        press("choose-0")
        tag("git-message").assert(hasText("Mine"))
    }

    @Test
    fun aRewriteDuringCommitCannotLeaveUndoForTheNextCommit() = runTest {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(files.changed("a.kt", staged = "modified"), files.changed("b.kt"))
        files.after["git.commit"] = files.status(files.changed("b.kt"))
        openChanges()
        tag("git-message").performTextReplacement("Mine")
        files.commitText = "Change a"
        val rewrite = fake.hold("git.writeMessage")
        press("git-write")
        val commit = fake.hold("git.commit")
        way("commit-only")
        rewrite.complete(Unit)
        settle()
        tag("git-message").assert(hasText("Change a"))
        files.commitText = "Change b"
        commit.complete(Unit)
        settle()
        tag("git-message").assert(hasText("Change b"))
        assertFalse(exists("git-undo-text"))
    }

    @Test
    fun theTextIsWrittenForThePersonAndNeverOverTheirOwn() = runTest {
        val fake = openList()
        val files = fake.files
        files.commitText = "Add the form"
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"))
        openChanges()
        tag("git-message").assert(hasText("Add the form"))
        assertEquals(1, fake.params("git.writeMessage").size)

        tag("git-message").performTextReplacement("Mine")
        press("back")
        tap("menu-New session")
        press("session-changes")
        tag("git-message").assert(hasText("Mine"))
        assertEquals(1, fake.params("git.writeMessage").size)

        way("choose-files")
        press("choose-0")
        press("git-write")
        tag("git-message").assert(hasText("Add the form"))
        assertEquals(listOf("b.kt"), fake.params("git.writeMessage").last().paths())
        press("git-undo-text")
        tag("git-message").assert(hasText("Mine"))
        assertFalse(exists("git-undo-text"))
    }

    private suspend fun TestScope.turn(fake: FakeMachine) {
        for (state in listOf("working", "idle")) {
            fake.change(FakeMachine.session("s1").sessionData { put("state", state) })
            settle()
        }
    }

    @Test
    fun noTextIsWrittenAfterATurnWhileTheChangesAreNotShown() = runTest {
        val fake = openList()
        val files = fake.files
        files.commitText = "Add the form"
        files.status = files.status(files.changed("a.kt"))
        fun written() = fake.params("git.writeMessage").size
        tap("session-s1")
        settle()
        turn(fake)
        assertEquals("conversation", 0, written())

        tap("menu-New session")
        press("session-files")
        val reads = fake.params("git.status").size
        turn(fake)
        assertTrue(fake.params("git.status").size > reads)
        assertEquals("files", 0, written())

        press("back")
        tap("menu-New session")
        press("session-changes")
        tag("git-message").assert(hasText("Add the form"))
        assertEquals("changes", 1, written())
        press("back")
        turn(fake)
        assertEquals("left", 1, written())
    }

    @Test
    fun noTextIsWrittenForWorkThatEndsAfterThePageWasLeft() = runTest {
        val fake = openList()
        val files = fake.files
        files.commitText = "Add the form"
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"))
        files.after["git.commit"] = files.status(files.changed("b.kt"))
        openChanges()
        tag("git-message").assert(hasText("Add the form"))
        val commit = fake.hold("git.commit")
        way("commit-only")
        press("back")
        commit.complete(Unit)
        settle()
        assertEquals(1, fake.params("git.commit").size)
        assertEquals(1, fake.params("git.writeMessage").size)

        tap("menu-New session")
        press("session-changes")
        tag("git-message").assert(hasText("Add the form"))
        assertEquals(2, fake.params("git.writeMessage").size)
    }

    @Test
    fun aServerThatCannotWriteTheTextGetsNoWandAndNoBranchButton() = runTest {
        val fake = openList()
        fake.pull()
        fake.failNext("git.writeMessage", "unknown_method", "Unknown method")
        fake.files.status = fake.files.status(fake.files.changed("a.kt"))
        openChanges()
        tag("git-next").assertTextEquals("Commit and push to main")
        assertFalse(exists("git-write"))
        assertFalse(exists("git-branch"))
        assertFalse(exists("git-problem"))
    }

    @Test
    fun olderServersKeepThePlainBranchName() = runTest {
        val fake = openList()
        fake.files.status = fake.files.status(branch = "existing-topic")
        openChanges()
        compose.onNodeWithText("existing-topic").assertIsDisplayed().assertHasNoClickAction()
        assertFalse(exists("switch-branch"))
        assertTrue(fake.params("git.branches").isEmpty())
        fake.answers("git.branches") { buildJsonObject { putJsonArray("branches") {} } }
        fake.features = fake.features + "git-switch"
        fake.restart()
        settle()
        tag("switch-branch").assertTextEquals("existing-topic").assertHasClickAction()
        press("switch-branch")
        assertEquals(1, fake.params("git.branches").size)
        tag("branch-search").performTextInput("fresh")
        settle()
        compose.onNodeWithText("No matching branches").assertIsDisplayed()
        assertFalse(exists("create-branch"))
    }

    @Test
    fun creatingUsesTheExactNameAndRefreshesTheBranch() = runTest {
        val fake = openList()
        fake.features = fake.features + listOf("git-switch", "git-create-branch")
        fake.files.status = fake.files.status(branch = "main")
        fake.files.after["git.createBranch"] = fake.files.status(branch = "feature/one")
        fake.answers("git.branches") {
            buildJsonObject {
                putJsonArray("branches") {
                    addJsonObject {
                        put("name", "topic/login")
                        put("remote", JsonNull)
                        put("inUse", false)
                    }
                }
            }
        }
        fake.restart()
        settle()
        openChanges()
        press("switch-branch")
        tag("branch-search").performTextInput("top")
        settle()
        tag("branch-topic/login").assertIsDisplayed()
        compose.onNodeWithText("New branch top").assertIsDisplayed()
        tag("branch-search").performTextReplacement("topic/login")
        settle()
        assertFalse(exists("create-branch"))
        for (name in listOf("topic", "topic/login/test")) {
            tag("branch-search").performTextReplacement(name)
            settle()
            compose.onNodeWithText("Name conflicts with a local branch").assertIsDisplayed()
            assertFalse(exists("create-branch"))
        }
        tag("branch-search").performTextReplacement("bad..name")
        settle()
        compose.onNodeWithText("Invalid branch name").assertIsDisplayed()
        assertFalse(exists("create-branch"))
        tag("branch-search").performTextReplacement("feature/one")
        settle()
        press("create-branch")
        assertEquals(
            "feature/one",
            fake.params("git.createBranch").single().getValue("name").jsonPrimitive.content,
        )
        tag("switch-branch").assertTextEquals("feature/one")
    }

    @Test
    fun switchingFiltersBranchesAndKeepsTheFilesInTheWayVisible() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-switch")
        fake.files.status = fake.files.status()
        fake.answers("git.branches") {
            buildJsonObject {
                putJsonArray("branches") {
                    addJsonObject {
                        put("name", "busy")
                        put("remote", JsonNull)
                        put("inUse", true)
                    }
                    repeat(30) { index ->
                        addJsonObject {
                            put("name", "topic-$index")
                            put("remote", JsonNull)
                            put("inUse", false)
                        }
                    }
                    addJsonObject {
                        put("name", "mobile")
                        put("remote", "origin")
                        put("inUse", false)
                    }
                }
            }
        }
        fake.files.after["git.switchBranch"] = fake.files.status(branch = "mobile")
        openList(fake)
        openChanges()
        fake.change(FakeMachine.session("s1").sessionData { put("state", "working") })
        settle()
        tag("switch-branch").assertIsNotEnabled()
        fake.change(FakeMachine.session("s1").sessionData { put("state", "idle") })
        settle()
        press("switch-branch")
        tag("branch-busy").assertIsNotEnabled()
        tag("branch-list").performScrollToNode(hasTestTag("branch-topic-29"))
        fake.failNext("git.switchBranch", "git_failed", "Git would overwrite these files:\nfile.kt")
        press("branch-topic-29")
        compose.onNodeWithText("file.kt").assertIsDisplayed()
        tag("branch-search").performTextInput("MOB")
        settle()
        assertFalse(exists("branch-busy"))
        val paths = (1..200).joinToString("\n") { "src/feature/file-$it.kt" }
        fake.failNext("git.switchBranch", "git_failed", "Git would overwrite these files:\n$paths")
        press("branch-origin/mobile")
        tag("branch-list").performScrollToNode(hasText("src/feature/file-200.kt"))
        compose.onNodeWithText("src/feature/file-200.kt").assertIsDisplayed()
        tag("branch-list").performScrollToNode(hasTestTag("branch-origin/mobile"))
        press("branch-origin/mobile")
        tag("switch-branch").assertTextEquals("mobile")
        assertFalse(exists("branch-search"))
        val sent = fake.params("git.switchBranch").last()
        assertEquals("origin", sent.getValue("remote").jsonPrimitive.content)
        assertEquals("mobile", sent.getValue("name").jsonPrimitive.content)
        assertEquals(
            "s1",
            sent.getValue("target").jsonObject.getValue("session").jsonPrimitive.content,
        )
    }

    @Test
    fun aBodyStandsBelowTheMessageAndABranchIsNamedAfterTheFirstLine() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        val rows = List(5) { "- Row $it" }.joinToString("\n")
        val whole = "TEA: Add the form\n\n$rows"
        files.commitText = "TEA: Add the form"
        files.commitBody = rows
        files.status = files.status(files.changed("a.kt"))
        files.after["git.startBranch"] =
            files.status(files.changed("a.kt"), branch = "add-the-form")
        openChanges()
        fun lines(): Int {
            val layouts = mutableListOf<TextLayoutResult>()
            tag("git-message").performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(layouts))
            }
            return layouts.single().lineCount
        }
        tag("git-message").assert(hasText(whole))
        assertEquals(7, lines())
        val shown = tag("git-message").getUnclippedBoundsInRoot().let { it.bottom - it.top }
        val line = 24.dp
        assertTrue("$shown", shown >= line * 6)

        tag("git-message").performTextReplacement("Mine\n\nWith more")
        press("git-write")
        tag("git-message").assert(hasText(whole))
        press("git-undo-text")
        tag("git-message").assert(hasText("Mine\n\nWith more"))
        press("git-write")
        press("git-branch")
        way("commit-new-branch")
        assertEquals(
            listOf("TEA: Add the form", "TEA: Add the form"),
            fake.params("git.startBranch").map { it.getValue("hint").jsonPrimitive.content },
        )
        assertEquals(
            whole,
            fake.params("git.commit").single().getValue("message").jsonPrimitive.content,
        )
    }

    @Test
    fun aMainBranchThatIsBehindCanStillStartABranch() = runTest {
        val fake = openList()
        fake.pull()
        val files = fake.files
        files.status =
            files
                .status(files.changed("a.kt"), upstream = files.upstream(0, 1, "origin/main"))
                .with("pushBehind" to JsonPrimitive(1))
        openChanges()
        tag("git-next").assertTextEquals("Commit")
        press("git-branch")
        assertEquals(1, fake.params("git.startBranch").size)
        assertTrue(fake.params("git.push").isEmpty())
    }

    @Test
    fun onTheMainBranchTheButtonSaysSoAndOffersABranch() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        files.commitText = "Add the form"
        files.status = files.status(files.changed("a.kt"))
        files.after["git.startBranch"] =
            files.status(files.changed("a.kt"), branch = "add-the-form")
        openChanges()
        tag("git-next").assertTextEquals("Commit and push to main")
        press("git-branch")
        assertEquals(
            "Add the form",
            fake.params("git.startBranch").single().getValue("hint").jsonPrimitive.content,
        )
        tag("git-next").assertTextEquals("Commit and push")
        tag("git-message").assert(hasText("Add the form"))
        assertFalse(exists("git-branch"))
        assertTrue(fake.params("git.push").isEmpty())
    }

    @Test
    fun oneWayDoesItAllAndThePullRequestStandsThereWithItsChecks() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        files.commitText = "Add the form"
        files.status = files.status(files.changed("a.kt"), branch = "topic")
        openChanges()
        files.status = files.status(branch = "topic", upstream = files.upstream(ahead = 0))
        files.ahead = true
        fake.pull(linked("topic"))
        way("commit-publish")
        val plan = fake.params("pullRequests.publish").single()
        assertEquals(JsonPrimitive("topic"), plan.getValue("expected").jsonObject["branch"])
        assertEquals(JsonPrimitive("main"), plan["base"])
        assertEquals("Fix login", plan.getValue("title").jsonPrimitive.content)
        val commit = plan.getValue("commit").jsonObject
        assertEquals("Add the form", commit.getValue("message").jsonPrimitive.content)
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-pull-line").assertTextContains("#42", substring = true)
        tag("git-pull-line").assertTextContains("Checks running: 1 of 2")
        assertFalse(exists("git-next"))
    }

    @Test
    fun thePullRequestOfAnotherBranchIsNotShownAsThisOne() = runTest {
        val fake = openList()
        fake.pull(linked("other"))
        fake.files.status = fake.files.status(branch = "topic")
        openChanges()
        assertFalse(exists("git-pull-line"))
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

    private fun TestScope.loseTheReplyTo(
        method: String,
        fake: FakeMachine,
        step: () -> Unit = { press("git-next") },
    ) {
        fake.hold(method)
        step()
        fake.drop()
        settle()
    }

    @Test
    fun aCommitMadeWhileTheConnectionWasLostTakesItsMessageAlong() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        files.after["git.commit"] = files.status().with(newHead)
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.commit", fake)
        tag("git-problem").assertTextContains("The outcome is unknown", substring = true)
        fake.connect()
        settle()
        assertFalse(exists("git-problem"))

        files.status = files.status(files.changed("b.kt")).with(newHead)
        fake.restart()
        settle()
        tag("git-message").assert(hasText("Add the form").not())
    }

    @Test
    fun aLostCommitReplyClearsTheMessageWhenOnlyUnstagedFilesRemain() = runTest {
        val fake = openList()
        val files = fake.files
        val unstaged = files.changed("b.kt")
        files.status =
            files.status(files.changed("a.kt", staged = "modified", unstaged = null), unstaged)
        files.after["git.commit"] =
            files.status(unstaged).with("head" to JsonPrimitive("b".repeat(40)))
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.commit", fake)
        tag("git-problem").assertTextContains("The outcome is unknown", substring = true)
        fake.connect()
        settle()
        assertFalse(exists("git-problem"))
        tag("git-message").assert(hasText("Add the form").not())
    }

    @Test
    fun aPullRequestOpenedWhileTheConnectionWasLostTakesTheMessageAlong() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        files.status = files.status(files.changed("a.kt"), branch = "topic")
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("pullRequests.publish", fake) { way("commit-publish") }
        tag("git-problem").assertTextContains("The outcome is unknown", substring = true)
        files.status = files.status(branch = "topic").with(newHead)
        fake.pull(linked("topic"))
        fake.connect()
        settle()
        assertFalse(exists("git-problem"))
        tag("git-pull-line").assertTextContains("#42", substring = true)

        files.status = files.status(files.changed("b.kt"), branch = "topic").with(newHead)
        fake.restart()
        settle()
        tag("git-message").assert(hasText("Add the form").not())
    }

    @Test
    fun aSecondTryWhileTheCommitIsStillBeingMadeDoesNotKeepItsMessage() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.commit", fake)
        fake.connect()
        settle()
        fake.failNext("git.commit", "git_busy", "Another Git command is running.")
        press("git-next")
        tag("git-problem").assertTextEquals("Another Git command is running.")

        files.status =
            files.status(files.changed("b.kt")).with("head" to JsonPrimitive("b".repeat(40)))
        fake.restart()
        settle()
        assertFalse(exists("git-problem"))
        tag("git-message").assert(hasText("Add the form").not())
    }

    @Test
    fun aCommitThatWasNeverSentKeepsItsMessageWhenSomeoneElseCommits() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.stage", fake)
        assertTrue(fake.params("git.commit").isEmpty())
        files.status =
            files.status(files.changed("b.kt")).with("head" to JsonPrimitive("b".repeat(40)))
        fake.connect()
        settle()
        tag("git-message").assert(hasText("Add the form"))
    }

    @Test
    fun theFormKeepsItsWordsButNotTheMessageOfACommitThatWasMade() = runTest {
        val fake = openList()
        val files = fake.files
        fake.pull()
        fake.account("signed-in")
        files.status = files.status(files.changed("a.kt"), branch = "topic")
        openChanges()
        openMenu()
        press("git-publish")
        tag("pull-title").performTextReplacement("Fix the login")
        tag("pull-commit").performTextReplacement("Add the form")
        loseTheReplyTo("pullRequests.publish", fake)
        files.status =
            files
                .status(files.changed("b.kt"), branch = "topic")
                .with("head" to JsonPrimitive("b".repeat(40)))
        fake.connect()
        settle()
        tag("pull-title").assert(hasText("Fix the login"))
        tag("pull-commit").assert(hasText("Add the form").not())
    }

    @Test
    fun aCommitThatWasNotMadeWhenTheConnectionWasLostKeepsItsMessage() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.commit", fake)
        fake.connect()
        settle()
        tag("git-problem").assertTextContains("The outcome is unknown", substring = true)
        tag("git-message").assert(hasText("Add the form"))
    }

    @Test
    fun anotherCommitMadeWhileTheConnectionWasLostLeavesTheMessage() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"))
        files.after["git.commit"] =
            files.status(files.changed("a.kt")).with("head" to JsonPrimitive("b".repeat(40)))
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.commit", fake)
        fake.connect()
        settle()
        tag("git-message").assert(hasText("Add the form"))
    }

    @Test
    fun wordsTypedAfterTheConnectionWasLostStay() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        files.after["git.commit"] = files.status().with(newHead)
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.commit", fake)
        tag("git-message").performTextReplacement("Something newer")
        fake.connect()
        settle()
        files.status = files.status(files.changed("b.kt")).with(newHead)
        fake.restart()
        settle()
        tag("git-message").assert(hasText("Something newer"))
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
        tag("git-next").assertTextEquals("Commit and push to main")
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
        assertOff("git-publish", "This branch has nothing to open a PR for")
        tag("git-fetch").assertExists()
    }

    @Test
    fun withoutARemoteEveryEntryStaysAndSaysWhyItIsOff() = runTest {
        val fake = openList()
        fake.pull(repository = false)
        val files = fake.files
        files.status = files.status(noRemote = true)
        openChanges()
        openMenu()
        for (name in listOf("git-fetch", "git-pull", "git-push")) {
            assertOff(name, "This repository has no remote")
            tag(name).performClick()
            settle()
            tag(name).assertIsDisplayed()
        }
        assertOff("git-publish", "This repository is not on GitHub")
        assertTrue(fake.params("git.fetch").isEmpty())
        assertTrue(fake.params("git.push").isEmpty())

        files.status = files.status()
        reconnect(fake)
        assertOn("git-fetch")
        assertOff("git-pull", "This branch has no upstream")
        assertOn("git-push")
        fake.drop()
        settle()
        for (name in listOf("git-fetch", "git-pull", "git-push", "git-publish")) assertOff(
            name,
            "Not connected",
        )
    }

    @Test
    fun theFirstReasonOfTheRepositoryStandsAtEachEntry() = runTest {
        val fake = openList()
        fake.pull()
        val files = fake.files
        openChanges()
        openMenu()
        suspend fun show(status: JsonObject) {
            files.status = status
            reconnect(fake)
        }
        val exchanging = listOf("git-pull", "git-push", "git-publish")
        show(files.status(files.conflicted("a.kt"), operation = "merge", noRemote = true))
        for (name in exchanging) assertOff(name, "Resolve the conflicts first")
        show(files.status(operation = "merge", noRemote = true))
        for (name in exchanging) assertOff(name, "A merge is in progress")
        show(files.status(noRemote = true).with("branch" to JsonNull))
        for (name in exchanging) assertOff(name, "HEAD is detached")
        assertOff("git-fetch", "This repository has no remote")
        show(files.status().with("head" to JsonNull))
        assertOff("git-push", "Make a commit first")
        show(files.status(upstream = files.upstream(ahead = 0)))
        for (name in listOf("git-fetch", "git-pull", "git-push")) assertOn(name)
        show(files.status(upstream = files.upstream(ahead = 0, behind = 1)))
        assertOn("git-push")
    }

    @Test
    fun openAPrSaysWhyItCannotBeOpened() = runTest {
        val fake = openList()
        val files = fake.files
        fake.account("signed-in")
        fake.failNext("pullRequests.get", "unknown_method", "Unknown method")
        openChanges()
        openMenu()
        assertFalse(exists("git-publish"))
        suspend fun read(linked: JsonElement, branch: String = "topic") {
            fake.pull(linked)
            files.status = files.status(branch = branch)
            reconnect(fake)
        }
        read(linked("topic"))
        assertOff("git-publish", "#42 is already open")
        read(linked("topic").state("draft"))
        assertOff("git-publish", "#42 is already open")
        read(linked("topic").state("merged"))
        assertOff("git-publish", "The PR of this branch is merged. Start a new branch")
        fake.pull(on = "main")
        files.status = files.status(files.changed("a.kt"))
        reconnect(fake)
        assertOff("git-publish", "This is the main branch. Start a branch first")
        read(linked("topic").state("closed"))
        assertOff("git-publish", "This branch has nothing to open a PR for")
        files.ahead = true
        read(JsonNull)
        assertOn("git-publish")
        press("git-publish")
        tag("pull-form").assertExists()
    }

    @Test
    fun anUntrustedFolderKeepsFetchAndOpenAPrOn() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(trust = "untrusted"), FakeMachine.session("s1")),
            )
        openList(fake)
        fake.pull()
        val files = fake.files
        files.ahead = true
        files.status = files.status(branch = "topic", upstream = files.upstream(ahead = 0))
        openChanges()
        openMenu()
        assertOn("git-fetch")
        assertOn("git-publish")
        for (name in listOf("git-pull", "git-push")) assertOff(name, "Trust this folder first")
    }

    @Test
    fun aRunningActionKeepsTheOthersOff() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf("git-stop")
        openList(fake)
        fake.pull()
        val files = fake.files
        files.ahead = true
        files.status = files.status(branch = "topic", upstream = files.upstream(ahead = 0))
        val gate = fake.hold("git.fetch")
        openChanges()
        openMenu()
        press("git-fetch")
        openMenu()
        assertOn("git-fetch")
        tag("git-fetch").assertTextEquals("Stop")
        for (name in listOf("git-pull", "git-push", "git-publish")) assertOff(
            name,
            "Another Git action is running",
        )
        gate.complete(Unit)
        settle()
        for (name in listOf("git-fetch", "git-pull", "git-push", "git-publish")) assertOn(name)
    }

    @Test
    fun theEntriesUnderTheArrowSayWhyTheyAreOff() = runTest {
        val fake = openWithEdit()
        press("commit-ways")
        assertOn("commit-only")
        assertOn("commit-publish")
        fake.drop()
        settle()
        assertOff("commit-only", "Not connected")
        assertOff("commit-publish", "Not connected")
        tag("commit-only").performClick()
        settle()
        tag("commit-only").assertIsDisplayed()
        assertTrue(fake.params("git.commit").isEmpty())
        fake.connect()
        settle()
        assertOn("commit-only")
        assertOn("commit-publish")
    }

    private val index = "a".repeat(64)
    private val newHead = "head" to JsonPrimitive("b".repeat(40))

    /** Leaves [entries] behind on the new branch, and [rest] of them after the commit. */
    private fun FakeMachine.startsBranch(
        entries: List<JsonObject>,
        rest: List<JsonObject> = emptyList(),
        index: String? = null,
    ) {
        fun on(files: List<JsonObject>) =
            this.files.status(*files.toTypedArray(), branch = "add-the-form")
        files.after["git.startBranch"] =
            if (index == null) on(entries) else on(entries).withIndex(index)
        files.after["git.commit"] = on(rest).with(newHead)
    }

    private val FakeMachine.writes
        get() =
            calls
                .map { it.method }
                .filter { it in setOf("git.startBranch", "git.stage", "git.commit", "git.push") }

    private fun TestScope.typeAndCommitOnNewBranch(text: String = "Add the form") {
        tag("git-message").performTextInput(text)
        way("commit-new-branch")
    }

    @Test
    fun oneWayCommitsTheChosenFilesOnANewBranchWithoutAPush() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = fake.features + listOf("git-commit-checkout", "git-auto-stage")
        openList(fake)
        fake.pull()
        val files = fake.files
        val all = listOf("a.kt", "b.kt", "c.kt").map { files.changed(it) }
        files.status = files.status(*all.toTypedArray()).withIndex(index)
        fake.startsBranch(all, listOf(all[2]), index = index)
        files.after["git.stage"] =
            files
                .status(
                    files.changed("a.kt", staged = "modified", unstaged = null),
                    files.changed("b.kt", staged = "modified", unstaged = null),
                    all[2],
                    branch = "add-the-form",
                )
                .withIndex("b".repeat(64))
        openChanges()
        way("choose-files")
        press("choose-2")
        val branch = fake.hold("git.startBranch")
        val commit = fake.hold("git.commit")
        typeAndCommitOnNewBranch(" Add the form ")
        tag("git-next").assertTextEquals("Starting a branch…").assertIsNotEnabled()
        tag("commit-ways").assertIsNotEnabled()
        branch.complete(Unit)
        settle()
        tag("git-next").assertTextEquals("Committing…").assertIsNotEnabled()
        openMenu()
        assertOff("git-push", "Another Git action is running")
        press("git-refresh")
        val reads = fake.params("pullRequests.get").size
        commit.complete(Unit)
        settle()

        assertEquals(listOf("git.startBranch", "git.stage", "git.commit"), fake.writes)
        assertEquals(
            JsonPrimitive("Add the form"),
            fake.params("git.startBranch").single()["hint"],
        )
        assertEquals(listOf("a.kt", "b.kt"), fake.params("git.stage").single().paths())
        val sent = fake.params("git.commit").single()
        assertEquals(JsonPrimitive("Add the form"), sent["message"])
        val checkout = sent.getValue("checkout").jsonObject
        assertEquals(JsonPrimitive("add-the-form"), checkout["branch"])
        assertEquals(JsonPrimitive("a".repeat(40)), checkout["head"])
        assertEquals(JsonPrimitive("b".repeat(64)), checkout["index"])
        tag("git-outcome").assertTextEquals("Committed bbbbbbb on add-the-form.")
        assertEquals(
            LiveRegionMode.Polite,
            tag("git-outcome").fetchSemanticsNode().config[SemanticsProperties.LiveRegion],
        )
        assertFalse(exists("git-message"))
        compose.onNodeWithText("add-the-form").assertExists()
        compose.onNodeWithText("c.kt", substring = true).assertExists()
        assertTrue(fake.params("pullRequests.get").size > reads)

        press("back")
        tap("menu-New session")
        press("session-changes")
        assertFalse(exists("git-outcome"))
    }

    @Test
    fun aCommitOnANewBranchWorksFromAnotherBranchAndWithoutOne() = runTest {
        val fake = openList()
        val files = fake.files
        val changed = files.changed("a.kt", staged = "modified", unstaged = null)
        files.status = files.status(changed, branch = "topic")
        fake.startsBranch(listOf(changed))
        openChanges()
        typeAndCommitOnNewBranch()
        assertEquals(listOf("git.startBranch", "git.commit"), fake.writes)
        assertFalse(exists("git-next"))
        tag("git-outcome").assertExists()

        files.status = files.status(changed).with("branch" to JsonNull)
        openMenu()
        press("git-refresh")
        typeAndCommitOnNewBranch()
        assertEquals(2, fake.params("git.commit").size)
        openMenu()
        press("git-fetch")
        assertFalse(exists("git-outcome"))
    }

    @Test
    fun aCommitOnANewBranchIsOffWithTheReasonOfACommitAndTwoOfItsOwn() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        press("commit-ways")
        assertOff("commit-new-branch", "Write a commit message")
        press("choose-files")
        tag("git-message").performTextInput("Add the form")
        press("commit-ways")
        assertOn("commit-new-branch")
        files.status = files.status(files.changed("a.kt")).with("head" to JsonNull)
        reconnect(fake)
        assertOff("commit-new-branch", "Make a commit first")

        files.status = files.status(files.changed("a.kt"))
        reconnect(fake)
        fake.failNext("git.startBranch", "unknown_method", "Unknown method")
        press("commit-new-branch")
        tag("git-problem").assertTextContains("The server is too old", substring = true)
        assertEquals(listOf("git.startBranch"), fake.writes)
        press("commit-ways")
        assertOff("commit-new-branch", "Update the server to do this")
        reconnect(fake)
        assertOn("commit-new-branch")
    }

    @Test
    fun aRefusedCommitOnANewBranchSaysBothAndTheNextCommitStaysThere() = runTest {
        val fake = openList()
        val files = fake.files
        val both = listOf(files.changed("a.kt"), files.changed("b.kt"))
        files.commitText = "Add the form"
        files.status = files.status(*both.toTypedArray())
        fake.startsBranch(both, listOf(both[1]))
        openChanges()
        way("choose-files")
        press("choose-1")
        tag("git-message").assert(hasText("Add the form"))
        files.commitText = "Something else"
        fake.failNext("git.commit", "hook_failed", "The hook said no.")
        val commit = fake.hold("git.commit")
        way("commit-new-branch")
        press("back")
        commit.complete(Unit)
        settle()
        tap("menu-New session")
        press("session-changes")
        tag("git-problem")
            .assertTextEquals(
                "The changes are now on add-the-form, but were not committed. The hook said no."
            )
        compose.onNodeWithText("add-the-form").assertExists()
        tag("git-message").assert(hasText("Add the form"))
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()

        press("git-next")
        assertEquals(1, fake.params("git.startBranch").size)
        assertEquals(2, fake.params("git.commit").size)
        assertFalse(exists("git-message"))
    }

    @Test
    fun aCheckoutThatChangedBeforeGetsNoNewBranch() = runTest {
        val fake = openList()
        val files = fake.files
        val changed = files.changed("a.kt")
        files.status = files.status(changed).withIndex(index)
        openChanges()
        files.status = files.status(changed, branch = "other").withIndex(index)
        typeAndCommitOnNewBranch()
        tag("git-problem").assertTextEquals("The checkout changed. Refresh and try again.")
        files.status = files.status(changed, branch = "other").withIndex("b".repeat(64))
        way("commit-new-branch")
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
        assertTrue(fake.writes.isEmpty())
        tag("git-message").assert(hasText("Add the form"))
    }

    @Test
    fun aBranchThatCannotBeMadeLeavesEverythingAsItWas() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("a.kt"))
        openChanges()
        fake.failNext("git.startBranch", "git_failed", "The branch cannot be made.")
        typeAndCommitOnNewBranch()
        tag("git-problem").assertTextEquals("The branch cannot be made.")
        assertEquals(listOf("git.startBranch"), fake.writes)
        tag("git-message").assert(hasText("Add the form"))
    }

    @Test
    fun aLostReplyToTheCommitIsRecognisedOnTheNewBranch() = runTest {
        val fake = openList()
        val files = fake.files
        val changed = files.changed("a.kt", staged = "modified", unstaged = null)
        files.status = files.status(changed)
        fake.startsBranch(listOf(changed))
        openChanges()
        tag("git-message").performTextInput("Add the form")
        loseTheReplyTo("git.commit", fake) { way("commit-new-branch") }
        tag("git-problem")
            .assertTextContains("The changes are now on add-the-form. ", substring = true)
        tag("git-problem").assertTextContains("The outcome is unknown", substring = true)
        fake.connect()
        settle()
        assertFalse(exists("git-problem"))
        files.status = files.status(files.changed("b.kt"), branch = "add-the-form").with(newHead)
        reconnect(fake)
        tag("git-message").assert(hasText("Add the form").not())
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-mdpi", fontScale = 2f)
    fun aLongReasonWrapsAndIsWhole() = runTest {
        val fake = openList()
        fake.pull(linked("topic").state("merged"))
        fake.files.status = fake.files.status(branch = "topic")
        openChanges()
        openMenu()
        val reason = "The PR of this branch is merged. Start a new branch"
        tag("git-publish").assertHeightIsAtLeast(48.dp)
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(reason, useUnmergedTree = true).performSemanticsAction(
            SemanticsActions.GetTextLayoutResult
        ) {
            assertTrue(it(layouts))
        }
        assertTrue(layouts.single().lineCount > 1)
        assertFalse(layouts.single().hasVisualOverflow)
    }

    @Test
    fun pushChangesToPutOnGitHubWhenTheServerStartsOfferingIt() = runTest {
        val fake = openList()
        fake.files.status = fake.files.status(noRemote = true)
        openChanges()
        openMenu()
        assertOff("git-push", "This repository has no remote")
        tag("git-github").assertDoesNotExist()
        press("git-refresh")
        fake.features = fake.features + "put-on-github"
        fake.restart()
        settle()
        openMenu()
        tag("git-push").assertDoesNotExist()
        tag("git-github").assertExists()
    }

    @Test
    fun putFolderOnGitHub() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = fake.features + listOf("put-on-github", "git-push-checkout")
        openList(fake)
        fake.files.status = fake.files.status(noRemote = true)
        fake.answers("git.repositoryOwners") {
            buildJsonObject {
                putJsonArray("owners") {
                    addJsonObject { put("login", "sam") }
                    addJsonObject { put("login", "team") }
                }
            }
        }
        openChanges()
        openMenu()
        press("git-github")
        tag("github-name").assertTextContains("app")
        tag("github-public").assertIsOff()
        press("github-owner-team")
        tag("github-name").performTextReplacement("notes")
        tag("github-public").performScrollTo().performClick()
        settle()
        compose.onNodeWithText("Everyone can read all files and their history.").assertExists()
        openMenu()
        assertOff("git-github", "The form is open below")
        press("git-refresh")
        compose.activityRule.scenario.recreate()
        settle()
        tag("github-put").performScrollTo().performClick()
        settle()
        val sent = fake.params("git.putOnGitHub").single()
        assertEquals(JsonPrimitive("main"), sent.getValue("checkout").jsonObject["branch"])
        assertEquals("team", sent.getValue("owner").jsonPrimitive.content)
        assertEquals("notes", sent.getValue("name").jsonPrimitive.content)
        assertFalse(sent.getValue("private").jsonPrimitive.boolean)
    }
}

internal fun FakeMachine.statusPages(
    all: JsonObject,
    page: JsonObject,
    path: String,
    last: JsonObject,
) {
    val counts = "counts" to all.getValue("repository").jsonObject.getValue("counts")
    answers("git.status") { params ->
        if ("after" in params) last.with(counts)
        else
            buildJsonObject {
                val first = page.with("truncated" to JsonPrimitive(true), counts)
                for ((key, value) in first) put(key, value)
                putJsonObject("next") {
                    put("group", 1)
                    put("path", path)
                }
            }
    }
}

internal fun JsonObject.withIndex(index: String) = with("index" to JsonPrimitive(index))

private fun JsonObject.with(vararg changed: Pair<String, JsonElement>) =
    JsonObject(this + ("repository" to JsonObject(getValue("repository").jsonObject + changed)))
