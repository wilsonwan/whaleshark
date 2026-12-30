package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.SessionMission
import io.github.wilsonwan.whaleshark.protocol.SessionState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SHOP = "shop"
private const val CHAT = "chat"
private const val MINUTE = 60_000L

class MissionRowsTest {
    private val now = 1_000 * MINUTE

    private fun mission(
        title: String = "Shop",
        at: Long = 1,
        session: String? = CHAT,
        needsYou: Long = 0,
        reached: Boolean = false,
        archivedAt: Long? = null,
        pausedAt: Long? = null,
    ) =
        EntityData.Mission(title, "", reached, session, 0, 0, needsYou, 0, 1, at, archivedAt)
            .copy(pausedAt = pausedAt)

    private fun works(
        state: SessionState = SessionState.IDLE,
        part: String? = null,
        at: Long = 1,
        parent: String? = null,
        mission: String? = SHOP,
    ) =
        session(state, at)
            .copy(mission = mission?.let { SessionMission(it, part) }, parent = parent)

    private fun thread(state: MissionThreadState, mission: String = SHOP) =
        EntityData.MissionThread(
            mission,
            "Thread",
            state,
            1,
            null,
            "",
            "coordinator",
            null,
            null,
            1,
        )

    private fun DirectorySnapshot.rows(id: String = "mars", several: Boolean = false) =
        HomeSource(id, id, MachineIcon.LAPTOP, MachineState.Idle, this)
            .missionRows(missionFacts(), several)

    private fun row(vararg entities: Pair<String, EntityData>) = snapshot(*entities).rows().single()

    private fun row(name: String, at: Long = 1, pinned: Boolean = false, computer: String = "a") =
        HomeSource(computer, computer, MachineIcon.LAPTOP, MachineState.Idle, snapshot())
            .missionRow(name, mission(name, at), several = false)
            .copy(pinned = pinned)

    private fun List<MissionSection>.names() = associate { section ->
        section.group to section.keys.map { it.substringAfter('/') }
    }

    @Test
    fun theLastActiveStandsFirstInItsGroup() {
        val pinned = MissionGroup.PINNED
        val more = MissionGroup.MORE
        class Case(
            val name: String,
            val rows: List<MissionRow>,
            vararg val groups: Pair<MissionGroup, List<String>>,
        )
        val cases =
            listOf(
                Case("no project", emptyList()),
                Case("none pinned", listOf(row("a", 1), row("b", 2)), more to listOf("b", "a")),
                Case(
                    "some pinned",
                    listOf(row("a", 1, true), row("b", 3), row("c", 2, true), row("d", 4)),
                    pinned to listOf("c", "a"),
                    more to listOf("d", "b"),
                ),
                Case("all pinned", listOf(row("a", 1, true)), pinned to listOf("a")),
                Case(
                    "equal times",
                    listOf(row("z").copy(title = "b", id = "1"), row("B"), row("a")),
                    more to listOf("a", "1", "B"),
                ),
                Case(
                    "archived",
                    listOf(row("a", 9).copy(archived = true), row("b")),
                    more to listOf("b"),
                ),
                Case(
                    "several computers",
                    listOf(row("a", 1, computer = "x"), row("b", 2, computer = "y"), row("c", 3)),
                    more to listOf("c", "b", "a"),
                ),
            )
        for (case in cases) assertEquals(
            case.name,
            mapOf(*case.groups),
            case.rows.sections().names(),
        )
    }

