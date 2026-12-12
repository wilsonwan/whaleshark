package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.protocol.SessionState.*
import org.junit.Assert.*
import org.junit.Test

class SessionListTest {
    @Test
    fun requestsUseWaitingTimeAndThenIdBeforeRowsWithoutASummary() {
        fun waiting(at: Long, activity: Long) =
            session(NEEDS_YOU, activity).copy(request = SessionRequest("r", "question", at, 1))
        val directory =
            snapshot(
                "e" to session(NEEDS_YOU, 1),
                "b" to waiting(20, 90),
                "a" to waiting(20, 80),
                "d" to session(NEEDS_YOU, 10),
                "c" to waiting(15, 70),
                "x" to session(DONE, 100),
                "z" to session(WORKING, 110),
                "w" to session(IDLE, 100),
            )
        val list = directory.sessionList(null)
        assertEquals(listOf("c", "a", "b", "d", "e"), list.needsYou.map { it.id })
        assertEquals(listOf("z", "w", "x"), list.others.map { it.id })
    }

    @Test
    fun announcementsUseTheRowTitleAndOnlyNameARequestWhenPresent() {
        val long = "😀".repeat(200)
        val waiting = session(NEEDS_YOU, kind = "unknown", title = long + "more")
        assertEquals("$long needs you: Request", SessionRow("s", waiting, "app").announcement)
        assertEquals(
            "New session needs you",
            SessionRow("s", session(NEEDS_YOU), "app").announcement,
        )
    }

    @Test
    fun filterUsesIdsAndCountsBothSectionsEvenWithEqualNames() {
        val directory =
            snapshot(
                "z" to EntityData.Project("app", "/z", null),
                "project" to EntityData.Project("app", "/p", null),
                "b" to EntityData.Project("Beta", "/b", null),
                "other" to session(NEEDS_YOU).copy(project = "z"),
                "one" to session(NEEDS_YOU),
                "two" to session(ERROR),
            )
        val list = directory.sessionList("project")
        assertEquals(
            listOf(
                ProjectChoice(null, "All projects", 3),
                ProjectChoice("project", "app", 2),
                ProjectChoice("z", "app", 1),
                ProjectChoice("b", "Beta", 0),
            ),
            list.projects,
        )
        assertEquals(listOf("one"), list.needsYou.map { it.id })
        assertEquals(listOf("two"), list.others.map { it.id })
        assertEquals("No sessions in Beta.", directory.sessionList("b").emptyText("office"))
        assertEquals("No sessions on office yet.", snapshot().sessionList(null).emptyText("office"))
        assertNull(directory.sessionList("missing").chosen.id)
    }
}
