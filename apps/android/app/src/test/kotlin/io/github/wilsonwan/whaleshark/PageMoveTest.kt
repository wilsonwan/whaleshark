package io.github.wilsonwan.whaleshark

import org.junit.Assert.*
import org.junit.Test

class PageMoveTest {
    @Test
    fun tabsCutBetweenEachOtherAndTheList() {
        assertFalse(slides("FORGE", "BOTS"))
        assertFalse(slides("BOTS", "home"))
        assertFalse(slides("home", "USAGE"))
    }

    @Test
    fun aSessionCutsToAndFromTheList() {
        assertFalse(slides("home", "session/m1/s1"))
        assertFalse(slides("session/m1/s1", "home"))
        assertFalse(slides("session/m1/s1", "session/m2/s2"))
    }

    @Test
    fun otherPagesSlide() {
        assertTrue(slides("home", "page/settings"))
        assertTrue(slides("page/settings", "page/new-sessions"))
        assertTrue(slides("page/new-sessions", "page/settings"))
        assertTrue(slides("session/m1/s1", "files"))
        assertTrue(slides("home", "archive/m1"))
    }

    @Test
    fun keysThatAreNotRoutesSlide() {
        assertTrue(slides("FORGE:class java.lang.String", "BOTS:class java.lang.String"))
    }
}
