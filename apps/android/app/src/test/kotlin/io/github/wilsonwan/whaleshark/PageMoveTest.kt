package io.github.wilsonwan.whaleshark

import androidx.compose.animation.EnterExitState
import androidx.compose.animation.ExitTransition
import org.junit.Assert.*
import org.junit.Test

class PageMoveTest {
    @Test
    fun tabsFadeBetweenEachOtherAndTheList() {
        assertEquals(Move.FADE, moveBetween("FORGE", "BOTS"))
        assertEquals(Move.FADE, moveBetween("BOTS", "home"))
        assertEquals(Move.FADE, moveBetween("home", "USAGE"))
    }

    @Test
    fun aSessionSlidesToAndFromTheListAndCutsToAnotherSession() {
        assertEquals(Move.SLIDE, moveBetween("home", "session/m1/s1"))
        assertEquals(Move.SLIDE, moveBetween("session/m1/s1", "home"))
        assertEquals(Move.CUT, moveBetween("session/m1/s1", "session/m2/s2"))
    }

    @Test
    fun theChatOfANewProjectTakesThePlaceOfThePageThatWaits() {
        assertEquals(Move.CUT, moveBetween("mission-starting/m1/a", "session/m1/s1"))
        assertEquals(Move.SLIDE, moveBetween("mission-form", "mission-starting/m1/a"))
        for (page in listOf("mission-starting/m1/a", "session/m1/s1")) assertEquals(
            Move.CUT,
            moveBetween("MISSIONS", page, wide = true),
        )
        assertEquals(Move.SLIDE, moveBetween("MISSIONS", "session/m1/s1"))
        assertEquals(Move.SLIDE, moveBetween("mission-starting/m1/a", "overview"))
    }

    @Test
    fun otherPagesSlide() {
        assertEquals(Move.SLIDE, moveBetween("home", "page/settings"))
        assertEquals(Move.SLIDE, moveBetween("page/settings", "page/new-sessions"))
        assertEquals(Move.SLIDE, moveBetween("page/new-sessions", "page/settings"))
        assertEquals(Move.SLIDE, moveBetween("session/m1/s1", "files"))
        assertEquals(Move.SLIDE, moveBetween("home", "archive/m1"))
    }

    @Test
    fun keysThatAreNotRoutesSlide() {
        assertEquals(
            Move.SLIDE,
            moveBetween("FORGE:class java.lang.String", "BOTS:class java.lang.String"),
        )
    }

    @Test
    fun aPageComesFromTheSideItGoesBackTo() {
        val motion = PageMotion()
        motion.start("home", "page/settings", forward = true)
        assertEquals(1f, motion.shift(EnterExitState.PreEnter), 0f)
        assertEquals(0f, motion.shift(EnterExitState.Visible), 0f)
        assertEquals(-1f, motion.shift(EnterExitState.PostExit), 0f)
        val coming = motion.millis
        motion.start("page/settings", "home", forward = false)
        assertEquals(-1f, motion.shift(EnterExitState.PreEnter), 0f)
        assertEquals(1f, motion.shift(EnterExitState.PostExit), 0f)
        assertTrue(motion.millis < coming)
    }

    @Test
    fun aTabStaysInItsPlaceWhileItFades() {
        val motion = PageMotion()
        motion.start("FORGE", "BOTS", forward = true)
        for (state in EnterExitState.entries) assertEquals(0f, motion.shift(state), 0f)
    }

    @Test
    fun aPageUnderAFingerMovesAsAWhole() {
        val motion = PageMotion()
        val left = motion.follow("page/settings", "home", rightEdge = false)
        assertNotEquals(ExitTransition.None, left.initialContentExit)
        for (state in EnterExitState.entries) assertEquals(0f, motion.shift(state), 0f)
        motion.start("page/settings", "home", forward = false)
        assertEquals(1f, motion.shift(EnterExitState.PostExit), 0f)
    }

    @Test
    fun aSessionUnderAFingerStillCutsToAnotherSession() {
        val cut = PageMotion().follow("session/m1/s1", "session/m2/s2", rightEdge = false)
        assertEquals(ExitTransition.None, cut.initialContentExit)
    }
}
