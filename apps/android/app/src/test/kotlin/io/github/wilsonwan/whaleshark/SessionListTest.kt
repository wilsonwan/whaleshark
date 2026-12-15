package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState.*
import org.junit.Assert.*
import org.junit.Test

internal fun DirectorySnapshot.home(now: Long = 0) =
    homeList(sessions().map { HomeRow("m", it) }, waitingOnly = false, now)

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
        val before = directory.home(39)
        assertEquals(8, directory.projectList("project").chosen.count)
        assertEquals(1, before.waiting)
        assertEquals(
            listOf("d", "c", "waiting", "old", "recent"),
            before.rows.map { it.row.id },
        )
        assertEquals(listOf("a", "b", "later"), before.snoozed.map { it.row.id })
        assertEquals(
            "\u2068אב\u2069, demo, agent, Done, unread, pinned",
            before.snoozed.first().row.label("agent"),
        )
        assertEquals(
            listOf("d", "a", "b", "c", "waiting", "old", "recent"),
            directory.home(40).rows.map { it.row.id },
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
    fun connectionsShareOneOrderAndMayRepeatAnId() {
        fun rows(connection: String, vararg sessions: Pair<String, EntityData.Session>) =
            snapshot(*sessions).sessions().map { HomeRow(connection, it) }
        val all =
            rows("m", "a" to session(DONE, 10), "b" to session(NEEDS_YOU, 30)) +
                rows(
                    "n",
                    "a" to session(WORKING, 20),
                    "c" to session(DONE, 5).copy(pinnedAt = 1),
                    "d" to session(NEEDS_YOU, 40),
                )
        val list = homeList(all, waitingOnly = false, now = 100)
        assertEquals(listOf("n/c", "n/d", "m/b", "n/a", "m/a"), list.rows.map { it.key })
        assertEquals(2, list.waiting)
        val waiting = homeList(all, waitingOnly = true, now = 100)
        assertEquals(listOf("n/d", "m/b"), waiting.rows.map { it.key })
        assertTrue(waiting.snoozed.isEmpty())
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
        val list = directory.projectList("project")
        assertEquals(
            listOf(
                ProjectChoice(null, "All projects", 3),
                ProjectChoice("project", "app", 2),
                ProjectChoice("z", "app", 1),
                ProjectChoice("b", "Beta", 0),
            ),
            list.projects,
        )
        assertNull(directory.projectList("missing").chosen.id)
    }

    @Test
    fun titleCannotCloseOrNestItsDirectionalIsolate() {
        val row = SessionRow("s", session(IDLE, title = "a\u2066\u2067\u2068\u2069b"), "p")
        assertEquals("\u2068ab\u2069", row.isolatedTitle)
    }
}
