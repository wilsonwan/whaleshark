package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.DpRect
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w411dp-h960dp")
class FloatingLinesTest : ShellFixture() {
    private fun bounds(name: String): DpRect = tag(name).getBoundsInRoot()

    private fun title() = compose.onNode(hasText("Sessions") and isHeading()).getBoundsInRoot()

    private fun TestScope.archive(session: String) {
        more(session)
        compose.onNodeWithText("Archive").performClick()
        flush()
    }

    @Test
    fun theLineWithUndoStandsAboveTheTabsAndCoversNoRow() = runTest {
        openList(20)
        val title = title()
        val list = bounds("sessions")
        archive("s1")
        assertEquals(title, title())
        val line = bounds("undo-line")
        assertTrue(line.bottom <= bounds("place-FORGE").top)
        assertEquals(list.top, bounds("sessions").top)
        assertTrue(bounds("sessions").bottom <= line.top)
        tag("undo-line").performTouchInput { click(centerLeft + Offset(80f, 0f)) }
        flush()
        tag("conversation").assertDoesNotExist()
        compose.mainClock.advanceTimeBy(9000)
        tag("undo-line").assertDoesNotExist()
        assertEquals(title, title())
        assertEquals(list, bounds("sessions"))
    }

    @Test
    fun theArchivedLineFloatsAboveTheMessageBox() = runTest {
        openList()
        archive("s1")
        tap("session-s2")
        loaded("message")
        flush()
        val line = bounds("undo-line")
        val box = bounds("message")
        assertTrue(line.bottom <= box.top)
        assertTrue(line.bottom > bounds("conversation").top)
        tap("dismiss-undo")
        flush()
        assertEquals(box, bounds("message"))
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun theArchivedLineStaysInThePaneOfTheMessageBox() = runTest {
        openList()
        archive("s1")
        tap("session-s2")
        loaded("message")
        flush()
        val line = bounds("undo-line")
        val page = bounds("conversation")
        assertTrue(line.left >= page.left && line.right <= page.right)
        assertTrue(line.bottom <= bounds("message").top)
    }

    @Test
    fun aSessionThatNeedsAnAnswerIsAnnouncedAboveTheTabs() = runTest {
        val fake = openList()
        fake.play("s1", Turn.QUESTION)
        flush()
        awaitTag("announcement")
        assertTrue(bounds("announcement").bottom <= bounds("place-FORGE").top)
    }
}