    @Test
    fun theLastActivityIsThatOfTheProjectOrAnyOfItsSessions() {
        class Case(val name: String, val at: Long, vararg val entities: Pair<String, EntityData>)
        val chat = CHAT to works(at = 5)
        val cases =
            listOf(
                Case("project", 9, SHOP to mission(at = 9), chat),
                Case("coordinator", 5, SHOP to mission(), chat),
                Case("thread", 7, SHOP to mission(), chat, "t" to works(part = "pay", at = 7)),
                Case(
                    "subagent",
                    8,
                    SHOP to mission(),
                    chat,
                    "s" to works(at = 8, parent = CHAT, mission = null),
                ),
                Case(
                    "subagent of a subagent",
                    8,
                    SHOP to mission(),
                    "t" to works(part = "pay"),
                    "u" to works(parent = "t", mission = null),
                    "v" to works(at = 8, parent = "u", mission = null),
                ),
                Case("another project", 1, SHOP to mission(), "o" to works(at = 8, mission = "x")),
                Case("archived", 3, SHOP to mission(at = 9, archivedAt = 3), chat),
            )
        for (case in cases) assertEquals(case.name, case.at, row(*case.entities).active)
    }

    @Test
    fun workingThreadsAreCountedOnce() {
        val shop = SHOP to mission()
        val goes = SessionState.WORKING
        class Case(
            val name: String,
            val line: List<String>,
            vararg val entities: Pair<String, EntityData>,
        )
        val cases =
            listOf(
                Case(
                    "the threads of the directory",
                    listOf("2 working"),
                    shop,
                    "1" to thread(MissionThreadState.WORKING),
                    "2" to thread(MissionThreadState.QUEUED),
                    "3" to thread(MissionThreadState.IDLE),
                    "4" to thread(MissionThreadState.WORKING, "other"),
                    "s" to works(goes, "a"),
                    "u" to works(goes, "b"),
                    "v" to works(goes, "c"),
                ),
                Case(
                    "only threads at rest",
                    emptyList(),
                    shop,
                    "3" to thread(MissionThreadState.IDLE),
                    "s" to works(goes, "a"),
                ),
                Case(
                    "several sessions of one part",
                    listOf("2 working"),
                    shop,
                    "s" to works(goes, "a"),
                    "u" to works(goes, "a", at = 2),
                    "v" to works(goes, "b"),
                ),
                Case(
                    "one that asks",
                    listOf("1 working"),
                    shop,
                    "s" to works(goes, "a"),
                    "u" to works(SessionState.NEEDS_YOU, "a", at = 2),
                    "v" to works(goes, "b"),
                ),
                Case("a part at rest", emptyList(), shop, "s" to works(part = "a")),
                Case("only the coordinator", listOf("working"), shop, CHAT to works(goes)),
                Case(
                    "the coordinator and a thread",
                    listOf("1 working"),
                    shop,
                    CHAT to works(goes),
                    "s" to works(goes, "a"),
                ),
                Case(
                    "archived",
                    emptyList(),
                    SHOP to mission(archivedAt = 2),
                    CHAT to works(goes),
                    "s" to works(goes, "a"),
                ),
            )
        for (case in cases) assertEquals(case.name, case.line, row(*case.entities).line)
    }

    @Test
    fun theSecondLineSaysOnlyWhatThereIsToSay() {
        val quiet = row("Shop")
        val all =
            quiet.copy(waits = 2, working = 3, reached = true, computer = "mars", unread = true)
        class Case(
            val row: MissionRow,
            val line: String,
            val label: String,
        )
        val cases =
            listOf(
                Case(quiet, "", "Shop, 16 h ago"),
                Case(
                    all,
                    "3 working · Goal reached · mars",
                    "Shop, 2 for you, 3 working, goal reached, unread, 16 h ago, on mars",
                ),
                Case(
                    quiet.copy(coordinates = true, pinned = true, stale = true),
                    "working",
                    "Shop, working, pinned, 16 h ago, not connected",
                ),
                Case(quiet.copy(archived = true), "", "Shop, archived, 16 h ago"),
                Case(quiet.copy(active = now), "", "Shop, just now"),
            )
        for (case in cases) {
            assertEquals(case.line, case.row.line.joinToString(" · "))
            assertEquals(case.label, case.row.label(now))
        }
    }

