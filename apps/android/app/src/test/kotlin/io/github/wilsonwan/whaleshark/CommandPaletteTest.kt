package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.PaletteTarget.Command
import io.github.wilsonwan.whaleshark.PaletteTarget.Setting
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.SessionState.DONE
import org.junit.Assert.*
import org.junit.Test

class CommandPaletteTest {
    private fun source(id: String, vararg items: Pair<String, EntityData>) =
        HomeSource(id, id, MachineIcon.LAPTOP, connected, snapshot(*items))

    private fun index(vararg sources: HomeSource, keywords: SettingsKeywords = SettingsKeywords()) =
        CommandPalette(sources.toList(), Place.entries, sources.firstOrNull()?.id, keywords)

    private fun CommandPalette.targets(query: String) = find(query).map { it.target }

    @Test
    fun exactThenPrefixThenOtherTitleThenSettingKeyword() {
        val palette =
            index(
                source(
                    "desk",
                    "old" to session(DONE, 1, title = "Thème"),
                    "new" to session(DONE, 3, title = "Fix theme"),
                    "later" to session(DONE, 2, title = "Theme preview").copy(snoozedUntil = 9000),
                )
            )
        assertEquals(
            listOf("Thème", "Theme preview", "Fix theme", "Appearance"),
            palette.find("  THÉME  ").map { it.name },
        )
        assertEquals(
            listOf(PaletteTarget.Session(SessionAt("desk", "later")), Setting("appearance")),
            palette.targets("PREV    ème"),
        )
        assertTrue(palette.find("theme xyzzy").isEmpty())
        val initial = palette.find("  ")
        assertEquals(Command.START, initial.first().target)
        assertEquals(
            listOf("Fix theme", "Theme preview", "Thème"),
            initial.takeLast(3).map { it.name },
        )
    }

    @Test
    fun oneQueryCanReachAllFourKindsAndTiesKeepTheirOrder() {
        val folder = EntityData.Project("Usage", "/work/reports", null)
        val row = session(DONE, title = "Usage")
        val palette =
            index(
                source("desk", "project" to folder, "s" to row),
                source("barn", "project" to folder.copy(path = "/books"), "s" to row),
            )
        val hits = palette.find("usa")
        assertEquals(
            listOf(
                "tab/USAGE",
                "folder/desk/project",
                "folder/barn/project",
                "session/desk/s",
                "session/barn/s",
            ),
            hits.map { it.target.key },
        )
        assertEquals(5, hits.map { it.detail }.distinct().size)
        assertEquals(hits.map { it.target.key }, palette.targets("USA").map { it.key })
        assertEquals("folder/desk/project", palette.targets("reports sag").single().key)
        val mixed =
            index(
                source(
                    "desk",
                    "project" to folder.copy(name = "New plans"),
                    "s" to row.copy(title = "New map"),
                )
            )
        val targets = mixed.targets("new")
        assertEquals(1, targets.count { it == Setting("new-sessions") })
        assertTrue(Command.START in targets)
        assertTrue(targets.any { it is PaletteTarget.Session })
        assertTrue(targets.any { it is PaletteTarget.Folder })
    }

    @Test
    fun bothPathsLeadToOneJoinedFolderAndTheSyntheticFolderIsAbsent() {
        val folder = EntityData.Project("Café", "/plans", null, sharedKey = "folder:cafe")
        val other = folder.copy(name = "Depot", path = "/tmp/shop")
        val palette =
            index(
                source("desk", "a" to folder, NO_FOLDER to folder.copy(withoutFolder = true)),
                source("barn", "b" to other),
            )
        val target = palette.targets("cafe").single() as PaletteTarget.Folder
        for (query in listOf("/plan", "DEP", "/shop")) assertSame(
            target,
            palette.targets(query).single(),
        )
        assertEquals("shared:folder:cafe", target.folder.id)
        assertEquals("a", target.folder.on("desk")?.id)
        assertEquals("b", target.folder.on("barn")?.id)
    }

    @Test
    fun commandAliasesAndSettingsUseTheSameDestinationOnce() {
        val palette = index(source("desk"))
        for ((query, target) in
            listOf(
                "start a session" to Command.START,
                "new folder" to Command.ADD_FOLDER,
                "pair computer" to Command.ADD_CONNECTION,
                "preferences" to Command.SETTINGS,
                "manage connections" to Setting("connections"),
                "manage folders" to Setting("projects"),
                "manage agents" to Setting("agents"),
                "restore" to Setting("archived"),
                "vocab" to Setting("word-list"),
                "missions" to PaletteTarget.Tab(Place.MISSIONS),
                "recurr" to PaletteTarget.Tab(Place.AUTOMATIONS),
                "limits" to PaletteTarget.Tab(Place.USAGE),
                "issues" to PaletteTarget.Tab(Place.FORGE),
                "webhook" to PaletteTarget.Tab(Place.BOTS),
            )) assertEquals(query, 1, palette.targets(query).count { it == target })
        val supported = index(source("desk"), keywords = SettingsKeywords(true, true))
        for (query in listOf("title instructions", "wait for the end")) {
            assertFalse(Setting("new-sessions") in palette.targets(query))
            assertTrue(Setting("new-sessions") in supported.targets(query))
        }
    }

    @Test
    fun offlineResultsExplainWhatCannotOpenWithoutHidingLocalSettings() {
        val away =
            source("desk", "s" to session(DONE, title = "Map")).copy(state = MachineState.Idle)
        val palette = index(away)
        assertNotNull(palette.find("map").single().unavailable)
        for (target in
            listOf(Command.START, Command.ADD_FOLDER, Setting("archived"))) assertNotNull(
            palette.find("").single { it.target == target }.unavailable
        )
        assertNull(palette.find("theme").single().unavailable)
        assertNull(palette.find("pair computer").single().unavailable)
        val limited = CommandPalette(listOf(away), listOf(Place.SESSIONS), null, SettingsKeywords())
        assertTrue(limited.find("forge").isEmpty())
    }

    @Test
    fun theProjectAndNamedThreadAlsoMatchTheirSessionTitles() {
        val palette =
            index(
                source(
                    "desk",
                    "m" to mission("Market").copy(session = "chat"),
                    "chat" to session(DONE, title = "Coordinate").of("m"),
                    "t" to missionThread("m", "Grocery", session = "worker"),
                    "worker" to session(DONE, title = "Shopping").of("m", "t"),
                )
            )
        for (query in listOf("market", "coordinate")) assertEquals(
            "session/desk/chat",
            palette.targets(query).single().key,
        )
        for (query in listOf("grocery", "shopping")) assertEquals(
            "session/desk/worker",
            palette.targets(query).single().key,
        )
    }
}
