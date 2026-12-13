package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.protocol.SessionState.*
import org.junit.Assert.*
import org.junit.Test

class SessionListTest {
    @Test
    fun archiveSnoozePinAndWaitingPrecedenceAndTies() {
        val pin = session(DONE, 3, title = "אב").copy(pinnedAt = 12, unread = true)
        val asleep = pin.copy(snoozedUntil = 40)
        val directory =
            snapshot(
                "project" to EntityData.Project("demo", "/demo", null),
                "gone" to pin.copy(archivedAt = 1),
                "waiting" to asleep.copy(state = NEEDS_YOU),
                "later" to asleep.copy(snoozedUntil = 41),
                "b" to asleep,
                "a" to asleep,
                "old" to pin.copy(pinnedAt = 0),
                "d" to pin.copy(lastActivity = 100),
                "c" to pin,
                "recent" to session(WORKING, 200),
            )
        val before = directory.sessionList("project", 39)
        assertEquals(8, before.chosen.count)
        assertEquals(8, before.projects.first().count)
        assertEquals(listOf("waiting"), before.needsYou.map { it.id })
        assertEquals(listOf("c", "d", "old", "recent"), before.others.map { it.id })
        assertEquals(listOf("a", "b", "later"), before.snoozed.map { it.id })
        assertEquals(
            "\u2068אב\u2069, demo, agent, Done, unread, pinned",
            before.snoozed.first().label("agent"),
        )
        assertEquals(
            listOf("a", "b", "c", "d", "old", "recent"),
            directory.sessionList(null, 40).others.map { it.id },
        )
        assertNotNull(directory.sessions().find { it.id == "gone" })
        assertEquals(
            listOf(RowAction.UNPIN, RowAction.RENAME, RowAction.READ),
            asleep.choices(Section.NEEDS_YOU),
        )
        assertEquals(
            listOf(RowAction.RENAME, RowAction.READ, RowAction.WAKE, RowAction.ARCHIVE),
            asleep.choices(Section.SNOOZED),
        )
        assertEquals(
            listOf(
                RowAction.PIN,
                RowAction.RENAME,
                RowAction.UNREAD,
                RowAction.SNOOZE,
                RowAction.ARCHIVE,
            ),
            session(DONE).choices(Section.SESSIONS),
        )
    }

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
        assertEquals(
            "\u2068$long\u2069 needs you: Request",
            SessionRow("s", waiting, "app").announcement,
        )
        assertEquals(
            "\u2068New session\u2069 needs you",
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

    @Test
    fun titleCannotCloseOrNestItsDirectionalIsolate() {
        val row = SessionRow("s", session(IDLE, title = "a\u2066\u2067\u2068\u2069b"), "p")
        assertEquals("\u2068ab\u2069", row.isolatedTitle)
    }
}
