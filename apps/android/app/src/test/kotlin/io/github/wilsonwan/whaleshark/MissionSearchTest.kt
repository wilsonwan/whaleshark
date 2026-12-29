package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.SearchLink
import io.github.wilsonwan.whaleshark.protocol.SessionMission
import io.github.wilsonwan.whaleshark.protocol.SessionSearch
import io.github.wilsonwan.whaleshark.protocol.SessionState.DONE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

private const val DESK = "1f0e2d3c-4b5a-4968-8778-695a4b3c2d1e"
private const val LAMP = "8c3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5"

internal fun missionThread(
    of: String,
    title: String,
    state: MissionThreadState = MissionThreadState.IDLE,
    session: String? = null,
    since: Long = 100,
) = EntityData.MissionThread(of, title, state, since, session, "", "coordinator", null, null, 1)

internal fun EntityData.Session.of(mission: String, part: String? = null) =
    copy(mission = SessionMission(mission, part))

class MissionSearchTest {
    private val folder = "project" to EntityData.Project("storefront", "/storefront", null)

    private fun project(title: String, active: Long = 100, archivedAt: Long? = null) =
        mission(title, archivedAt = archivedAt).copy(session = null, updatedAt = active)

    private fun source(id: String, vararg entities: Pair<String, EntityData>) =
        HomeSource(
            id,
            id,
            MachineIcon.LAPTOP,
            connected,
            snapshot(folder, *entities),
            computer = if (id == "desk") DESK else LAMP,
        )

    private fun index(vararg sources: HomeSource, full: Boolean = true) =
        MissionIndex.of(
            sources.toList(),
            sources.toList().across(),
            if (full) sources.map { it.id }.toSet() else emptySet(),
        )

    private fun index(vararg entities: Pair<String, EntityData>, full: Boolean = true) =
        index(source("desk", *entities), full = full)

    private fun FoundMissions.names() =
        missions.map { it.mission.name } to threads.map { it.thread.name }

    private fun rows(vararg sources: HomeSource) = sources.flatMap { source ->
        source.directory.sessions(all = true).map { HomeRow(source.id, it) }
    }

    @Test
    fun aProjectIsFoundByEveryWordOfItsName() {
        val index = index("a" to project("The new shop of the Café"))
        for ((query, found) in
            listOf(
                "shop" to true,
                "SHOP new" to true,
                "new  shop " to true,
                "cafe" to true,
                "CAFÉ" to true,
                "ho" to true,
                "shops" to false,
                "shop old" to false,
                "" to false,
            )) assertEquals(query, if (found) 1 else 0, index.find(query).missions.size)
    }

    @Test
    fun projectsComeLastActiveFirstAndThenTheArchivedOnes() {
        val index =
            index(
                "a" to project("Shop a", 10).copy(session = "chat"),
                "b" to project("Shop b", 900, archivedAt = 500),
                "c" to project("Shop c", 20),
                "d" to project("Shop d", 600, archivedAt = 600),
                "e" to project("Shop e", 5),
                "g" to project("Shop g", 20),
                "w" to session(DONE, 30).of("e", "t"),
                "chat" to session(DONE, 10).of("a"),
            )
        assertEquals(
            listOf("Shop e", "Shop c", "Shop g", "Shop a", "Shop d", "Shop b"),
            index.find("shop").names().first,
        )
    }

    @Test
    fun aProjectIsFoundByTheBranchAndTheLinksOfItsChat() {
        val search = SessionSearch("shop/plan", listOf(SearchLink(42, "Open the doors")))
        val entities =
            arrayOf(
                "a" to project("Kites").copy(session = "chat"),
                "chat" to session(DONE, title = "The plan").of("a").copy(search = search),
            )
        fun reason(query: String) = index(*entities).find(query).missions.map { it.reason }
        assertEquals(listOf("shop/plan"), reason("shop/plan"))
        assertEquals(listOf("#42 Open the doors"), reason("doors"))
        assertEquals(listOf("#42 Open the doors"), reason("#42"))
        assertEquals(listOf(null), reason("kites"))
        assertEquals(emptyList<String>(), reason("plan the"))
        assertEquals(emptyList<FoundMission>(), index(*entities, full = false).find("42").missions)
    }

    private val search = SessionSearch("fix/window", listOf(SearchLink(7, "Broken glass")))
    private val window =
        arrayOf(
            "a" to project("The new shop"),
            "t" to missionThread("a", "Mend the Fenêtre", session = "s"),
            "s" to session(DONE, title = "Repair panes").of("a", "t").copy(search = search),
        )

    @Test
    fun aThreadIsFoundByWhatIsItsOwn() {
        val index = index(*window)
        for ((query, reason) in
            listOf(
                "fenetre" to null,
                "the mend" to null,
                "repair" to "Repair panes",
                "window" to "fix/window",
                "fix/window" to "fix/window",
                "7" to "#7 Broken glass",
                "#7" to "#7 Broken glass",
                "glass" to "#7 Broken glass",
                "shop mend" to null,
                "shop panes" to "Repair panes",
                "storefront mend" to "storefront",
                "shop storefront glass" to "storefront",
            )) {
            val found = index.find(query).threads.singleOrNull()
            assertNotNull(query, found)
            assertEquals(query, reason, found?.reason)
        }
        for (query in
            listOf("shop", "new shop", "storefront", "shop storefront", "mend door")) assertEquals(
            query,
            emptyList<FoundThread>(),
            index.find(query).threads,
        )
    }

