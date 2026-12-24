package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.archiveSession
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class SessionMenuTest : ShellFixture() {
    private fun text(value: String) = compose.onNodeWithText(value)

    private fun TestScope.choose(value: String) {
        text(value).performClick()
        testScheduler.runCurrent()
        compose.waitForIdle()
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
        for (option in
            listOf(
                "For 1 hour",
                "For 3 hours",
                "Until tomorrow at 9:00 AM",
                "Until Monday at 9:00 AM",
            )) text(option).assertExists()
        choose("For 3 hours")
        tap("snoozed")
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
        choose("Cancel")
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
        choose("Cancel")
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
        text("Archive").assertIsNotEnabled()
        choose("Cancel")
        more("s2")
        choose("Archive")
        tap("side-sheet-open")
        tag("manage-archives").assertTextEquals("Archived sessions").performClick()
        testScheduler.runCurrent()
        tag("session-s2").performTouchInput { longClick() }
        text("Pin").assertDoesNotExist()
        text("Snooze").assertDoesNotExist()
        text("Rename").assertIsEnabled()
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
        awaitTag("conversation")
        compose.onNodeWithContentDescription("Menu").performClick()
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
}
