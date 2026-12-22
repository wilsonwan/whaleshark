package io.github.wilsonwan.whaleshark

import org.junit.Assert.*
import org.junit.Test

class ShellRouteTest {
    @Test
    fun routeFramesFollowTheEntrysTab() {
        assertEquals(Place.SESSIONS, placeOfRoute("home", Place.FORGE))
        assertEquals(Place.FORGE, placeOfRoute("FORGE", Place.BOTS))
        assertEquals(Place.BOTS, placeOfRoute("BOTS", Place.FORGE))
        assertEquals(Place.FORGE, placeOfRoute("page/projects", Place.FORGE))
        assertEquals(Place.SESSIONS, placeOfRoute("session/m1/s1", Place.SESSIONS))
    }

    @Test
    fun onlyAReplacedSessionEntryPreviewsTheSelectedDestination() {
        val from = "session/m1/s1"
        val to = "session/m2/s1"
        val roots = listOf("BOTS", "home")
        assertEquals("s1", replacementSession(from, roots + to, "m2", "s1"))
        assertEquals("s2", replacementSession(from, roots + "session/m1/s2", "m1", "s2"))
        assertNull(replacementSession(from, roots + from, "m1", "s1"))
        assertNull(replacementSession(from, roots + from + to, "m2", "s1"))
        assertNull(replacementSession(from, roots + to, "m1", "s1"))
        assertNull(replacementSession(from, roots, "m1", "s1"))
        assertNull(replacementSession(from, roots + from + "files", "m1", "s1"))
        assertNull(replacementSession("home", roots + to, "m2", "s1"))
        assertNull(replacementSession("files", roots + to, "m2", "s1"))
    }
}