    @Test
    fun anArchivedProjectSaysNothingOfItsChat() {
        val chat = works().copy(unread = true, pinnedAt = 4)
        val row = row(SHOP to mission(needsYou = 2, reached = true, archivedAt = 2), CHAT to chat)
        assertEquals(listOf(false, false, false), listOf(row.unread, row.pinned, row.reached))
        assertEquals(0, row.waits)
        assertFalse(row.calls)
        val current = row(SHOP to mission(needsYou = 2), CHAT to chat)
        assertEquals(
            listOf(true, true, true),
            listOf(current.unread, current.pinned, current.calls),
        )
        assertNull(row(SHOP to mission()).chat)
    }

    @Test
    fun aRowStaysTheSameWhenASessionOnlyChangesItsLine() {
        val shop = SHOP to mission()
        val working = works(SessionState.WORKING, "a", at = 5)
        assertEquals(
            row(shop, CHAT to works(), "s" to working),
            row(shop, CHAT to works(), "s" to working.copy(title = "Now the tests")),
        )
    }

    @Test
    fun rowsKeepTheirPlacesWhileTheyAreHeld() {
        val before = listOf(row("a", 3), row("b", 2), row("c", 1, true)).sections()
        val after = listOf(row("b", 9), row("c", 1), row("d", 8), row("a", 3)).sections()
        val left = listOf(row("b", 9), row("d", 8)).sections()
        val known = setOf("a/a", "a/b")::contains
        class Case(
            val name: String,
            val now: List<MissionSection>,
            val hold: Hold,
            vararg val groups: Pair<MissionGroup, List<String>>,
        )
        val more = MissionGroup.MORE
        val pinned = MissionGroup.PINNED
        val cases =
            listOf(
                Case("free", after, Hold.NONE, more to listOf("b", "d", "a", "c")),
                Case(
                    "places",
                    after,
                    Hold.PLACES,
                    pinned to listOf("c"),
                    more to listOf("a", "b"),
                ),
                Case("one that left", left, Hold.PLACES, more to listOf("b")),
                Case("one that left under the finger", left, Hold.ALL, more to listOf("a", "b")),
            )
        for (case in cases) assertEquals(
            case.name,
            mapOf(*case.groups),
            case.now.after(before, case.hold, known).names(),
        )
        assertEquals(after, after.after(emptyList(), Hold.ALL, known))
    }

    @Test
    fun theRowsThatStayedKeepThePageInPlace() {
        fun places(keys: String) =
            keys.withIndex().associate { (index, key) -> key as Any to index }
        class Case(val visible: String, val now: String, val rests: Char?)
        val cases =
            listOf(
                Case("cde", "cabde", 'd'),
                Case("cde", "abcde", 'c'),
                Case("cde", "eabcd", 'c'),
                Case("cde", "abde", 'd'),
                Case("cde", "ab", null),
            )
        for (case in cases) assertEquals(
            case.now,
            case.rests,
            resting(case.visible.toList(), places("abcde"), places(case.now)),
        )
    }

    @Test
    fun aFilterShowsOneListWithoutGroups() {
        val rows =
            listOf(row("a", 3), row("b", 2, true), row("c", 1).copy(archived = true), row("d", 9))
        val cases =
            mapOf(
                MissionFilter.ALL to
                    mapOf(
                        MissionGroup.PINNED to listOf("b"),
                        MissionGroup.MORE to listOf("d", "a"),
                    ),
                MissionFilter.PINNED to mapOf(null to listOf("b")),
                MissionFilter.ARCHIVED to mapOf(null to listOf("c")),
            )
        for ((filter, groups) in cases) {
            assertEquals(groups, rows.sections(filter).names())
            assertEquals(emptyList<MissionSection>(), emptyList<MissionRow>().sections(filter))
        }
    }

