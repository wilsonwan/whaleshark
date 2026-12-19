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

    @Test
    fun popsMatchTheBackStackChange() {
        val list = listOf("FORGE", "BOTS", "home")
        assertTrue(pops(list + "session/m1/s1", list))
        assertFalse(pops(list, list + "session/m1/s1"))
        assertFalse(pops(list, listOf("BOTS", "FORGE", "home")))
        assertFalse(pops(list, list))
        assertFalse(
            pops(
                listOf("FORGE", "home", "session/m1/s1"),
                listOf("FORGE", "home", "session/m2/s2"),
            )
        )
    }

    @Test
    fun aLeavingCutPageHoldsTheBarUntilItIsGone() {
        val old = "session/m1/s1"
        val target = "home"
        assertEquals(
            old,
            displayedRoute(
                target,
                mapOf(old to DisplayedEntry(false, true), target to DisplayedEntry(true, false)),
                old,
            ),
        )
        assertEquals(
            target,
            displayedRoute(
                target,
                mapOf(old to DisplayedEntry(false, false), target to DisplayedEntry(true, false)),
                old,
            ),
        )
        assertEquals(
            "FORGE",
            displayedRoute(
                "BOTS",
                mapOf("FORGE" to DisplayedEntry(false, false)),
                "FORGE",
            ),
        )
    }

    @Test
    fun aLeavingPageWithoutItsSuccessorComposedStillHoldsTheBar() {
        val old = "session/m1/s1"
        assertEquals(
            old,
            displayedRoute(
                "home",
                mapOf(old to DisplayedEntry(false, true)),
                old,
            ),
        )
    }
}
