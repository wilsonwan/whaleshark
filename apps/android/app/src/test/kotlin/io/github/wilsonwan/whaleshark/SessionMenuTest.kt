package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.AUTOMATIC_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.MANUAL_WAKE
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.RESTART_AGENT
import io.github.wilsonwan.whaleshark.protocol.SESSION_FOLDER_MOVE
import io.github.wilsonwan.whaleshark.protocol.SESSION_LINKS
import io.github.wilsonwan.whaleshark.protocol.archiveSession
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SnoozeDay
import io.github.wilsonwan.whaleshark.saved.SnoozeTime
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class SessionMenuTest : ComputersFixture() {
    @Test
    fun automaticArchiveInTheListAndConversationShowsTheSameExemption() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features += AUTOMATIC_ARCHIVE
        openList(fake)
        more("s1")
        tag("menu-auto-archive").performScrollTo().assertHeightIsAtLeast(48.dp).performClick()
        tag("archive-computer").assertIsSelected()
        tag("archive-never").assertIsNotSelected().assertHeightIsAtLeast(48.dp).performClick()
        flush()
        assertEquals(
            JsonPrimitive(true),
            fake.params("sessions.setAutoArchive").single()["neverAutoArchive"],
        )
        compose.onNodeWithTag("row-archive-exempt", useUnmergedTree = true).assertExists()
        tap("session-s1")
        loaded("message")
        compose.onNodeWithTag("conversation-archive-exempt", useUnmergedTree = true).assertExists()
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        tag("menu-auto-archive").performScrollTo().performClick()
        tag("archive-never").assertIsSelected()
        tag("archive-computer").assertIsNotSelected().performClick()
        flush()
        assertEquals(
            JsonPrimitive(false),
            fake.params("sessions.setAutoArchive").last()["neverAutoArchive"],
        )
    }

    @Test
    fun anOlderComputerGetsNoAutomaticArchiveChoice() = runTest {
        val fake = openList()
        more("s1")
        tag("menu-auto-archive").assertDoesNotExist()
        assertTrue(fake.params("sessions.setAutoArchive").isEmpty())
    }

    private fun clipboardText(): String {
        val clipboard = compose.activity.getSystemService(ClipboardManager::class.java)
        val clip = checkNotNull(clipboard.primaryClip)
        assertEquals(1, clip.itemCount)
        assertTrue(clip.description.hasMimeType("text/plain"))
        return clip.getItemAt(0).text.toString()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun longPressCopiesThatRowWithoutLeavingTheOpenSessionAndTheHeaderCopiesItsOwnId() = runTest {
        val other = "local/row A"
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                    FakeMachine.session(other),
                ),
            )
        openList(fake)
        tap("session-s1")
        loaded("message")
        tag("message").performTextReplacement("Keep writing")
        more(other)
        tag("menu-restart-agent").assertDoesNotExist()
        tag("move-folder").assertDoesNotExist()
        tag("menu-your-messages").assertDoesNotExist()
        tag("menu-copy-session-id").performScrollTo().assertHeightIsAtLeast(48.dp).performClick()
        flush()
        assertEquals(other, clipboardText())
        text("Session ID copied.").assertExists()
        tag("menu-copy-session-id").assertDoesNotExist()
        tag("message").assertTextContains("Keep writing")
        assertFalse(fake.timelineCalls().contains("timeline.subscribe $other"))
        compose.mainClock.advanceTimeBy(9000)
        flush()
        text("Session ID copied.").assertDoesNotExist()
        fake.drop()
        flush()
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        tag("menu-copy-session-id").performScrollTo().assertIsEnabled().performClick()
        flush()
        assertEquals("s1", clipboardText())
        text("Session ID copied.").assertExists()
    }

    @Test
    @Config(shadows = [FullClipboard::class])
    fun aRefusedClipboardWriteClosesTheMenuAndExplainsTheFailure() = runTest {
        openList()
        more("s1")
        tag("menu-copy-session-id").performScrollTo().performClick()
        flush()
        tag("menu-copy-session-id").assertDoesNotExist()
        text("Could not copy the session ID. Try again.").assertExists()
        text("Session ID copied.").assertDoesNotExist()
        tag("conversation").assertDoesNotExist()
    }

    @Test
    fun aRowInTheArchiveStillOffersItsId() = runTest {
        openList()
        more("s1")
        choose("Archive")
        tap("side-sheet-open")
        tap("manage-archives")
        flush()
        more("s1")
        tag("menu-copy-session-id").performScrollTo().assertIsEnabled().performClick()
        flush()
        assertEquals("s1", clipboardText())
        text("Session ID copied.").assertExists()
        tag("session-s1").assertExists()
    }

    @Test
    fun restartUsesOnlyTheOpenComputerAndSessionAndWaitsForAcceptance() = runTest {
        fun rows(title: String) =
            listOf(
                FakeMachine.project(),
                FakeMachine.session("same").sessionData { put("title", title) },
            )
        val machines =
            computers("home" to rows("Plants"), "desk" to rows("Birds")) {
                features += RESTART_AGENT
                features += "start-anew"
            }
        val desk = machines.getValue("desk")
        compose
            .onNode(hasTestTag("session-same") and hasContentDescription("Birds", substring = true))
            .performClick()
        loaded("message")
        tag("message").performTextReplacement("Keep this draft")
        val method = "sessions.restartAgent"
        val held = desk.hold(method)
        desk.failNext(method, "session_busy", "A turn just started.")
        fun restart() {
            compose.onNodeWithContentDescription("Menu").performClick()
            tag("menu-anew").assertExists()
            tag("menu-restart-agent").performScrollTo().assertIsEnabled().performClick()
        }
        restart()
        settle()
        val success = "Your next message will restart the agent and continue the same conversation."
        text(success).assertDoesNotExist()
        tag("give-summary").assertDoesNotExist()
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-restart-agent").assertIsNotEnabled().assertTextContains("Waiting for the server…")
        dismissSheet()
        held.complete(Unit)
        settle()
        text("A turn just started.").assertExists()
        text(success).assertDoesNotExist()
        val reason = "This agent cannot resume the conversation after a restart. It is still open."
        desk.failNext(method, "unsupported", reason)
        restart()
        settle()
        text(reason).assertExists()
        text(success).assertDoesNotExist()
        restart()
        settle()
        text(success).assertExists()
        tag("message").assertTextContains("Keep this draft")
        val expected = buildJsonObject { put("session", "same") }
        assertEquals(List(3) { expected }, desk.params(method))
        assertTrue(machines.getValue("home").params(method).isEmpty())
        assertTrue(desk.params("sessions.switchAgent").isEmpty())
        assertTrue(desk.params("sessions.send").isEmpty())
    }

    @Test
    fun restartIsHiddenOnOldServersAndExplainsWorkAndDisconnection() = runTest {
        val fake = openList()
        tap("session-s1")
        loaded("message")
        fun menu() = compose.onNodeWithContentDescription("Menu").performClick()
        menu()
        tag("menu-restart-agent").assertDoesNotExist()
        tag("menu-your-messages").assertIsEnabled()
        tag("menu-copy-session-id").assertIsEnabled()
        dismissSheet()
        fake.drop()
        settle()
        fake.features += RESTART_AGENT
        fake.connect()
        settle()
        menu()
        tag("menu-restart-agent").assertIsEnabled()
        tag("menu-anew").assertDoesNotExist()
        val child = FakeMachine.session("s2").sessionData { put("parent", "s1") }
        fake.change(child.sessionData { put("hasRunningSubagents", true) })
        settle()
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Wait for subagents to finish.")
        fake.change(child)
        settle()
        tag("menu-restart-agent").assertIsEnabled()
        fake.change(FakeMachine.session("s1").sessionData { put("unconfirmedCommands", true) })
        settle()
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Wait for background work to finish.")
        fake.change(
            FakeMachine.session("s1").sessionData {
                putJsonArray("background") {
                    addJsonObject {
                        put("id", "watch")
                        put("kind", "command")
                        put("text", "Watching")
                        put("since", 1)
                        put("canStop", true)
                    }
                }
            }
        )
        settle()
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Wait for background work to finish.")
        fake.play("s1", Turn.QUESTION)
        settle()
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Answer the open request first.")
        fake.drop()
        settle()
        tag("menu-restart-agent")
            .assertIsNotEnabled()
            .assertTextContains("Reconnect to restart the agent.")
        tag("menu-copy-session-id").assertIsEnabled()
        assertTrue(fake.params("sessions.restartAgent").isEmpty())
    }

    @Test
    fun subagentsStayOpenAcrossTheSplitLayout() = runTest {
        val fake = openList()
        fake.change(FakeMachine.session("s2").sessionData { put("parent", "s1") })
        flush()
        tap("session-s1")
        loaded("message")
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-subagents").performScrollTo().performClick()
        tag("subagent-s2").assertExists()
        RuntimeEnvironment.setQualifiers("w800dp-h400dp")
        compose.activityRule.scenario.recreate()
        awaitTag("message")
        tag("session-list-grip").assertExists()
        tag("subagent-s2").assertExists()
    }

    @Test
    @Config(qualifiers = "w400dp-h800dp")
    fun addStaysOpenAcrossTheSplitLayout() = runTest {
        openList()
        tap("session-s1")
        loaded("message")
        tap("attach")
        tag("add-prompt").assertExists()
        RuntimeEnvironment.setQualifiers("w800dp-h400dp")
        compose.activityRule.scenario.recreate()
        awaitTag("message")
        tag("session-list-grip").assertExists()
        tag("add-prompt").assertExists()
        RuntimeEnvironment.setQualifiers("w400dp-h800dp")
        compose.activityRule.scenario.recreate()
        awaitTag("message")
        tag("session-list-grip").assertDoesNotExist()
        tag("add-prompt").assertExists()
        tap("close-sheet")
        tag("add-prompt").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun moveAnotherRowThenTheOpenConversationWithoutLosingTheDraft() = runTest {
        val method = "sessions.moveToFolder"
        val other =
            FakeMachine.session("s2").sessionData {
                putJsonObject("worktree") {
                    put("branch", "topic")
                    put("state", "ready")
                }
            }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.project("other", "Second", "/work/second"),
                    FakeMachine.project("old", archived = true),
                    FakeMachine.session("s1"),
                    other,
                ),
            )
        fake.features = listOf(SESSION_FOLDER_MOVE)
        fake.answers(method) { buildJsonObject { put("project", "fresh") } }
        openList(fake)
        tap("session-s1")
        loaded("message")
        tag("message").performTextReplacement("Keep writing")
        more("s2")
        tag("move-folder").performScrollTo().assertHeightIsAtLeast(48.dp).performClick()
        tag("move-folder-p").assertIsNotEnabled().assertTextContains("Current")
        tag("move-folder-old").assertDoesNotExist()
        compose.onNodeWithText("uncommitted changes", substring = true).assertExists()
        dialogBack()
        flush()
        assertTrue(fake.params(method).isEmpty())
        tag("move-folder").performScrollTo().performClick()
        tag("move-folder-search").performTextReplacement("/work/second")
        tag("move-folder-no-folder").assertDoesNotExist()
        val held = fake.hold(method)
        fake.failNext(method, "session_busy", "A turn just started.")
        tag("move-folder-other").assertHeightIsAtLeast(48.dp).performClick()
        flush()
        tag("move-folder-other").assertIsNotEnabled()
        text("Moved to Second.").assertDoesNotExist()
        held.complete(Unit)
        flush()
        text("A turn just started.").assertExists()
        tag("move-folder-search").performTextReplacement("")
        tap("move-folder-no-folder")
        flush()
        tag("move-folder-search").assertDoesNotExist()
        val requests = fake.params(method)
        assertEquals(2, requests.size)
        assertEquals(JsonPrimitive("other"), requests.first()["destination"])
        assertEquals(JsonPrimitive(NO_FOLDER), requests.last()["destination"])
        assertEquals(JsonPrimitive("s2"), requests.last()["session"])
        assertEquals(JsonPrimitive("p"), requests.last()["project"])
        assertFalse(fake.timelineCalls().contains("timeline.subscribe s2"))
        tag("message").assertTextContains("Keep writing")
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        tag("move-folder").performScrollTo().performClick()
        tap("move-folder-other")
        flush()
        assertEquals(JsonPrimitive("s1"), fake.params(method).last()["session"])
        tag("message").assertTextContains("Keep writing")
    }

    @Test
    fun movingWaitsForWorkAndLeavesMakeFolderSeparate() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(withoutFolder = true),
                    FakeMachine.session("s1").sessionData { put("state", "working") },
                    FakeMachine.session("s2"),
                ),
            )
        fake.features = listOf(NO_FOLDER, SESSION_FOLDER_MOVE)
        openList(fake)
        more("s1")
        tag("move-folder")
            .assertIsNotEnabled()
            .assertTextContains("Wait for the agent to finish or stop it first.")
        dismissSheet()
        flush()
        tap("earlier")
        more("s2")
        tag("make-folder").assertExists()
        tap("move-folder")
        tag("move-folder-no-folder").assertIsNotEnabled().assertTextContains("Current")
        dismissSheet()
        assertTrue(fake.params("sessions.moveToFolder").isEmpty())
    }

    @Test
    fun makeFolderMovesTheSessionOnItsComputer() = runTest {
        val folder = FakeMachine.project().sessionData { put("withoutFolder", true) }
        val row = FakeMachine.session("s1").sessionData { put("pinnedAt", 1) }
        val other = FakeMachine.session("s2", "other").sessionData { put("pinnedAt", 2) }
        val fake =
            FakeMachine(backgroundScope, listOf(folder, row, FakeMachine.project("other"), other))
        fake.features = listOf(NO_FOLDER, SESSION_LINKS)
        openList(fake)
        testScheduler.runCurrent()
        text("Without a folder").assertExists()
        more("s2")
        tag("menu-links").assertExists()
        tag("make-folder").assertDoesNotExist()
        dismissSheet()
        more("s1")
        tag("session-changes").assertDoesNotExist()
        tag("menu-links").assertDoesNotExist()
        tap("make-folder")
        tag("folder-name").performTextInput("Notes")
        tag("folder-parent").performTextInput("/work")
        compose.activityRule.scenario.recreate()
        awaitTag("folder-name")
        tag("folder-name").assertTextContains("Notes")
        tag("folder-parent").assertTextContains("/work")
        tap("save-folder")
        testScheduler.runCurrent()
        val params = fake.params("projects.create").single()
        assertEquals(JsonPrimitive("Notes"), params["name"])
        assertEquals(JsonPrimitive("/work"), params["parent"])
        assertEquals(JsonPrimitive("s1"), params["session"])
        compose.waitForIdle()
        text("Without a folder").assertDoesNotExist()
        tap("search")
        tag("project-p").assertTextEquals("Notes").performClick()
        tap("session-search-close")
        tag("session-s1").assertExists()
    }

    private fun text(value: String) = compose.onNodeWithText(value)

    private fun TestScope.choose(value: String) {
        text(value).performClick()
        testScheduler.runCurrent()
        compose.waitForIdle()
    }

    @Test
    fun startsAnewOnlyWhenOfferedAndResting() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features += "start-anew"
        openList(fake)
        tap("session-s1")
        loaded("message")
        for (summary in listOf(false, true)) {
            compose.onNodeWithContentDescription("Menu").performClick()
            tag("menu-anew").performScrollTo().performClick()
            tag("give-summary").assertIsOff()
            if (summary) choose("Give it a summary")
            tap("confirm-anew")
            flush()
            val params = fake.params("sessions.switchAgent").last()
            assertEquals(JsonPrimitive(summary), params["giveSummary"])
            assertEquals(JsonPrimitive("fake"), params["agent"])
        }
        fake.play("s1", Turn.QUESTION)
        flush()
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-anew").assertDoesNotExist()
    }

    @Test
    fun snoozeUntilWoken() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
                .apply { features = features + MANUAL_WAKE }
        openList(fake)
        more("s1")
        choose("Snooze")
        choose("Until I wake it")
        assertEquals(
            JsonPrimitive(8_640_000_000_000_000L),
            fake.params("sessions.snooze").single()["until"],
        )
        tap("snoozed")
        tag("session-s1").assert(hasContentDescription("Until you wake it", substring = true))
        compose.onNodeWithText("Until you wake it", useUnmergedTree = true).assertIsDisplayed()
        more("s1")
        choose("Wake now")
        assertEquals(JsonNull, fake.params("sessions.snooze").last()["until"])
    }

    private val inThreeDays = LocalDate.now().plusDays(3)

    @Test
    fun snoozeForALengthOfOnesOwn() = runTest {
        val fake = openList()
        more("s1")
        choose("Snooze")
        choose("Choose a time…")
        tap("snooze-while")
        tag("snooze-count").assertTextContains("2")
        tag("snooze-HOURS").assertIsSelected()
        tag("snooze-count").performTextReplacement("0")
        tag("snooze-line").assertTextEquals("Enter a whole number from 1.")
        tag("snooze-submit").assertIsNotEnabled()
        tag("snooze-count").performTextReplacement("40")
        tap("snooze-MINUTES")
        compose.activityRule.scenario.recreate()
        awaitTag("snooze-count")
        tag("snooze-count").assertTextContains("40")
        tag("snooze-MINUTES").assertIsSelected()
        tag("snooze-line").assertTextContains("Comes back ", substring = true)
        val before = System.currentTimeMillis()
        tap("snooze-submit")
        flush()
        val until = fake.params("sessions.snooze").single()["until"]!!.jsonPrimitive.long
        assertTrue(until - before in 40 * 60_000L..41 * 60_000L)
        compose.onNodeWithText("Session snoozed").assertExists()
        tap("undo")
        flush()
        assertEquals(JsonNull, fake.params("sessions.snooze").last()["until"])
    }

    @Test
    fun snoozeUntilADateAndTimeOfOnesOwn() = runTest {
        val fake = openList()
        more("s1")
        choose("Snooze")
        choose("Choose a time…")
        tap("menu-back")
        choose("Choose a time…")
        tap("snooze-date")
        tap("date-$inThreeDays")
        tap("snooze-time")
        tag("hours").performScrollToNode(hasTestTag("hour-14"))
        tap("hour-14")
        tag("minutes").performScrollToNode(hasTestTag("minute-5"))
        tap("minute-5")
        tap("confirm")
        val words = TimeWords(ZoneId.systemDefault(), hours24 = false)
        val until = inThreeDays.atTime(14, 5).atZone(words.zone).toInstant().toEpochMilli()
        tag("snooze-line")
            .assertTextEquals("Comes back ${words.coming(until, System.currentTimeMillis())}")
        tap("snooze-submit")
        flush()
        assertEquals(JsonPrimitive(until), fake.params("sessions.snooze").single()["until"])
    }

    @Test
    fun theSnoozeMenuFollowsTheSharedSetting() = runTest {
        openList()
        compose.runOnIdle {
            app.shared[Settings.snoozeTimes] =
                listOf(SnoozeTime.At(SnoozeDay.TOMORROW, LocalTime.of(7, 30)))
        }
        more("s1")
        choose("Snooze")
        tag("snooze-tomorrow-07:30").assertExists()
        text("For 1 hour").assertDoesNotExist()
        text("Choose a time…").assertExists()
    }

    @Test fun keepPrivateFiles() = deletePrivateFiles(false)

    @Test fun removePrivateFiles() = deletePrivateFiles(true)

    @Test fun partialFileDeletion() = deletePrivateFiles(true, partial = true)

    private fun deletePrivateFiles(remove: Boolean, partial: Boolean = false) = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project().sessionData { put("withoutFolder", true) },
                    FakeMachine.session("s1"),
                ),
            )
        fake.features = listOf("delete-session", "delete-session-files")
        if (partial)
            fake.answers("sessions.delete") { buildJsonObject { put("keptPath", "/private/work") } }
        openList(fake)
        more("s1")
        choose("Archive")
        tap("side-sheet-open")
        tap("manage-archives")
        flush()
        more("s1")
        choose("Delete")
        flush()
        text("Private folder (123 B)\n/private/work").assertExists()
        tag("delete-files").assertIsOff()
        if (remove) tap("delete-files")
        tap("confirm-delete")
        flush()
        assertEquals(
            if (remove) JsonPrimitive(true) else null,
            fake.params("sessions.delete").single()["deleteFiles"],
        )
        if (partial)
            text("Could not delete all files. Some may already be gone. Check /private/work")
                .assertExists()
        if (remove) text("Files kept at /private/work").assertDoesNotExist()
        else text("Files kept at /private/work").assertExists()
    }

    @Test
    fun deleteOnlyFromArchiveAfterConfirmation() = runTest {
        val fake =
            FakeMachine(
                    backgroundScope,
                    listOf(
                        FakeMachine.project(),
                        FakeMachine.session("s1").sessionData { put("title", "First draft") },
                    ),
                )
                .apply { features = features + "delete-session" }
        openList(fake)
        more("s1")
        text("Delete").assertDoesNotExist()
        choose("Archive")
        tap("side-sheet-open")
        tap("manage-archives")
        flush()
        more("s1")
        choose("Delete")
        text("Delete “\u2068First draft\u2069”? This cannot be undone. Files in the folder stay.")
            .assertExists()
        tap("cancel-delete")
        assertTrue(fake.params("sessions.privateFiles").isEmpty())
        assertTrue(fake.params("sessions.delete").isEmpty())
        choose("Delete")
        tap("confirm-delete")
        flush()
        assertEquals(
            listOf(buildJsonObject { put("session", "s1") }),
            fake.params("sessions.delete"),
        )
        text("No archived sessions.").assertExists()
    }

    private val tree = "/work/worktrees/api/fix-login"
    private val print = "a".repeat(64)

    private fun worktree(state: String, more: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
        put("folder", tree)
        put("branch", "ws/fix-login")
        put("state", state)
        more()
    }

    private fun removable(commits: Int = 0) =
        worktree("removable") {
            put("commits", commits)
            put("fingerprint", print)
        }

    private suspend fun TestScope.askToDelete(
        worktree: JsonObject?,
        features: List<String> =
            listOf("delete-session", "delete-session-files", "delete-session-worktree"),
    ): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = features
        fake.deletedWorktree = worktree
        if (worktree == null) fake.answers("sessions.privateFiles") { JsonObject(emptyMap()) }
        openList(fake)
        more("s1")
        text("Archive").performScrollTo().assertIsDisplayed().performClick()
        flush()
        assertEquals(listOf(archiveSession("s1", true).params), fake.params("sessions.archive"))
        tap("side-sheet-open")
        tag("manage-archives").performScrollTo().performClick()
        flush()
        more("s1")
        text("Delete").performScrollTo().assertIsDisplayed().performClick()
        flush()
        return fake
    }

    private fun saysWhatBecomesOf(worktree: JsonObject, words: String) = runTest {
        val fake = askToDelete(worktree)
        text("Worktree on the branch ws/fix-login").assertExists()
        text(tree).assertExists()
        text(words).assertExists()
        compose.onNodeWithText("Files in the folder stay", substring = true).assertDoesNotExist()
        if (worktree["fingerprint"] == null) tag("remove-worktree").assertDoesNotExist()
        else tag("remove-worktree").assertIsOff()
        tag("confirm-delete").performScrollTo().performClick()
        flush()
        assertEquals(
            listOf(buildJsonObject { put("session", "s1") }),
            fake.params("sessions.delete"),
        )
        text("No archived sessions.").assertExists()
        tag("dismiss-kept").assertDoesNotExist()
    }

    @Test
    fun untouchedWorktree() =
        saysWhatBecomesOf(
            removable(),
            "The worktree stays unless you remove it too. Nothing in it is changed, and its commits are also elsewhere.",
        )

    @Test
    fun worktreeWithACommit() =
        saysWhatBecomesOf(
            removable(1),
            "The worktree stays unless you remove it too. Nothing in it is changed. 1 commit is only on this branch, so the branch stays.",
        )

    @Test
    fun worktreeWithTheMostCommits() =
        saysWhatBecomesOf(
            removable(1000),
            "The worktree stays unless you remove it too. Nothing in it is changed. 1,000 or more commits are only on this branch, so the branch stays.",
        )

    @Test
    fun worktreeWithAChange() =
        saysWhatBecomesOf(
            worktree("changes") {
                put("files", 1)
                put("commits", 0)
            },
            "1 file in the worktree has changes that are nowhere else, so the worktree stays.",
        )

    @Test
    fun worktreeWithChangesAndCommits() =
        saysWhatBecomesOf(
            worktree("changes") {
                put("files", 1200)
                put("commits", 2)
            },
            "1,200 files in the worktree have changes that are nowhere else, so the worktree stays. 2 commits are also only there.",
        )

    @Test
    fun sharedWorktree() =
        saysWhatBecomesOf(
            worktree("shared"),
            "Another session uses this worktree, so it stays.",
        )

    @Test
    fun missingWorktree() =
        saysWhatBecomesOf(
            worktree("missing"),
            "The worktree’s folder is already gone. Nothing is removed from the disk.",
        )

    @Test
    fun keptWorktree() =
        saysWhatBecomesOf(
            worktree("kept") { put("message", "Git has the worktree locked.") },
            "The worktree stays. Git has the worktree locked.",
        )

    @Test
    fun worktreeInAnUnknownState() =
        saysWhatBecomesOf(
            worktree("asleep") { put("message", "Something new.") },
            "The worktree stays.",
        )

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun removesTheWorktreeOnlyWhenTicked() = runTest {
        val fake = askToDelete(removable())
        fake.keptWorktree = buildJsonObject {
            put("folder", tree)
            put("message", "The worktree has uncommitted changes.")
        }
        val row = tag("remove-worktree").performScrollTo()
        row.assertIsOff()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Checkbox))
            .assertHeightIsAtLeast(48.dp)
            .assertTextContains("such as installed packages", substring = true)
            .performClick()
            .assertIsOn()
        tag("cancel-delete").performScrollTo().performClick()
        text("Delete").performScrollTo().assertIsDisplayed().performClick()
        flush()
        tag("remove-worktree").performScrollTo().assertIsOff().performClick()
        val held = fake.hold("sessions.delete")
        tag("confirm-delete").performScrollTo().assertIsDisplayed().performClick()
        flush()
        text("No archived sessions.").assertExists()
        tag("dismiss-kept").assertDoesNotExist()
        held.complete(Unit)
        flush()
        assertEquals(
            listOf(
                buildJsonObject {
                    put("session", "s1")
                    put("removeWorktree", print)
                }
            ),
            fake.params("sessions.delete"),
        )
        text(
                "The session was deleted, but its worktree is still at $tree. The worktree has uncommitted changes."
            )
            .assertExists()
    }

    @Test
    fun anOldCheckOfTheWorktreeIsMadeAgain() = runTest {
        val fake = askToDelete(removable())
        tap("remove-worktree")
        fake.failNext(
            "sessions.delete",
            "invalid_params",
            "Check the worktree again before removing it",
        )
        tap("confirm-delete")
        flush()
        compose
            .onNodeWithText("Check the worktree again before removing it", substring = true)
            .assertExists()
        assertEquals(1, fake.params("sessions.delete").size)
        more("s1")
        choose("Delete")
        flush()
        tag("remove-worktree").assertIsOff()
        assertEquals(2, fake.params("sessions.privateFiles").size)
    }

    @Test fun withoutAWorktree() = asksAsBefore(listOf("delete-session-worktree"))

    @Test fun onAnOlderServer() = asksAsBefore(emptyList())

    private fun asksAsBefore(newer: List<String>) = runTest {
        askToDelete(null, listOf("delete-session", "delete-session-files") + newer)
        compose
            .onNodeWithText("This cannot be undone. Files in the folder stay.", substring = true)
            .assertExists()
        tag("remove-worktree").assertDoesNotExist()
    }

    @Test
    fun bothEntrancesPinReadSnoozeWakeAndNeedsYou() = runTest {
        val fake = openList()
        tag("session-s1").performTouchInput { longClick() }
        choose("Pin")
        compose.runOnUiThread {
            tag("session-s1")
                .fetchSemanticsNode()
                .config[SemanticsActions.CustomActions]
                .single { it.label == "More actions" }
                .action()
        }
        choose("Mark as unread")
        tag("session-s1").assert(hasContentDescription("unread, pinned", substring = true))
        more("s1")
        choose("Mark as read")
        more("s1")
        choose("Snooze")
        for (option in listOf("For 1 hour", "For 3 hours", "Tomorrow", "Choose a time…")) text(
                option
            )
            .assertExists()
        text("Until I wake it").assertDoesNotExist()
        choose("For 3 hours")
        tap("snoozed")
        val until = fake.params("sessions.snooze").single()["until"]!!.jsonPrimitive.long
        val clock = TimeWords(java.time.ZoneId.systemDefault(), hours24 = false).clock(until)
        tag("session-s1").assert(hasContentDescription(clock, substring = true))
        more("s1")
        text("Unpin").assertDoesNotExist()
        choose("Wake now")
        assertEquals(JsonNull, fake.params("sessions.snooze").last()["until"])
        more("s1")
        choose("Unpin")
        fake.play("s1", Turn.QUESTION)
        testScheduler.runCurrent()
        more("s1")
        text("Snooze").assertDoesNotExist()
        text("Archive").assertDoesNotExist()
        text("Pin").assertIsEnabled()
        text("Mark as read").assertIsEnabled()
    }

    @Test
    @Config(qualifiers = "w400dp-h1000dp")
    fun renameOutlivesTheVisibleRow() = runTest {
        val fake = openList(50)
        val id = "s16"
        more(id)
        choose("Rename")
        tag("session-title").performTextReplacement("New name")
        RuntimeEnvironment.setQualifiers("w800dp-h400dp")
        compose.activityRule.scenario.recreate()
        awaitTag("sessions")
        tag("session-$id").assertDoesNotExist()
        tag("session-title").assertTextContains("New name")
        choose("Save")
        assertEquals(JsonPrimitive(id), fake.params("sessions.rename").single()["session"])
    }

    @Test
    fun renameKeepsTheDraftWhenTheTitleChangesElsewhere() = runTest {
        val fake = openList()
        more("s1")
        choose("Rename")
        tag("session-title").performTextReplacement("Mine")
        fake.change(FakeMachine.session("s1").sessionData { put("title", "Theirs") })
        flush()
        tag("session-title").assertTextContains("Mine")
        text("Save").assertIsNotEnabled()
    }

    @Test
    fun renameKeepsTheDraftWhenTheServerRejectsTheOldTitle() = runTest {
        val fake = openList()
        more("s1")
        choose("Rename")
        tag("session-title").performTextReplacement("Mine")
        fake.failNext("sessions.rename", "session_busy", "The session name has changed.")
        choose("Save")
        tag("session-title").assertTextContains("Mine")
        text("Save").assertIsNotEnabled()
    }

    @Test
    fun renameFollowsASessionThatNeedsApproval() = runTest {
        val fake = openList()
        fake.change(FakeMachine.session("s1").sessionData { put("state", "working") })
        flush()
        more("s1")
        choose("Rename")
        tag("session-title").performTextReplacement("New name")
        fake.play("s1", Turn.APPROVAL)
        flush()
        tag("session-title").assertTextContains("New name")
        choose("Save")
        assertEquals(JsonPrimitive("New name"), fake.params("sessions.rename").single()["title"])
    }

    @Test
    fun editActualTitleRefuseOversizeAndCloseOnFailure() = runTest {
        val fake = openList()
        val field = tag("session-title")
        fun rename() {
            more("s1")
            text("Rename").performClick()
        }
        rename()
        field.assertTextEquals("Title", "")
        text("Save").assertIsNotEnabled()
        tap("menu-back")
        compose.dismissSheet()
        val full = "🐋".repeat(201)
        fake.change(FakeMachine.session("s1").sessionData { put("title", full) })
        testScheduler.runCurrent()
        rename()
        field.assertTextContains(full)
        field.performTextReplacement("valid")
        field.performTextReplacement("x".repeat(1001))
        field.assertTextContains("valid")
        text("Save").assertIsNotEnabled()
        field.performTextReplacement("   ")
        text("Save").assertIsNotEnabled()
        field.performTextReplacement(" ok ")
        field.assertTextContains(" ok ")
        compose.activityRule.scenario.recreate()
        awaitTag("session-s1")
        field.assertTextContains(" ok ")
        fake.failNext("sessions.rename", "invalid_params", "Refused")
        choose("Save")
        field.assertDoesNotExist()
        val polite =
            SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
        compose
            .onNode(hasText("Could not rename", substring = true) and polite)
            .assertTextContains("Refused", substring = true)
        assertEquals(JsonPrimitive("ok"), fake.params("sessions.rename").single()["title"])
        rename()
        field.assertTextContains(full)
        tap("menu-back")
        compose.dismissSheet()
        fake.change(FakeMachine.session("s1").sessionData { put("title", "x".repeat(1001)) })
        testScheduler.runCurrent()
        rename()
        field.assertTextEquals("Title", "")
        compose.onNodeWithText("1,000", substring = true).assertExists()
    }

    @Test
    fun busySurvivesRotationAndOfflineActionsExplainWhy() = runTest {
        val fake = openList()
        val held = fake.hold("sessions.pin")
        more("s1")
        choose("Pin")
        compose.activityRule.scenario.recreate()
        awaitTag("session-s1")
        tag("session-s1").assert(hasMore.not())
        tag("session-s2").assert(hasMore)
        held.complete(Unit)
        testScheduler.runCurrent()
        tag("session-s1").assert(hasMore)
        assertEquals(1, fake.params("sessions.pin").size)
        fake.drop()
        testScheduler.runCurrent()
        more("s1")
        text("Not connected to office.").assertExists()
        for (label in listOf("Unpin", "Rename", "Mark as unread", "Snooze", "Archive")) text(label)
            .assertIsNotEnabled()
    }

    @Test
    @Config(qualifiers = "w400dp-h400dp")
    fun longFailureLeavesTheSearchAndListReachableAndCanBeDismissed() = runTest {
        val fake = openList()
        fake.change(FakeMachine.session("s1").sessionData { put("title", "t".repeat(100)) })
        testScheduler.runCurrent()
        fake.failNext("sessions.pin", "not_found", "x".repeat(300))
        more("s1")
        choose("Pin")
        tag("search").assertHeightIsAtLeast(48.dp).assertIsDisplayed()
        tag("sessions").assertHeightIsAtLeast(48.dp).assertIsDisplayed().performScrollToKey("m/s1")
        tag("session-s1").assertIsDisplayed()
        tag("dismiss-row-failure").performClick()
        compose.onNodeWithText("Could not pin", substring = true).assertDoesNotExist()
    }

    @Test
    fun workingHoldDisablesArchiveAndRotationKeepsUnarchiveBusy() = runTest {
        val fake = openList()
        fake.change(
            FakeMachine.session("s1").sessionData {
                put("state", "working")
                putJsonObject("hold") {
                    put("until", 99)
                    put("reason", "busy")
                }
            }
        )
        testScheduler.runCurrent()
        more("s1")
        text("Archive").assertDoesNotExist()
        compose.dismissSheet()
        more("s2")
        choose("Archive")
        tap("side-sheet-open")
        tag("manage-archives").assertTextEquals("Archived sessions").performClick()
        testScheduler.runCurrent()
        tag("session-s2").performTouchInput { longClick() }
        text("Pin").assertDoesNotExist()
        text("Snooze").assertDoesNotExist()
        text("Rename").assertIsEnabled()
        text("Delete").assertDoesNotExist()
        fake.holdDirectory = true
        val reply = fake.hold("sessions.archive")
        choose("Unarchive")
        compose.activityRule.scenario.recreate()
        awaitTag("session-s2")
        tag("session-s2").assert(hasMore.not())
        reply.complete(Unit)
        testScheduler.runCurrent()
        tag("session-s2").assert(hasMore)
        fake.flushDirectory()
        testScheduler.runCurrent()
        text("No archived sessions.").assertExists()
        tap("back")
        tap("side-sheet-open")
        tag("manage-archives").assertTextEquals("Archived sessions")
    }

    @Test
    fun archiveWaitsForConfirmationBeforeIncludingSubagents() = runTest {
        val fake = openList()
        fake.change(FakeMachine.session("s2").sessionData { put("parent", "s1") })
        testScheduler.runCurrent()
        more("s1")
        choose("Archive")
        assertEquals(0, fake.params("sessions.archive").size)
        compose.onNodeWithText("1 subagent", substring = true).assertExists()
        compose.onNodeWithText("watches", substring = true).assertExists()
        choose("Archive")
        assertEquals(1, fake.params("sessions.archive").size)
    }

    @Test
    fun archiveSkipsConfirmationWhenTurnedOff() = runTest {
        val fake = openList()
        fake.change(FakeMachine.session("s2").sessionData { put("parent", "s1") })
        flush()
        compose.runOnIdle { app.shared[Settings.askArchive] = false }
        more("s1")
        choose("Archive")
        assertEquals(listOf(archiveSession("s1", true).params), fake.params("sessions.archive"))
    }

    @Test
    fun archivingFromTheListOffersAnUndoThatBringsThePinBack() = runTest {
        val fake = openList()
        more("s1")
        choose("Pin")
        more("s1")
        choose("Archive")
        tag("session-s1").assertDoesNotExist()
        text("Session archived").assertExists()
        tap("undo")
        testScheduler.runCurrent()
        compose.waitForIdle()
        text("Session archived").assertDoesNotExist()
        tag("session-s1").assert(hasContentDescription("pinned", substring = true))
        assertEquals(
            listOf(archiveSession("s1", true).params, archiveSession("s1", false).params),
            fake.params("sessions.archive"),
        )
    }

    @Test
    fun theArchiveNoticeGoesByItselfAndCanBeClosed() = runTest {
        openList()
        more("s1")
        choose("Archive")
        compose.mainClock.advanceTimeBy(9000)
        text("Session archived").assertDoesNotExist()
        more("s2")
        choose("Archive")
        tap("dismiss-undo")
        text("Session archived").assertDoesNotExist()
    }

    @Test
    fun archivingTheOpenSessionLeavesItAndUndoKeepsTheList() = runTest {
        openList()
        tap("session-s1")
        loaded("message")
        compose.onNodeWithContentDescription("Menu").performClick()
        tag("menu-anew").assertDoesNotExist()
        tap("menu-Archive")
        flush()
        tag("conversation").assertDoesNotExist()
        tag("sessions").assertIsDisplayed()
        tap("undo")
        flush()
        tag("session-s1").assertIsDisplayed()
        tag("conversation").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun archivingAnotherSessionFromTheListKeepsTheOpenOne() = runTest {
        openList()
        tap("session-s1")
        awaitTag("conversation")
        more("s2")
        choose("Archive")
        text("Session archived").assertExists()
        tag("conversation").assertIsDisplayed()
    }

    @Test
    fun onlyTheListOffersSelectAndTheOpenMenuAddsYourMessages() = runTest {
        openList()
        fun rows() =
            compose
                .onAllNodes(hasAnyAncestor(isDialog()) and hasClickAction())
                .fetchSemanticsNodes()
                .sortedWith(compareBy({ it.positionInRoot.y }, { it.positionInRoot.x }))
                .map { it.config[SemanticsProperties.Text].first().text }
        more("s1")
        val inTheList = rows()
        assertEquals(
            listOf(
                "Changes",
                "Files",
                "Terminal",
                "Browser",
                "Select",
                "Pin",
                "Rename",
                "Mark as unread",
            ) + listOf("Snooze", "Archive", "Copy session ID", "Details"),
            inTheList,
        )
        dismissSheet()
        tap("session-s1")
        awaitTag("conversation")
        compose.onNodeWithContentDescription("Menu").performClick()
        assertEquals(
            (inTheList - "Select").dropLast(1) + listOf("Your messages", "Details"),
            rows(),
        )
    }

    @Test
    fun aLargeButtonInTheListOpensThatPageOfTheSession() = runTest {
        openList()
        more("s1")
        tap("session-files")
        flush()
        tag("files").assertIsDisplayed()
        tap("back")
        tag("conversation").assertIsDisplayed()
    }

    @Test
    fun largeTextPutsTheLargeButtonsInTwoLines() = runTest {
        RuntimeEnvironment.setFontScale(1.5f)
        openList()
        more("s1")
        val top = { it: String -> tag(it).getUnclippedBoundsInRoot().top }
        assertEquals(top("session-changes"), top("session-files"))
        assertTrue(top("session-terminal") > top("session-files"))
        assertEquals(top("session-terminal"), top("session-browser"))
    }

    @Test
    fun backLeadsFromAStepToTheMenuAndThenOut() = runTest {
        openList()
        more("s1")
        choose("Snooze")
        tap("menu-back")
        choose("Details")
        tag("details").assertExists()
        tap("menu-back")
        tag("menu-Pin").assertExists()
        dismissSheet()
        tag("menu-Pin").assertDoesNotExist()
    }

    @Test
    fun theDetailsSayWhatIsLeftOfTheAgentsLimits() = runTest {
        val fake = openList()
        val now = System.currentTimeMillis()
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits(
                        "fake",
                        "max",
                        fake.usage.window("five", "5h", 18_000_000, 40.0, 7_500_000, from = now),
                        fake.usage.window("week", "Weekly", 604_800_000, 90.5, 10_000, from = now),
                    )
                )
                add(
                    fake.usage.agentLimits(
                        "other",
                        "max",
                        fake.usage.window("day", "Daily", 86_400_000, 1.0, null, from = now),
                    )
                )
            }
        }
        more("s1")
        assertTrue(fake.params("usage.limits").isEmpty())
        choose("Details")
        flush()
        compose.onNodeWithText("60% left", substring = true).assertExists()
        compose.onNodeWithText("Resets in 2h", substring = true).assertExists()
        compose.onNodeWithText("9.5% left", substring = true).assertExists()
        compose.onNodeWithText("99% left", substring = true).assertDoesNotExist()

        val scenario = compose.activityRule.scenario
        scenario.moveToState(Lifecycle.State.STARTED)
        compose.mainClock.advanceTimeBy(12_000)
        flush()
        assertEquals(1, fake.params("usage.limits").size)
        scenario.moveToState(Lifecycle.State.RESUMED)
        val held = fake.hold("usage.limits")
        compose.mainClock.advanceTimeBy(12_000)
        flush()
        assertEquals(2, fake.params("usage.limits").size)
        fake.usage.limits = buildJsonObject {
            putJsonArray("agents") {
                add(
                    fake.usage.agentLimits(
                        "fake",
                        "max",
                        fake.usage.window("five", "5h", 18_000_000, 0.0, null),
                    )
                )
            }
        }
        held.complete(Unit)
        flush()
        compose.mainClock.advanceTimeBy(5000)
        flush()
        assertEquals(3, fake.params("usage.limits").size)
        compose.onNodeWithText("100% left", substring = true).assertExists()
    }

    private fun FakeMachine.unread(choice: String) {
        usage.limits = buildJsonObject {
            putJsonArray("agents") {
                addJsonObject {
                    put("agent", "fake")
                    put("state", "missing")
                    put("limits", JsonNull)
                    put("readAt", JsonNull)
                    put("message", JsonNull)
                    put("spendReset", false)
                    put("choice", choice)
                }
            }
        }
    }

    private fun TestScope.openDetails() {
        more("s1")
        choose("Details")
        flush()
    }

    @Test
    fun unansweredLimitsLeadToUsage() = runTest {
        val fake = openList()
        fake.unread("open")
        openDetails()
        compose.onNodeWithText("Choose whether to read them").performClick()
        flush()
        tag("details").assertDoesNotExist()
        tag("usage-plans").assertExists()
    }

    @Test
    fun unansweredLimitsLeadToTheAgentWhereUsageIsHidden() = runTest {
        val fake = openList()
        fake.unread("open")
        compose.runOnUiThread { app.reading.show(Place.USAGE, false) }
        openDetails()
        compose.onNodeWithText("Choose whether to read them").performClick()
        flush()
        tag("usage-plans").assertDoesNotExist()
        tag("agent-page").assertExists()
    }

    @Test
    fun refusedLimitsAreNotOffered() = runTest {
        val fake = openList()
        fake.unread("no")
        openDetails()
        tag("limits").assertDoesNotExist()
        tag("limits-choice").assertDoesNotExist()
    }

    @Test
    fun withoutLimitsTheDetailsSayNothingOfThem() = runTest {
        val fake = openList()
        fake.failNext("usage.limits", "unknown_method", "Old server.")
        more("s1")
        choose("Details")
        flush()
        tag("details").assertExists()
        tag("limits").assertDoesNotExist()
        compose.onNodeWithText("Old server.", substring = true).assertDoesNotExist()
        tap("menu-back")
        choose("Details")
        flush()
        tag("limits").assertDoesNotExist()
    }
}
