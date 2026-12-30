package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.SaverScope
import io.github.wilsonwan.whaleshark.ThreadFrom.CHAT
import io.github.wilsonwan.whaleshark.ThreadFrom.OVERVIEW
import io.github.wilsonwan.whaleshark.protocol.SessionMission
import io.github.wilsonwan.whaleshark.protocol.SessionState.DONE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ThreadFromTest {
    private val directory =
        snapshot(
            "shop" to mission(),
            "school" to mission("Kite school"),
            "chat" to session(DONE).copy(mission = SessionMission("shop")),
            "scout" to session(DONE).copy(parent = "chat"),
            "worker" to session(DONE).copy(mission = SessionMission("shop", "part")),
            "helper" to session(DONE).copy(parent = "worker"),
            "teacher" to session(DONE).copy(mission = SessionMission("school")),
            "pupil" to session(DONE).copy(mission = SessionMission("school", "part")),
            "mine" to session(DONE),
        )

    private fun from(on: OpenedOn?, id: String = "worker") =
        ThreadFrom.entries.map { directory.threadFrom(id, on, it) }

    private fun always(from: ThreadFrom) = listOf(from, from)

    @Test
    fun theOverviewOfItsOwnProject() {
        assertEquals(always(OVERVIEW), from(OpenedOn.Overview("shop")))
        assertEquals(always(OVERVIEW), from(OpenedOn.Overview("shop"), "scout"))
    }

    @Test
    fun theChatOfItsOwnProject() {
        assertEquals(always(CHAT), from(OpenedOn.Session("chat")))
        assertEquals(always(CHAT), from(OpenedOn.Session("chat"), "scout"))
    }

    @Test
    fun anotherThreadOfTheProjectChangesNothing() {
        for ((shown, opened) in
            listOf("worker" to "helper", "helper" to "worker", "scout" to "worker")) assertEquals(
            listOf(CHAT, OVERVIEW),
            from(OpenedOn.Session(shown), opened),
        )
    }

    @Test
    fun everythingElseLeadsToTheChat() {
        for (on in
            listOf(
                null,
                OpenedOn.Session("mine"),
                OpenedOn.Session("pupil"),
                OpenedOn.Session("teacher"),
                OpenedOn.Session("unknown"),
                OpenedOn.Overview("school"),
            )) assertEquals("$on", always(CHAT), from(on))
    }

    @Test
    fun aSessionThatIsNotListedYetLeadsToTheChat() {
        assertEquals(always(CHAT), from(OpenedOn.Overview("shop"), "unknown"))
        assertEquals(always(CHAT), from(OpenedOn.Session("worker"), "unknown"))
        assertEquals(CHAT, snapshot().threadFrom("worker", OpenedOn.Overview("shop"), OVERVIEW))
    }

    @Test
    fun onlyTheCoordinatorIsNoThread() {
        fun thread(id: String) = checkNotNull(directory.missionOf(id)).isThread(id)
        assertFalse(thread("chat"))
        for (id in listOf("scout", "worker", "helper")) assertTrue(id, thread(id))
    }

    private fun <T> Saver<T, Any>.saved(value: T) = with(SaverScope { true }) { save(value) }

    @Test
    fun aSavedNameThatIsNotKnownIsTheUsualOne() {
        val pages = nameSaver(CHAT)
        for (from in ThreadFrom.entries) assertEquals(from, pages.restore(pages.saved(from)!!))
        assertEquals(CHAT, pages.restore("SETTINGS"))
        val tabs = nameSaver(MissionTab.THREADS)
        assertEquals(MissionTab.SCHEDULED, tabs.restore(tabs.saved(MissionTab.SCHEDULED)!!))
        assertEquals(MissionTab.DECISIONS, tabs.restore(MissionTab.DECISIONS))
        assertEquals(MissionTab.THREADS, tabs.restore("RULES"))
        assertEquals(MissionTab.THREADS, tabs.restore(7))
    }

    @Test
    fun whatAnOlderVersionSavedOfAnOpenProjectIsRead() {
        val place = checkNotNull(MissionPlace.saver.restore(listOf("m/shop", false)))
        assertEquals("m/shop", place.waiting)
        assertNull(place.made)
        assertEquals(listOf("overview"), place.routes(wide = false))
        val odd = checkNotNull(MissionPlace.saver.restore(listOf(1, "yes", 2, 3, 4, 5, 6)))
        assertEquals(emptyList<String>(), odd.routes(wide = false))
    }

    @Test
    fun aSavedPlaceInAChatIsReadBack() {
        val place = SessionPlace("chat", "u4", 4, 11)
        val saved = with(sessionPlaceSaver) { SaverScope { true }.save(place) }
        assertEquals(place, sessionPlaceSaver.restore(saved!!))
        assertNull(sessionPlaceSaver.restore(emptyList<Any?>()))
    }
}
