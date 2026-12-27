package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.app.Application
import android.os.Bundle
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.AGENT_DESKTOPS
import io.github.wilsonwan.whaleshark.protocol.DESKTOP_CONTROL
import io.github.wilsonwan.whaleshark.protocol.FILE_VIEWS
import io.github.wilsonwan.whaleshark.protocol.MoveChoice
import io.github.wilsonwan.whaleshark.protocol.MoveTicket
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedForge
import io.github.wilsonwan.whaleshark.sessions.ScriptedTerminals
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@Config(shadows = [ConversationClock::class])
class EndedByAndroidTest : ShellFixture(ConversationClock.rule()) {
    private val firstRun = appRun

    @After
    fun sameRun() {
        appRun = firstRun
    }

    private fun TestScope.settle() =
        repeat(8) {
            testScheduler.advanceTimeBy(200)
            flush()
        }

    private fun TestScope.press(name: String) {
        tap(name)
        settle()
    }

    private fun TestScope.openFromMenu(entry: String) {
        press("session-s1")
        openFromConversation(entry)
    }

    private fun TestScope.openFromConversation(entry: String) {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        press(entry)
    }

    /** Leaves nothing of the app but what Android keeps, and shows the app again. */
    private fun TestScope.endAndReturn() {
        val end =
            object : Application.ActivityLifecycleCallbacks {
                override fun onActivityDestroyed(activity: Activity) {
                    appRun = "next to $appRun"
                    app.drafts.work.removeMachine("m")
                    app.shell.machines.value =
                        app.shell.machines.value?.map {
                            it.sessions?.cancel()
                            val again =
                                app.createSessions(
                                    checkNotNull(it.connection),
                                    MutableStateFlow(it.project.value),
                                )
                            again.made = checkNotNull(it.sessions).made
                            it.copy(sessions = again)
                        }
                }

                override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit

                override fun onActivityStarted(activity: Activity) = Unit

                override fun onActivityResumed(activity: Activity) = Unit

                override fun onActivityPaused(activity: Activity) = Unit

                override fun onActivityStopped(activity: Activity) = Unit

                override fun onActivitySaveInstanceState(activity: Activity, out: Bundle) = Unit
            }
        val before = appRun
        app.registerActivityLifecycleCallbacks(end)
        compose.activityRule.scenario.recreate()
        app.unregisterActivityLifecycleCallbacks(end)
        assertNotEquals(before, appRun)
        settle()
    }

