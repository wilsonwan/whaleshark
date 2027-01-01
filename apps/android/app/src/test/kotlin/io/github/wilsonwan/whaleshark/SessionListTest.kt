package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SearchLink
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import io.github.wilsonwan.whaleshark.protocol.SessionSearch
import io.github.wilsonwan.whaleshark.protocol.SessionState.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun DirectorySnapshot.home(now: Long = 0) =
    homeList(sessions().map { HomeRow("m", it) }, now)

class SessionListTest {
    @Test
    fun reloadedRowsKeepTheirOriginalModelsAndTitlesSeparate() {
        fun reload(id: String, agent: String, title: String, model: String) =
            SessionMethods.start
                .result(
                    buildJsonObject {
                        put(
                            "session",
                            FakeMachine.session(id).sessionData {
                                put("title", title)
                                put("model", model)
                                putJsonObject("comparison") {
                                    put("id", "01324567-89ab-4123-9123-456789abcdef")
                                    put("agent", agent)
                                    put("model", "small")
                                }
                            },
                        )
                    }
                )
                .data
        val first = reload("a", "fake", "Read the file", "small")
        val second = reload("b", "other", "Trace the call", "small")
        val before = snapshot("a" to first, "b" to second).sessions().associateBy { it.id }
        val after =
            snapshot("a" to reload("a", "fake", "Revised", "large"), "b" to second)
                .sessions()
                .associateBy { it.id }
        assertEquals("Compare 01324567 · fake / small", after.getValue("a").comparisonLabel)
        assertEquals("Compare 01324567 · other / small", after.getValue("b").comparisonLabel)
        assertEquals(before.getValue("a").comparisonLabel, after.getValue("a").comparisonLabel)
        assertEquals("Revised", after.getValue("a").title)
    }

    @Test
    fun pinsUseServerIdentityAndKeepHiddenSlotsThroughMovesUnpinAndUndo() {
        val desk = "10000000-0000-4000-8000-000000000001"
        val away = "20000000-0000-4000-8000-000000000002"
        val computers = mapOf("m" to desk, "n" to away)
        fun row(machine: String, id: String, time: Long?, last: Long = 1) =
            HomeRow(machine, SessionRow(id, session(DONE, last).copy(pinnedAt = time), "Notes"))
        val a = row("m", "same/id", 30)
        val b = row("m", "b", 20)
        val c = row("n", "same/id", 10)
        val all = listOf(b, c, a)
        val original = SessionPinOrder(computers)
        assertEquals(listOf(a, b, c), homeList(all, 100, pins = original).recent)
        val moved = original.move(all, listOf(a, b, c), c, 1)!!
        assertEquals(listOf("$desk/30/same/id", "$away/10/same/id", "$desk/20/b"), moved)
        val saved = listOf(moved[0], "$away/1/hidden", moved[1], moved[2])
        val order = SessionPinOrder(computers, saved)
        val busy = row("m", "b", 20, 98)
        fun shown(middle: HomeRow) = homeList(listOf(busy, middle, a), 100, pins = order).recent
        val unpinned = row("n", "same/id", null)
        assertEquals(listOf(a, busy, unpinned), shown(unpinned))
        assertEquals(listOf(a, c, busy), shown(c))
        val fresh = row("n", "same/id", 40)
        assertEquals(listOf(fresh, a, busy), shown(fresh))
        assertEquals(
            listOf(moved[2], saved[1], moved[1], moved[0]),
            order.move(all, listOf(a, b), b, 0),
        )
        assertEquals(
            listOf(moved[0], "$away/40/same/id", "$away/1/hidden", moved[2]),
            order.move(listOf(a, b, fresh), listOf(fresh, a, b), fresh, 1),
        )
    }