    @Test
    fun aComputerWithoutTheSearchIsSearchedByNamesOnly() {
        val index = index(*window, full = false)
        for ((query, count) in
            listOf("mend" to 1, "repair" to 1, "shop mend" to 1, "glass" to 0, "7" to 0)) {
            assertEquals(query, count, index.find(query).threads.size)
        }
        assertEquals(0, index.find("storefront mend").threads.size)
    }

    @Test
    fun wholeNumbersComeFirstThenTheLastActiveThenTheArchivedAndAtMostTen() {
        val numbered =
            (0L until 12).map { "t$it" to missionThread("a", "Row 7 of $it", since = it) }
        val index =
            index(
                "a" to project("Shop"),
                *numbered.toTypedArray(),
                "x" to missionThread("a", "Number", session = "s", since = 1),
                "y" to
                    missionThread("a", "Row 7 archived", MissionThreadState.ARCHIVED, since = 900),
                "s" to
                    session(DONE, 1)
                        .of("a", "x")
                        .copy(search = SessionSearch(null, listOf(SearchLink(7, "")))),
            )
        val threads = index.find("7").names().second
        assertEquals(listOf("Number", "Row 7 of 11", "Row 7 of 10"), threads.take(3))
        assertEquals(MAX_FOUND_THREADS, threads.size)
        assertEquals(listOf("Row 7 archived"), index.find("archived").names().second)
    }

    @Test
    fun threadsThatHaveNotStartedAndThoseOfAnArchivedProjectAreFound() {
        val index =
            index(
                "a" to project("Shop"),
                "b" to project("Old", archivedAt = 5),
                "t" to missionThread("a", "Paint it", MissionThreadState.SUGGESTED),
                "s" to session(DONE, title = "Paint once").of("b", "u").copy(archivedAt = 7),
            )
        val (first, second) = index.find("paint").threads.map { it.thread }
        assertNull(first.opens)
        assertEquals(MissionThreadState.SUGGESTED, first.state)
        assertNull(first.archivedAt)
        assertEquals("s", second.opens)
        assertNull(second.state)
        assertEquals(7L, second.archivedAt)
    }

    @Test
    fun eachSessionStandsOnceWhereItBelongs() {
        fun row(title: String, created: Long = 0) =
            session(DONE, title = "x $title").copy(created = created)
        val desk =
            source(
                "desk",
                "a" to project("Shop").copy(session = "chat"),
                "t" to missionThread("a", "x thread", session = "now"),
                "chat" to row("chat").of("a"),
                "old-chat" to row("old chat").of("a"),
                "now" to row("now", 1).of("a", "t"),
                "before" to row("before", 5).of("a", "t"),
                "first" to row("first", 1).of("a", "u"),
                "newest" to row("newest", 2).of("a", "u"),
                "sub" to row("sub").copy(parent = "newest"),
                "lost" to row("lost").of("gone", "v"),
                "robot" to row("robot").copy(schedule = "nightly"),
                "nightly" to EntityData.Schedule(true, null, 0, null),
                "mine" to row("mine"),
            )
        val lamp = source("lamp", "away" to row("away").copy(startedBy = "away-from:$DESK:now"))
        val index = index(desk, lamp)
        assertEquals(
            mapOf(
                "before" to "Shop",
                "first" to "Shop",
                "sub" to "Shop",
                "away" to "Shop",
                "lost" to OF_PROJECT,
                "robot" to OF_AUTOMATION,
                "mine" to null,
            ),
            index.others(rows(desk, lamp)).associate { it.row.id to it.row.belongs },
        )
        assertEquals(
            setOf("now", "newest"),
            index.find("x").threads.map { it.thread.opens }.toSet(),
        )
    }

    @Test
    fun aChosenComputerOrFolderLimitsWhatIsFound() {
        val here =
            source(
                "desk",
                "a" to project("Shop here"),
                "t" to missionThread("a", "Shop window", session = "s"),
                "u" to missionThread("a", "Shop sign", MissionThreadState.SUGGESTED),
                "v" to missionThread("a", "Shop floor", session = "other"),
                "s" to session(DONE).of("a", "t"),
                "other" to session(DONE).of("a", "v").copy(project = "elsewhere"),
            )
        val there =
            source(
                "lamp",
                "b" to project("Shop there"),
                "w" to missionThread("b", "Shop door", session = "d"),
                "d" to session(DONE).of("b", "w"),
            )
        val index = index(here, there)
        assertEquals(
            listOf("Shop there") to listOf("Shop door"),
            index.find("shop", HomeFilter("lamp")).names(),
        )
        val folder = ProjectFilter("project", "storefront", mapOf("desk" to "project"))
        assertEquals(
            emptyList<String>() to listOf("Shop window"),
            index.find("shop", HomeFilter(project = folder)).names(),
        )
        assertEquals(4, index.find("shop").threads.size)
    }
}
