package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.archiveSession
import io.github.wilsonwan.whaleshark.protocol.pinSession
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class SessionSwipeTest : ShellFixture() {
    private fun row(id: String = "s1") = tag("session-$id")

    /** Moves by [share] of the width of the row, slowly enough not to be a fling. */
    private fun TestScope.swipe(share: Float, id: String = "s1") {
        row(id).performTouchInput {
            down(center)
            repeat(20) { moveBy(Offset(width * share / 20, 0f), 32) }
            advanceEventTime(200)
            up()
        }
        flush()
    }

    private fun left(id: String = "s1") = row(id).fetchSemanticsNode().positionInRoot.x

    private fun TestScope.working(fake: FakeMachine, id: String) {
        backgroundScope.launch {
            fake.change(FakeMachine.session(id).sessionData { put("state", "working") })
        }
        flush()
    }

    @Test
    fun toTheRightPinsAndUnpinsWithUndo() = runTest {
        val fake = openList()
        val rest = left()
        swipe(0.5f)
        assertEquals(listOf(pinSession("s1", true).params), fake.params("sessions.pin"))
        compose.onNodeWithText("Session pinned").assertExists()
        assertEquals(rest, left())
        tap("undo")
        flush()
        assertEquals(pinSession("s1", false).params, fake.params("sessions.pin").last())
        tag("undo-line").assertDoesNotExist()
        swipe(0.5f)
        swipe(0.5f)
        assertEquals(pinSession("s1", false).params, fake.params("sessions.pin").last())
        compose.onNodeWithText("Session unpinned").assertExists()
    }

    @Test
    fun swipingAParentWaitsForConfirmationAndCanBeCancelled() = runTest {
        val fake = openList()
        fake.change(FakeMachine.session("s2").sessionData { put("parent", "s1") })
        flush()
        swipe(-0.8f)
        assertTrue(fake.params("sessions.archive").isEmpty())
        tag("confirm-archive").assertExists()
        dismissSheet()
        flush()
        assertTrue(fake.params("sessions.archive").isEmpty())
        row().assertIsDisplayed()
    }

    @Test
    fun aShortSwipeDoesNothing() = runTest {
        val fake = openList()
        val rest = left()
        swipe(0.12f)
        swipe(-0.1f)
        assertEquals(rest, left())
        assertTrue(fake.params("sessions.pin").isEmpty())
        tag("swipe-ARCHIVE").assertDoesNotExist()
        tag("conversation").assertDoesNotExist()
    }

    @Test
    fun aLittleToTheLeftLeavesSnoozeAndArchiveOpen() = runTest {
        val fake = openList()
        val rest = left()
        swipe(-0.35f)
        tag("swipe-SNOOZE").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        tag("swipe-ARCHIVE").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        assertTrue(fake.params("sessions.archive").isEmpty())
        row().performTouchInput { click(Offset(width / 2f, height / 2f)) }
        flush()
        assertEquals(rest, left())
        tag("conversation").assertDoesNotExist()
        swipe(-0.35f)
        swipe(-0.35f, "s2")
        assertEquals(rest, left())
        assertTrue(left("s2") < rest)
        tap("swipe-ARCHIVE")
        flush()
        row("s2").assertDoesNotExist()
        compose.onNodeWithText("Session archived").assertExists()
    }

    @Test
    fun snoozeAsksHowLongAndOffersUndo() = runTest {
        val fake = openList()
        swipe(-0.35f)
        tap("swipe-SNOOZE")
        flush()
        assertTrue(fake.params("sessions.snooze").isEmpty())
        tap("snooze-after-60")
        flush()
        compose.onNodeWithText("Session snoozed").assertExists()
        tap("undo")
        flush()
        assertEquals(JsonNull, fake.params("sessions.snooze").last()["until"])
        row().assertIsDisplayed()
    }

    @Test
    fun allTheWayToTheLeftArchives() = runTest {
        val fake = openList()
        swipe(-0.8f)
        assertEquals(listOf(archiveSession("s1", true).params), fake.params("sessions.archive"))
        row().assertDoesNotExist()
        tap("undo")
        flush()
        row().assertIsDisplayed()
    }

    @Test
    fun aRefusedArchiveBringsTheRowBack() = runTest {
        val fake = openList()
        val rest = left()
        fake.failNext("sessions.archive", "session_busy", "Busy")
        swipe(-0.8f)
        assertEquals(rest, left())
        tag("undo-line").assertDoesNotExist()
        tag("dismiss-row-failure").assertIsDisplayed()
    }

    @Test
    fun aRunningSessionOffersOnlySnooze() = runTest {
        val fake = openList()
        working(fake, "s1")
        swipe(-0.8f)
        tag("swipe-SNOOZE").assertIsDisplayed()
        tag("swipe-ARCHIVE").assertDoesNotExist()
        assertTrue(fake.params("sessions.archive").isEmpty())
        row().assertIsDisplayed()
    }

    @Test
    fun aSessionThatNeedsThePersonIsOnlyPinned() = runTest {
        val fake = openList()
        fake.play("s1", Turn.QUESTION)
        flush()
        val rest = left()
        swipe(-0.8f)
        assertEquals(rest, left())
        swipe(0.5f)
        assertEquals(1, fake.params("sessions.pin").size)
    }

    @Test
    fun aSnoozedSessionIsWokenAndASwipeWithoutAnActionOpensTheMenu() = runTest {
        val fake = openList()
        swipe(-0.35f)
        tap("swipe-SNOOZE")
        flush()
        tap("snooze-after-60")
        flush()
        tap("snoozed")
        swipe(-0.35f)
        tap("swipe-WAKE")
        flush()
        assertEquals(JsonNull, fake.params("sessions.snooze").last()["until"])
        swipe(-0.35f)
        tap("swipe-SNOOZE")
        flush()
        tap("snooze-after-60")
        flush()
        swipe(0.8f)
        tag("side-sheet").assertIsDisplayed()
        assertTrue(fake.params("sessions.pin").isEmpty())
    }

    @Test
    fun aScreenReaderGetsTheSameAsActions() = runTest {
        val fake = openList()
        fun actions() =
            row().fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions).orEmpty()
        assertEquals(
            listOf("Pin", "Snooze", "Archive", "More actions"),
            actions().map { it.label },
        )
        compose.runOnUiThread { actions().single { it.label == "Pin" }.action() }
        flush()
        assertEquals("Unpin", actions().first().label)
        working(fake, "s1")
        assertEquals(listOf("Snooze", "More actions"), actions().map { it.label }.takeLast(2))
        compose.runOnUiThread { actions().single { it.label == "Snooze" }.action() }
        flush()
        tag("snooze-after-60").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "ar-w400dp-h900dp")
    fun theSidesFollowTheReadingDirection() = runTest {
        val fake = openList()
        swipe(-0.5f)
        assertEquals(1, fake.params("sessions.pin").size)
        swipe(0.8f)
        assertEquals(1, fake.params("sessions.archive").size)
    }

    @Test
    fun scrollingTheListClosesARow() = runTest {
        openList(20)
        val rest = left()
        swipe(-0.35f)
        assertTrue(left() < rest)
        tag("sessions").performTouchInput {
            down(center)
            repeat(5) { moveBy(Offset(0f, -10f), 16) }
            up()
        }
        flush()
        assertEquals(rest, left())
    }
}