    @Test
    fun selectionKeepsMatchingIdsOnDifferentComputersSeparate() {
        val selection = SessionSelection()
        val row = SessionRow("same", session(DONE, 10), "Harbor")
        val desk = HomeRow("desk", row)
        val travel = HomeRow("travel", row)
        val shown = listOf(desk, travel)
        selection.toggle(desk.at, null)
        assertTrue(selection.selecting)
        assertTrue(selection.contains(desk.at))
        assertFalse(selection.contains(travel.at))
        selection.all(shown, emptyMap(), 10)
        assertTrue(selection.contains(travel.at))
        selection.toggle(desk.at, null)
        assertFalse(selection.contains(desk.at))
        val changed =
            travel.copy(row = row.copy(session = row.session.copy(title = "Another name")))
        val picked = selection.choices(listOf(changed, desk, changed), emptyMap(), 10)
        assertEquals(1, picked.count)
        assertEquals(0, picked.batch(RowAction.PIN).eligible)
        selection.close()
        assertFalse(selection.selecting)
        assertFalse(selection.contains(travel.at))
    }

    @Test
    fun selectAllUsesTheExpandedAndFilteredRowsIncludingThoseBelowTheScreen() {
        val now = 100_000_000L
        fun row(id: String, data: EntityData.Session) =
            HomeRow("desk", SessionRow(id, data, "Harbor"))
        val recent = (1..35).map { row("r$it", session(DONE, now - it, title = "Plan")) }
        val earlier = row("early", session(DONE, 1))
        val sleeping = row("later", session(DONE, now).copy(snoozedUntil = now + 1))
        val local = row("local", session(DONE, now)).copy(withoutFolder = true)
        val waiting = row("waiting", session(NEEDS_YOU, now))
        val all = recent + listOf(earlier, sleeping, local, waiting)
        val list = homeList(all, now)
        val visible = list.displayed(false, false, false)
        assertEquals(listOf(waiting) + recent + local, visible)
        assertEquals(visible + earlier, list.displayed(false, true, false))
        assertEquals(visible + sleeping, list.displayed(false, false, true))
        assertEquals(list.all, list.displayed(false, true, true))
        val filtered = homeList(all - local, now)
        assertEquals(filtered.all, filtered.displayed(true, false, false))
        val selection = SessionSelection()
        selection.begin()
        selection.all(visible, emptyMap(), now)
        assertTrue(selection.contains(recent.last().at))
        assertTrue(selection.contains(local.at))
        assertFalse(selection.contains(earlier.at))
        assertFalse(selection.contains(sleeping.at))
        val matches = homeList(all, now, "Plan").all
        selection.all(matches, emptyMap(), now)
        assertEquals(35, selection.choices(all, emptyMap(), now).count)
        assertFalse(selection.contains(local.at))
        assertFalse(selection.contains(waiting.at))
    }

    @Test
    fun aFolderGroupKeepsQuietRowsAndThoseStartedElsewhereTogetherWithoutMovingSpecialRows() {
        val first = EntityData.Project("Atlas", "/a", null)
        val second = EntityData.Project("Book", "/b", null)
        val local = snapshot("a" to first, "b" to second)
        val folders = joinProjects(listOf("here" to local)).reversed()
        fun row(id: String, folder: String) =
            HomeRow("here", SessionRow(id, session(DONE).copy(project = folder), "Demo"))
        val a = row("one", "a")
        val below = row("sub", "b").copy(connection = "there", starter = "one")
        val b = row("two", "b")
        val old = row("old", "b")
        val missing = row("missing", "gone")
        val list =
            HomeList(
                waiting = listOf(row("question", "b")),
                recent = listOf(a, below, b, missing),
                earlier = listOf(old),
                snoozed = listOf(row("later", "b")),
                withoutFolder = listOf(row("private", "private")),
            )
        val sections = list.byFolder(folders)
        assertEquals(listOf(listOf(b), listOf(a, below)), sections.groups.map { it.recent })
        assertEquals(listOf(old), sections.groups.first().earlier)
        assertEquals(list.copy(recent = listOf(missing), earlier = emptyList()), sections.other)
        val closed = sections.displayed(false, false, false) { false }
        assertEquals(list.waiting + listOf(b, a, below, missing) + list.withoutFolder, closed)
        val open = sections.displayed(false, false, true) { it.folder.name == "Book" }
        assertEquals(
            list.waiting + listOf(b, old, a, below, missing) + list.withoutFolder + list.snoozed,
            open,
        )
    }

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