    @Test
    fun theSearchLooksPastCaseAccentsAndSpaces() {
        val rows =
            listOf(
                row("Café Öl"),
                row("The new shop"),
                row("Old shop").copy(archived = true),
                row("Shop of a friend").copy(archived = true),
            )
        class Case(val search: String, val archived: Int, vararg val names: String)
        val cases =
            listOf(
                Case("", 2, "Café Öl", "The new shop"),
                Case("  ", 2, "Café Öl", "The new shop"),
                Case("cafe ol", 0, "Café Öl"),
                Case("CAFE\u0301", 0, "Café Öl"),
                Case(" new ", 0, "The new shop"),
                Case("shop", 2, "The new shop"),
                Case("garden", 0),
            )
        for (case in cases) {
            val found = rows.named(case.search)
            assertEquals(
                case.search,
                case.names.toList(),
                found.filterNot { it.archived }.map { it.name },
            )
            assertEquals(case.search, case.archived, found.count { it.archived })
        }
    }

    @Test
    fun aSelectionOffersWhatFitsAllOfIt() {
        val plain = row("a")
        val marked = row("b", pinned = true).copy(unread = true)
        val archived = plain.copy(archived = true)
        val pin = MissionChoice.PIN
        val unpin = MissionChoice.UNPIN
        val read = MissionChoice.READ
        val unread = MissionChoice.UNREAD
        val rename = MissionChoice.RENAME
        val icon = MissionChoice.ICON
        val settings = MissionChoice.SETTINGS
        val archive = MissionChoice.ARCHIVE
        class Case(val rows: List<MissionRow>, vararg val choices: MissionChoice)
        val cases =
            listOf(
                Case(listOf(plain), pin, unread, rename, icon, settings, archive),
                Case(listOf(marked), unpin, read, rename, icon, settings, archive),
                Case(listOf(plain, marked), pin, read, archive),
                Case(listOf(marked, marked.copy(unread = false)), unpin, read, archive),
                Case(listOf(plain, plain), pin, unread, archive),
                Case(listOf(archived), settings, MissionChoice.BRING_BACK),
                Case(listOf(archived, archived), MissionChoice.BRING_BACK),
            )
        for (case in cases) assertEquals(case.choices.toList(), case.rows.choices())
    }

    @Test
    fun aChoiceNeedsTheComputerAndThePinItsChat() {
        val reached = row("a").copy(reachable = true, chat = CHAT)
        val away = reached.copy(reachable = false)
        val silent = reached.copy(chat = null)
        class Case(val rows: List<MissionRow>, val pins: Boolean, val archives: Boolean)
        val cases =
            listOf(
                Case(emptyList(), pins = false, archives = false),
                Case(listOf(reached, reached), pins = true, archives = true),
                Case(listOf(reached, away), pins = false, archives = false),
                Case(listOf(reached, silent), pins = false, archives = true),
            )
        for (case in cases) {
            assertEquals(case.pins, MissionChoice.PIN.able(case.rows))
            assertEquals(case.pins, MissionChoice.UNREAD.able(case.rows))
            assertEquals(case.archives, MissionChoice.ARCHIVE.able(case.rows))
        }
    }

    @Test
    fun aPausedProjectSaysSoInPlaceOfWhatItDoes() {
        val works = "t" to works(SessionState.WORKING, part = "pay")
        val chat = CHAT to works()
        fun shop(mission: EntityData.Mission) = row(SHOP to mission, chat, works)
        assertEquals(listOf("Paused"), shop(mission(pausedAt = 5)).line)
        assertEquals(listOf("1 working"), shop(mission()).line)
        assertEquals(
            listOf("Paused", "Goal reached"),
            shop(mission(reached = true, pausedAt = 5)).line,
        )
        val asks = shop(mission(needsYou = 2, pausedAt = 5))
        assertEquals(2, asks.waits)
        assertTrue(asks.label(now), asks.label(now).startsWith("Shop, 2 for you, paused"))
        val old = shop(mission(pausedAt = 5, archivedAt = 6))
        assertFalse(old.paused)
        assertFalse("Paused" in old.line)
    }
}