    @Test
    fun moveRetryRestoresChoicesWithoutStartingAgain() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.features += SESSION_MOVE
        fake.failNext("sessions.startMove", "session_busy", "Try again.")
        openList(fake)
        settle()
        fun machine() = checkNotNull(shell.machines.value?.single()?.sessions)
        val choice = MoveSelection("22222222-2222-4222-8222-222222222222", "folder", "fake", false)
        val ticket =
            MoveTicket(
                "a".repeat(64),
                System.currentTimeMillis() + 600_000,
                MoveChoice("fake", null, null, PermissionMode.ASK),
            )
        compose.runOnIdle {
            machine().moving.start(checkNotNull(machine().connection), "s", choice, ticket)
        }
        settle()
        endAndReturn()
        assertEquals(choice, machine().moving.previous("s"))
        assertEquals(1, fake.params("sessions.startMove").size)
    }

    private suspend fun TestScope.longConversation(): FakeMachine {
        fun row(i: Int) = buildJsonObject {
            put("kind", "user")
            put("id", "u$i")
            put("seq", i)
            put("rev", i)
            put("time", 1)
            put("text", "message $i")
        }
        return FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1"), FakeMachine.session("s2")),
                mapOf("s1" to (1..240).map(::row), "s2" to (1..60).map(::row)),
            )
            .also { openList(it) }
    }

    private fun shown(text: String) = compose.onNodeWithText(text).assertIsDisplayed()

    private fun top() = compose.onNodeWithText("message 100").getUnclippedBoundsInRoot().top

    private fun TestScope.readFarBack() {
        val sessions = checkNotNull(app.shell.machines.value?.single()?.sessions)
        sessions.place = SessionPlace("s1", "u100", 100, 11)
        settle()
        shown("message 101")
    }

    @Test
    fun theConversationIsWhereItWasRead() = runTest {
        longConversation()
        press("session-s1")
        shown("message 240")
        readFarBack()
        val before = top()
        endAndReturn()
        assertEquals(before, top())
        endAndReturn()
        assertEquals(before, top())
        press("jump-latest")
        shown("message 240")
        endAndReturn()
        shown("message 240")
    }

    @Test
    fun aDesktopRestoredBeforeTheDeviceListStillNeedsControl() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.devices.offer()
        fake.features = fake.features + AGENT_DESKTOPS + DESKTOP_CONTROL
        val id = "desktop/one"
        fake.devices.add(id, "Editor", kind = "desktop")
        fake.devices.has(id, "session" to JsonPrimitive("s1"), "platform" to JsonPrimitive("linux"))
        openList(fake)
        press("session-s1")
        press("watch-desktop")
        val list = fake.hold("devices.list")
        endAndReturn()
        list.complete(Unit)
        settle()
        val transfer = fake.devices.attached.keys.last()
        fake.devices.size(transfer, 800, 600)
        fake.devices.picture(transfer, testPng(800, 600), full = true, file = true)
        settle()
        val conflict = "Another window controls this desktop."
        fake.failNext("devices.control", "conflict", conflict)
        press("take-control")
        tag("device-control").assertTextEquals("Watching desktop")
        compose.onNodeWithText(conflict).assertIsDisplayed()
    }

    @Test
    fun theDeviceThatWasWatchedIsShownAgain() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
            )
        fake.devices.offer()
        fake.devices.add("emulator-5554", "Pixel 9")
        fake.devices.add("emulator-5556", "Small phone")
        openList(fake)
        openFromMenu("session-device")
        press("device-emulator-5556")
        shown("Small phone")
        endAndReturn()
        tag("device").assertIsDisplayed()
        shown("Small phone")
        press("back")
        tag("devices").assertIsDisplayed()
        shown("Pixel 9")
    }

    @Test
    fun theConversationUnderAPageIsWhereItWasReadToo() = runTest {
        longConversation()
        press("session-s1")
        readFarBack()
        val before = top()
        openFromConversation("session-files")
        endAndReturn()
        tag("files").assertIsDisplayed()
        press("back")
        assertEquals(before, top())
    }

    @Test
    fun theFilesPageHasItsFolderAndItsFile() = runTest {
        val fake = openList()
        val lines = (1..200).joinToString("") { "row $it\n" }
        fake.files.read = { fake.files.page(lines) }
        openFromMenu("session-files")
        press("entry-0")
        endAndReturn()
        tag("file-part-0").assertTextContains("docs")
        press("file-root")
        press("entry-2")
        tag("file-lines").performScrollToIndex(120)
        settle()
        endAndReturn()
        compose.onNode(isHeading() and hasText("alias")).assertExists()
        tag("line-121").assertIsDisplayed()
        tag("line-1").assertDoesNotExist()
        press("back")
        tag("file-entries").assertIsDisplayed()
        tag("file-query").performTextInput("row")
        settle()
        endAndReturn()
        tag("file-query").assertTextContains("row")
    }

    @Test
    fun aMarkdownMatchReturnsToItsRawLineWithoutChangingTheChoice() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(FILE_VIEWS)
        fake.files.list = { fake.files.listing("", listOf("notes.md")) }
        fake.files.search = { fake.files.matches("notes.md", line = 75) }
        val lines = (1..200).joinToString("") { "row $it\n" }
        fake.files.read = { fake.files.page(lines) }
        openList(fake)
        openFromMenu("session-files")
        tag("file-query").performTextInput("row")
        settle()
        press("match-0-0")
        tag("file-raw").assertIsSelected()
        tag("file-lines").performScrollToIndex(120)
        settle()
        endAndReturn()
        tag("file-raw").assertIsSelected()
        tag("line-121").assertIsDisplayed()
        press("back")
        press("back")
        press("entry-0")
        tag("file-shown").assertIsSelected()
    }

    @Test
    fun aFileThatIsGoneLeadsBackToItsFolder() = runTest {
        val fake = openList()
        openFromMenu("session-files")
        press("entry-2")
        fake.failNext("files.read", "not_found", "It is gone.")
        endAndReturn()
        compose.onNodeWithText("It is gone.").assertExists()
        press("back")
        tag("file-entries").assertIsDisplayed()
    }

    private suspend fun TestScope.changes(
        lines: Int = 1,
        staged: Boolean = false,
        partial: Boolean = false,
    ): FakeMachine {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                if (staged)
                    files.changed(
                        "a.kt",
                        staged = "modified",
                        unstaged = "modified".takeIf { partial },
                    )
                else files.changed("a.kt"),
                files.changed("b.kt"),
                branch = "topic",
            )
        if (staged) files.diffs["staged:a.kt"] = files.diff("a.kt", listOf("a.kt 1"))
        for (name in listOf("a.kt", "b.kt")) files.diffs["unstaged:$name"] =
            files.diff(name, (1..lines).map { "$name $it" })
        val read = ScriptedForge().answer("pullRequests.get", JsonObject(emptyMap()))
        fake.answers("pullRequests.get") {
            JsonObject(
                read + mapOf("pullRequest" to JsonNull, "suggestedBase" to JsonPrimitive("main"))
            )
        }
        fake.answers("forge.account") {
            buildJsonObject {
                put("state", "signed-in")
                put("login", "octo")
            }
        }
        openFromMenu("session-changes")
        return fake
    }

    private fun TestScope.awaitLine(words: String) =
        compose.waitUntil(10_000) {
            flush()
            compose.onAllNodes(hasContentDescription(words)).fetchSemanticsNodes().isNotEmpty()
        }

    @Test
    fun openingTheChooserKeepsTheStagedCommit() = runTest {
        val fake = changes(staged = true)
        press("commit-ways")
        press("choose-files")
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        tag("git-message").performTextInput("Save the first file")
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        press("commit-ways")
        press("commit-only")
        assertNotEquals(JsonPrimitive(true), fake.params("git.commit").single()["all"])
        assertTrue(fake.params("git.stage").isEmpty())
    }

    @Test
    fun explicitlyAddingTheUnstagedFileSurvivesRestoration() = runTest {
        val fake = changes(staged = true)
        press("commit-ways")
        press("choose-files")
        press("choose-1")
        tag("git-message").performTextInput("Save both files")
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOn()
        press("commit-ways")
        press("commit-only")
        val staged = fake.params("git.stage").single().getValue("paths").jsonArray
        assertEquals(listOf("b.kt"), staged.map { it.jsonPrimitive.content })
    }

    @Test
    fun aRestoredSelectionDoesNotTakeANewPage() = runTest {
        restoreWithNewPage(explicit = true)
    }

    @Test
    fun anUntouchedPickerDoesNotTakeANewPage() = runTest {
        restoreWithNewPage(explicit = false)
    }

    private suspend fun TestScope.restoreWithNewPage(explicit: Boolean) {
        val fake = changes(staged = explicit)
        press("commit-ways")
        press("choose-files")
        if (explicit) press("choose-1")
        tag("git-message").performTextInput("Save both files")
        val files = fake.files
        val first = checkNotNull(files.status)
        val c = files.changed("c.kt")
        val a = if (explicit) files.changed("a.kt", "modified", null) else files.changed("a.kt")
        fake.statusPages(
            files.status(a, files.changed("b.kt"), c, branch = "topic"),
            first,
            "b.kt",
            files.status(c, branch = "topic"),
        )
        endAndReturn()
        press("commit-ways")
        press("commit-only")
        val staged = fake.params("git.stage").single().getValue("paths").jsonArray
        val expected = if (explicit) listOf("b.kt") else listOf("a.kt", "b.kt")
        assertEquals(expected, staged.map { it.jsonPrimitive.content })
    }

    @Test
    fun untouchedPickerStillUsesTheIndexAfterRestart() = runTest {
        val fake = changes(staged = true, partial = true)
        press("commit-ways")
        press("choose-files")
        tag("git-message").performTextInput("Save")
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun restoredPickerLeavesNewFilesUncheckedOnRefresh() = runTest {
        val fake = changes(staged = true, partial = true)
        val files = fake.files
        press("commit-ways")
        press("choose-files")
        tag("git-message").performTextInput("Keep the staged part")
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        files.status =
            files.status(
                files.changed("a.kt", staged = "modified"),
                files.changed("b.kt"),
                files.changed("c.kt"),
                branch = "topic",
            )
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        tag("choose-2").assertIsOff()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.unstage").isEmpty())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun restoredExclusionsSurviveAnIndexRefresh() = runTest {
        val fake = changes(staged = true, partial = true)
        val files = fake.files
        press("commit-ways")
        press("choose-files")
        tag("git-message").performTextInput("Keep the first")
        endAndReturn()
        tag("choose-1").assertIsOff()
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"), branch = "topic")
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
        press("choose-0")
        press("choose-0")
        press("commit-ways")
        press("commit-only")
        val staged = fake.params("git.stage").single().getValue("paths").jsonArray
        assertEquals(listOf("a.kt"), staged.map { it.jsonPrimitive.content })
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun restoredPickerChecksLaterPagesBeforeCommitting() = runTest {
        val fake = changes(staged = true, partial = true)
        val files = fake.files
        fake.statusPages(
            checkNotNull(files.status),
            files.status(files.changed("a.kt", staged = "modified"), branch = "topic"),
            "a.kt",
            files.status(files.changed("b.kt"), branch = "topic"),
        )
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        press("commit-ways")
        press("choose-files")
        tag("more-changes").assertExists()
        tag("git-message").performTextInput("Keep the staged part")
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.unstage").isEmpty())
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun aCommitHasItsMessageAndItsFiles() = runTest {
        val fake = changes()
        press("commit-ways")
        press("choose-files")
        press("choose-1")
        tag("git-message").performTextInput("Add the first")
        endAndReturn()
        tag("choose-1").assertIsOff()
        tag("git-message").assert(hasText("Add the first"))
        press("back")
        endAndReturn()
        openFromConversation("session-changes")
        tag("git-message").assert(hasText("Add the first"))
        press("commit-ways")
        press("commit-only")
        val staged = fake.params("git.stage").single().getValue("paths").jsonArray
        assertEquals(listOf("a.kt"), staged.map { it.jsonPrimitive.content })
    }

    @Test
    fun untouchedPickerKeepsReviewedFilesWhenTheIndexIsCleared() = runTest {
        val fake = changes(staged = true, partial = true)
        val files = fake.files
        press("commit-ways")
        press("choose-files")
        tag("git-message").performTextInput("Keep the first")
        files.status =
            files.status(
                files.changed("a.kt"),
                files.changed("b.kt"),
                files.changed("c.kt"),
                branch = "topic",
            )
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        tag("choose-2").assertIsOff()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
        press("choose-0")
        press("choose-0")
        press("commit-ways")
        press("commit-only")
        val staged = fake.params("git.stage").single().getValue("paths").jsonArray
        assertEquals(listOf("a.kt"), staged.map { it.jsonPrimitive.content })
        assertEquals(1, fake.params("git.commit").size)
    }

    private fun TestScope.chooseFromThree(fake: FakeMachine, staged: String? = null) {
        val files = fake.files
        files.status =
            files.status(
                files.changed("a.kt", staged = staged),
                files.changed("b.kt"),
                files.changed("c.kt"),
                branch = "topic",
            )
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        press("commit-ways")
        press("choose-files")
    }

    @Test
    fun restoringMatchingPathsKeepsTheStagedVersion() = runTest {
        val fake = changes()
        val files = fake.files
        chooseFromThree(fake)
        press("choose-1")
        press("choose-2")
        tag("git-message").performTextInput("Keep the staged part")
        files.status =
            files.status(
                files.changed("a.kt", staged = "modified"),
                files.changed("c.kt"),
                branch = "topic",
            )
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
        press("commit-ways")
        press("commit-only")
        assertEquals(1, fake.params("git.commit").size)
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.unstage").isEmpty())
    }

    @Test
    fun reviewedIndexSurvivesRestoration() = runTest {
        val fake = changes(staged = true, partial = true)
        val files = fake.files
        files.status = files.status!!.withIndex("c".repeat(64))
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        press("commit-ways")
        press("choose-files")
        press("choose-1")
        tag("git-message").performTextInput("Save both")
        files.status = files.status!!.withIndex("d".repeat(64))
        endAndReturn()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
    }

    @Test
    fun choiceAfterRestoreStillRequiresTheStagedVersion() = runTest {
        val fake = changes(staged = true, partial = true)
        press("commit-ways")
        press("choose-files")
        press("choose-1")
        tag("git-message").performTextInput("Save both")
        val files = fake.files
        files.status = files.status(files.changed("a.kt"), files.changed("b.kt"), branch = "topic")
        endAndReturn()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
    }

    @Test
    fun restoringKeepsCheckedUnstagedFiles() = runTest {
        val fake = changes(staged = true, partial = true)
        val files = fake.files
        val original = files.status
        chooseFromThree(fake, staged = "modified")
        press("choose-1")
        tag("git-message").performTextInput("Keep both")
        files.status = original
        endAndReturn()
        tag("choose-1").assertIsOn()
        press("commit-ways")
        press("commit-only")
        val staged = fake.params("git.stage").single().getValue("paths").jsonArray
        assertEquals(listOf("b.kt"), staged.map { it.jsonPrimitive.content })
        assertEquals(1, fake.params("git.commit").size)
    }

    @Test
    fun restoringWithoutTheExcludedFileKeepsTheStagedVersion() = runTest {
        val fake = changes()
        val files = fake.files
        press("commit-ways")
        press("choose-files")
        press("choose-1")
        tag("git-message").performTextInput("Keep the staged part")
        files.status = files.status(files.changed("a.kt", staged = "modified"), branch = "topic")
        endAndReturn()
        press("commit-ways")
        press("commit-only")
        assertTrue(fake.params("git.commit").isEmpty())
        tag("git-problem").assertTextEquals("The staged files changed. Review them and try again.")
        press("commit-ways")
        press("commit-only")
        assertEquals(1, fake.params("git.commit").size)
        assertTrue(fake.params("git.stage").isEmpty())
        assertTrue(fake.params("git.unstage").isEmpty())
    }

    @Test
    fun absentExclusionLeavesTheNextIndexAlone() = runTest {
        val fake = changes()
        val files = fake.files
        press("commit-ways")
        press("choose-files")
        press("choose-1")
        tag("git-message").performTextInput("Add the first")
        endAndReturn()
        files.after["git.commit"] = files.status(files.changed("b.kt"), branch = "topic")
        press("commit-ways")
        press("commit-only")
        files.status = files.status(files.changed("c.kt", staged = "modified"), branch = "topic")
        val changes = app.shell.machines.value!!.single().sessions!!.changes("s1")
        compose.runOnIdle { changes.load() }
        settle()
        endAndReturn()
        tag("git-message").performTextInput("Keep the staged part")
        press("commit-ways")
        press("commit-only")
        assertEquals(2, fake.params("git.commit").size)
        assertEquals(1, fake.params("git.stage").size)
    }

    @Test
    fun filesThatChangedSinceTheChoiceAreNewAndStayOut() = runTest {
        val fake = changes()
        val files = fake.files
        press("commit-ways")
        press("choose-files")
        press("choose-1")
        tag("git-message").performTextInput("Add the first")
        files.status = files.status(files.changed("a.kt"), files.changed("c.kt"), branch = "topic")
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
        compose.onNodeWithText("New since you chose").assertExists()
        endAndReturn()
        compose.onNodeWithText("New since you chose").assertExists()
        tag("choose-1").assertIsOff()
        files.status =
            files.status(
                files.changed("a.kt"),
                files.changed("b.kt"),
                files.changed("c.kt"),
                files.untracked("d.kt"),
                branch = "topic",
            )
        endAndReturn()
        for ((index, chosen) in listOf(true, false, false, false).withIndex()) {
            tag("changes").performScrollToNode(hasTestTag("choose-$index"))
            if (chosen) tag("choose-$index").assertIsOn() else tag("choose-$index").assertIsOff()
        }
        press("choose-3")
        tag("choose-3").assertIsOn()
        press("commit-ways")
        press("commit-only")
        val staged = fake.params("git.stage").single().getValue("paths").jsonArray
        assertEquals(listOf("a.kt", "d.kt"), staged.map { it.jsonPrimitive.content })
    }

    @Test
    fun aChoiceOfAllFilesStillTakesNoNewOne() = runTest {
        val fake = changes()
        val files = fake.files
        press("commit-ways")
        press("choose-files")
        files.status = files.status(files.changed("a.kt"), files.changed("c.kt"), branch = "topic")
        endAndReturn()
        tag("choose-0").assertIsOn()
        tag("choose-1").assertIsOff()
    }

    @Test
    fun aCommentOnACommitWaitsWhenTheWorkingTreeReturns() = runTest {
        openList(machineWithCommits())
        openFromMenu("session-changes")
        openMenuOf("changes-page")
        press("changes-commits")
        compose.onNodeWithText("Latest").performClick()
        val words = "Line 1, added: saved"
        awaitLine(words)
        compose.onNodeWithContentDescription(words).performClick()
        settle()
        tag("comment-field").performTextInput("Check this.")
        settle()
        endAndReturn()
        awaitLine("Line 1, added: working")
        tag("comment-field").assertDoesNotExist()
        tag("comment-1").assertTextContains("Check this.")
        tag("comments-send").assertTextEquals("Send 1 comment")
    }

    @Test
    fun theChangesAreWhereTheyWereReadWithTheCommentBeingWritten() = runTest {
        changes(lines = 60)
        val words = "Line 40, added: b.kt 40"
        awaitLine("Line 1, added: a.kt 1")
        press("change-0")
        compose.waitUntil(10_000) {
            flush()
            app.shell.machines.value?.single()?.sessions?.changes("s1")?.total != null
        }
        tag("changes").performScrollToNode(hasContentDescription(words))
        compose.onNodeWithContentDescription(words).performClick()
        settle()
        tag("comment-field").performTextInput("Name it")
        settle()
        endAndReturn()
        awaitLine(words)
        compose.onNodeWithContentDescription(words).assertIsDisplayed()
        tag("comment-field").assert(hasText("Name it"))
        press("comment-add")
        tag("comments-send").assertTextEquals("Send 1 comment")
    }

    @Test
    fun draftsOnBothBranchesSurviveRecreation() = runTest {
        val fake = changes()
        fun openForm() {
            compose
                .onNode(
                    hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("changes-page"))
                )
                .performClick()
            press("git-publish")
        }
        suspend fun switchTo(branch: String) {
            systemBack()
            settle()
            fake.drop()
            settle()
            fake.files.status = fake.files.status(fake.files.changed("a.kt"), branch = branch)
            fake.connect()
            settle()
            openForm()
        }
        openForm()
        tag("pull-title").performTextReplacement("My topic")
        switchTo("another")
        tag("pull-title").performTextReplacement("My other topic")
        endAndReturn()
        tag("pull-title").assert(hasText("My other topic"))
        switchTo("topic")
        tag("pull-title").assert(hasText("My topic"))
    }

    @Test
    fun aPullRequestIsStillBeingWritten() = runTest {
        val fake = changes()
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("changes-page")))
            .performClick()
        press("git-publish")
        tag("pull-title").performTextReplacement("Mine")
        endAndReturn()
        tag("pull-form").assertIsDisplayed()
        tag("pull-title").assert(hasText("Mine"))
        tag("pull-body").assert(hasText("Keep the cookie."))
        assertEquals(1, fake.params("pullRequests.generate").size)
        systemBack()
        settle()
        tag("changes-page").assertIsDisplayed()
    }

    @Test
    fun theChosenTerminalIsShown() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        val terminals = ScriptedTerminals(fake)
        terminals.offer()
        terminals.add("a", "Terminal 1")
        terminals.add("b", "Terminal 2")
        openList(fake)
        openFromMenu("session-terminal")
        press("terminal-b")
        endAndReturn()
        tag("terminal-b").assertIsSelected()
    }

    @Test
    fun theBrowserOpensItsPageAgain() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(PORT_STREAMS, SESSION_PORTS)
        fake.answers("ports.list") { buildJsonObject { putJsonArray("ports") {} } }
        openList(fake)
        openFromMenu("session-browser")
        tag("browser-address").performTextReplacement("3000/cart?token=abc#top")
        tag("browser-address").performImeAction()
        settle()
        endAndReturn()
        assertEquals(2, pages.made.size)
        assertEquals("load http://localhost:3000/cart", pages.made.last().did.first())
        tag("browser-address").assertTextEquals("localhost:3000/cart")
        openMenuOf("browser")
        press("browser-close")
        endAndReturn()
        assertEquals(2, pages.made.size)
    }

    private fun openMenuOf(page: String) {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag(page)))
            .performClick()
    }

    @Test
    fun aNewNameIsStillBeingWritten() = runTest {
        openList()
        press("session-s1")
        openFromConversation("menu-Rename")
        tag("session-title").performTextReplacement("Half a na")
        endAndReturn()
        tag("session-title").assert(hasText("Half a na"))
    }
}
