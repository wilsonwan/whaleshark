package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SearchLink
import io.github.wilsonwan.whaleshark.protocol.SessionSearch
import io.github.wilsonwan.whaleshark.protocol.SessionState.*
import org.junit.Assert.*
import org.junit.Test

internal fun DirectorySnapshot.home(now: Long = 0) =
    homeList(sessions().map { HomeRow("m", it) }, now)

class SessionListTest {
    @Test
    fun extendedSearchFindsTheDisplayedTitleOfAnUntitledSession() {
        val active = HomeRow("m", SessionRow("a", session(IDLE), "Harbor"))
        assertEquals(active, active.match("New session", true))
        assertEquals(active.copy(reason = "Harbor"), active.match("new harbor", true))
    }

    @Test
    fun extendedSearchFindsWordsAcrossTitleAndFolderBeforeAndAfterArchiving() {
        val data = session(DONE, 10, title = "Fix broken login")
        val active = HomeRow("m", SessionRow("a", data, "Harbor"))
        val archived = HomeRow("m", active.row.copy(session = data.copy(archivedAt = 20)))
        for ((query, reason) in listOf("fix login" to null, "harbor LOGIN" to "Harbor")) {
            val found = homeList(listOf(active), 10, query, extended = setOf("m"))
            assertEquals(listOf(active.copy(reason = reason)), found.all)
            assertEquals(archived.copy(reason = reason), archived.match(query, true))
            assertNull(active.match(query, false))
        }
        assertEquals(active, active.match("fix broken", false))
        assertNull(active.match("fix missing", true))
    }

    @Test
    fun exactSearchResultsLeadAcrossComputersAndArchives() {
        val data = session(DONE, 10, title = "Review changes")
        val search =
            SessionSearch(
                "fix/cache",
                listOf(SearchLink(7, "Notes"), SearchLink(142, "Refresh tokens")),
            )
        val linked = HomeRow("studio", SessionRow("a", data.copy(search = search), "Harbor"))
        val title = HomeRow("laptop", SessionRow("a", data.copy(title = "142 fix/cache"), "Demo"))
        assertNull(linked.match("cache", false))
        assertNull(linked.match("14", true))
        assertEquals("Harbor", linked.match("harb", true)?.reason)
        assertEquals("#142 Refresh tokens", linked.match("TOKENS", true)?.reason)
        for (query in listOf("142", "#142", "fix/cache")) {
            val hit = checkNotNull(linked.match(query, true))
            assertEquals(if (query == "fix/cache") query else "#142 Refresh tokens", hit.reason)
            assertEquals(listOf(hit, title), searchResults(listOf(title), listOf(hit)))
        }
        val part = checkNotNull(linked.match("CACHE", true))
        assertEquals("fix/cache", part.reason)
        assertEquals(listOf(title, part), searchResults(listOf(title, part), emptyList()))
    }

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
        assertEquals(listOf("waiting"), before.waiting.map { it.row.id })
        assertEquals(
            listOf("d", "c", "old", "recent"),
            before.recent.map { it.row.id },
        )
        assertEquals(listOf("a", "b", "later"), before.snoozed.map { it.row.id })
        assertEquals(
            "\u2068אב\u2069, demo, agent, Done, unread, pinned",
            before.snoozed.first().row.label("agent"),
        )
        assertEquals(
            listOf("d", "a", "b", "c", "old", "recent"),
            directory.home(40).recent.map { it.row.id },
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
    fun aSessionBackFromASnoozeStandsBelowThePinnedOnesUntilItIsRead() {
        val day = 24 * 60 * 60 * 1000L
        val now = 10 * day
        val quiet = session(DONE, day)
        val back = quiet.copy(unread = true, wokeAt = now - 20)
        val directory =
            snapshot(
                "project" to EntityData.Project("demo", "/demo", null),
                "pinned" to quiet.copy(pinnedAt = 1),
                "new" to session(DONE, now - 1).copy(unread = true),
                "working" to session(WORKING, now - 2),
                "earlier" to quiet,
                "back" to back,
                "latest" to back.copy(wokeAt = now - 10),
                "read" to back.copy(unread = false, wokeAt = now - 30),
                "moved" to back.copy(lastActivity = now - 5, wokeAt = now - 6),
                "asks" to session(NEEDS_YOU, now - 100),
                "asks-back" to back.copy(state = NEEDS_YOU),
            )
        val list = directory.home(now)
        assertEquals(listOf("asks-back", "asks"), list.waiting.map { it.row.id })
        assertEquals(
            listOf("pinned", "latest", "back", "new", "working", "moved", "read"),
            list.recent.map { it.row.id },
        )
        assertEquals(listOf("earlier"), list.earlier.map { it.row.id })
        val rows = list.all.associate { it.row.id to it.row }
        assertEquals(RowMark.BACK, rows.getValue("back").mark)
        assertEquals(RowMark.NEW, rows.getValue("moved").mark)
        assertEquals(RowMark.NEEDS_YOU, rows.getValue("asks-back").mark)
        assertEquals(RowMark.TIME, rows.getValue("read").mark)
        assertEquals(day, rows.getValue("read").at)
        assertEquals(
            "\u2068New session\u2069, demo, agent, Done, back from snooze",
            rows.getValue("back").label("agent"),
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
        val list = homeList(all, now = 100)
        assertEquals(listOf("n/d", "m/b"), list.waiting.map { it.key })
        assertEquals(listOf("n/c", "n/a", "m/a"), list.recent.map { it.key })
        assertEquals(listOf("n/d", "m/b", "n/c", "n/a", "m/a"), list.all.map { it.key })
    }

    @Test
    fun onlyQuietSessionsOfAnEarlierDayAreEarlier() {
        val day = 24 * 60 * 60 * 1000L
        val old = session(DONE, 10)
        val list =
            snapshot(
                    "done" to old,
                    "failed" to session(ERROR, 11),
                    "today" to session(DONE, 12),
                    "new" to old.copy(unread = true),
                    "pinned" to old.copy(pinnedAt = 1),
                    "working" to old.copy(state = WORKING),
                    "waiting" to old.copy(state = NEEDS_YOU),
                    "asleep" to old.copy(snoozedUntil = 2 * day),
                )
                .home(day + 11)
        assertEquals(listOf("failed", "done"), list.earlier.map { it.row.id })
        assertEquals(listOf("pinned", "today", "new", "working"), list.recent.map { it.row.id })
        assertEquals(listOf("waiting"), list.waiting.map { it.row.id })
        assertEquals(listOf("asleep"), list.snoozed.map { it.row.id })
    }

    @Test
    fun aSearchLooksInTheTitlesOfEveryGroup() {
        val all =
            snapshot(
                    "a" to session(DONE, 10, title = "Fix the Upload page"),
                    "b" to session(NEEDS_YOU, 20, title = "Retry uploads"),
                    "c" to session(DONE, 30, title = "Release notes"),
                    "d" to session(DONE, 40, title = "Upload icons").copy(snoozedUntil = 200),
                )
                .sessions()
                .map { HomeRow("m", it) }
        val found = homeList(all, now = 100, search = " UPLOAD ")
        assertEquals(listOf("m/b"), found.waiting.map { it.key })
        assertEquals(listOf("m/a"), found.recent.map { it.key })
        assertEquals(listOf("m/d"), found.snoozed.map { it.key })
        assertTrue(homeList(all, now = 100, search = "upload notes").all.isEmpty())
        assertEquals(4, homeList(all, now = 100, search = "  ").all.size)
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
                ProjectChoice(null, "All folders", 3),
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
