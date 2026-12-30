package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.os.Looper
import androidx.activity.compose.setContent
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.util.ReflectionHelpers

private const val ADDRESS = "https://github.com/acme/atlas.git"

class SeveralComputersTest : ComputersFixture() {
    private val atlas =
        FakeMachine.project("a", "Atlas", "/code/atlas", sharedKey = KEY, address = ADDRESS)
    private val notes = FakeMachine.project("n", "notes", "/notes", sharedKey = "folder:notes")

    private fun atlasAt(id: String, trust: String = "ask") =
        FakeMachine.project(id, "Atlas", "/src/atlas", trust, sharedKey = KEY, address = ADDRESS)

    private suspend fun TestScope.tell(fake: FakeMachine, vararg clones: JsonObject) {
        fake.emit(Event(CLONES_CHANGED, clonesOf(*clones)))
        settle()
    }

    private suspend fun TestScope.pinnedOnOffice() {
        computers("laptop" to listOf(atlas), "office" to listOf(notes)) {
            features = features + FOLDER_PINS
            automations()
        }
        compose.runOnIdle { app.reading.setPins(listOf("shared:folder:notes")) }
        settle()
    }

    @Test
    fun aNewProjectWaitsForItsComputer() = runTest {
        val machines =
            computers("laptop" to listOf(atlas), "office" to listOf(notes)) { missions() }
        val laptop = machines.getValue("laptop")
        press("place-MISSIONS")
        press("project-new")
        tag("project-title").performTextInput("New shop")
        tag("project-goal").performTextInput("People can order.")
        tag("project-folder-a").assertExists()
        laptop.drop()
        settle()
        tag("project-send").assertIsNotEnabled()
        compose.onNodeWithText("Not connected").assertExists()
        laptop.connect()
        settle()
        tag("project-title").assertTextContains("New shop")
        tag("project-folder-a").assertExists()
        laptop.drop()
        settle()
        press("project-computer")
        press("project-on-office")
        tag("project-folder-n").assertExists()
        tag("project-goal").assertTextContains("People can order.")
        tag("project-send").assertIsEnabled()
    }

    @Test
    fun theFilesStayForAnotherComputerWhichMayBeTooOldForThem() = runTest {
        val picked = PickedFiles(this@SeveralComputersTest)
        val machines =
            computers(
                "laptop" to listOf(atlas),
                "office" to listOf(notes),
                off = setOf("office"),
            ) {
                missions()
                features = features + MISSION_LIBRARY + MISSION_NAMES
            }
        val office = machines.getValue("office")
        office.features = office.features - MISSION_LIBRARY
        office.connect()
        settle()
        press("place-MISSIONS")
        press("project-new")
        tag("project-title").performTextInput("New shop")
        press("project-context")
        press("project-add-files")
        picked.give(picked.request(), picked.files("plan.md"))
        compose.waitUntil(10_000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("project-file-plan.md").fetchSemanticsNodes().isNotEmpty()
        }
        tag("project-takes-no-files").assertDoesNotExist()
        press("project-computer")
        press("project-on-office")
        tag("project-file-plan.md").assertExists()
        tag("project-takes-no-files").assertExists()
        press("project-send")
        tag("project-form-problem").assertExists()
        tag("project-takes-no-files").assertIsFocused()
        assertTrue(office.params("missions.create").isEmpty())
        press("project-file-out-plan.md")
        tag("project-takes-no-files").assertDoesNotExist()
        tag("project-form-problem").assertDoesNotExist()
        press("project-send")
        assertEquals(1, office.params("missions.create").size)
    }

    @Test
    fun backChecksTheComputerOfANewProject() = runTest {
        computers("laptop" to listOf(atlas), "office" to listOf(notes)) { missions() }
        press("place-MISSIONS")
        press("project-new")
        press("project-computer")
        press("project-on-office")
        press("back")
        compose.onNodeWithText("Discard this new project?").assertExists()
        press("cancel")
        press("project-computer")
        press("project-on-laptop")
        systemBack()
        settle()
        tag("project-form").assertDoesNotExist()
        tag("projects").assertExists()
    }

    @Test
    fun choosingManualKeepsTheShownOrderEvenForFoldersWithoutSessions() = runTest {
        computers("laptop" to listOf(atlas), "office" to listOf(notes)) {
            features = features + FOLDER_ORDER + FOLDER_PINS
        }
        compose.runOnIdle { app.reading.setPins(listOf("project:n")) }
        openSettings("projects")
        fun top(id: String) = tag("project-row-$id").fetchSemanticsNode().positionInRoot.y
        tag("folder-automatic").assertIsSelected()
        assertTrue(top("n") < top("a"))
        press("folder-manual")
        val captured = listOf("project:n\nshared:folder:notes", "project:a\nshared:$KEY")
        assertEquals(captured, app.reading.folderOrder)
        compose.runOnIdle { app.reading.setPins(emptyList()) }
        settle()
        assertTrue(top("n") < top("a"))
        press("folder-automatic")
        assertTrue(top("a") < top("n"))
        press("folder-manual")
        assertTrue(top("n") < top("a"))
        assertEquals(captured, app.reading.folderOrder)
    }

    @Test
    fun theFirstMoveOnOneComputerKeepsHiddenFoldersInTheirPlaces() = runTest {
        computers(
            "laptop" to listOf(atlas, FakeMachine.project("b", "Book")),
            "office" to listOf(FakeMachine.project("c", "Cafe"), FakeMachine.project("d", "Desk")),
        ) {
            features = features + FOLDER_PINS + FOLDER_ORDER
        }
        val pins = listOf("project:d")
        compose.runOnIdle { app.reading.setPins(pins) }
        openSettings("projects")
        press("choose-connection")
        press("connection-laptop")
        press("project-row-b")
        fromMenu("Book", "menu-Move up")
        assertEquals("manual", app.reading.folderOrderMode)
        assertEquals(
            listOf("project:d", "project:b", "project:a\nshared:$KEY", "project:c"),
            app.reading.folderOrder,
        )
        assertEquals(pins, app.reading.pinnedFolders)
    }

    @Test
    fun aNewRemoteUpdatesTheSavedFolderIdentityWithoutAnotherMove() = runTest {
        val local = FakeMachine.project("a", "Atlas", "/code/atlas", sharedKey = "folder:atlas")
        val laptop =
            computers("laptop" to listOf(local, notes)) { features = features + FOLDER_ORDER }
                .getValue("laptop")
        openSettings("projects")
        press("folder-manual")
        val other = "project:n\nshared:folder:notes"
        assertEquals(listOf("project:a\nshared:folder:atlas", other), app.reading.folderOrder)
        laptop.change(atlas)
        settle()
        assertEquals(listOf("project:a\nshared:$KEY", other), app.reading.folderOrder)
    }

    private val order = "sidebar.folderOrder"

    private fun named(vararg names: String) = names.map {
        FakeMachine.project("${it.first().lowercaseChar()}", it, "/work/$it")
    }

    private fun ids(names: String) = names.map { "project:$it" }

    private fun FakeMachine.arranged(names: String, ago: Long) {
        val now = System.currentTimeMillis()
        savedSettings.keep(order, JsonArray(ids(names).map(::JsonPrimitive)), now - ago)
        savedSettings.keep("sidebar.folderOrderMode", JsonPrimitive("manual"), now - 200_000)
    }

    private fun FakeMachine.orders() =
        params("savedSettings.put")
            .flatMap { it.getValue("settings").jsonArray }
            .map { it.jsonObject }
            .filter { it.getValue("name").jsonPrimitive.content == order }

    private fun JsonObject.keys() = getValue("value").jsonArray.map { it.jsonPrimitive.content }

    private fun JsonObject.at() = getValue("stamp").jsonObject.getValue("at").jsonPrimitive.long

    private fun TestScope.waitFor(ready: () -> Boolean) =
        compose.waitUntil(10_000) {
            settle()
            ready()
        }

    private fun TestScope.quiet() {
        shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofSeconds(1))
        settle()
    }

    private fun shownAs(names: String) {
        fun top(id: Char) = tag("project-row-$id").fetchSemanticsNode().positionInRoot.y
        assertEquals(names, names.toList().sortedBy(::top).joinToString(""))
    }

    @Test
    fun aPhoneThatWasAwayShowsANewFolderLastAndTakesTheNewerOrder() = runTest {
        val laptop =
            computers("laptop" to named("Atlas", "Book", "Cafe")) {
                    features = features + FOLDER_ORDER + SavedSettings.FEATURE
                    arranged("abc", 100_000)
                }
                .getValue("laptop")
        waitFor { app.reading.folderOrder == ids("abc") }
        openSettings("projects")
        quiet()
        laptop.drop()
        settle()
        laptop.arranged("ncba", 50_000)
        laptop.change(named("New").single())
        val answer = laptop.hold("savedSettings.subscribe")
        laptop.connect()
        waitFor { compose.onAllNodesWithTag("project-row-n").fetchSemanticsNodes().isNotEmpty() }
        shownAs("abcn")
        assertEquals(ids("abc"), app.reading.folderOrder)
        answer.complete(Unit)
        waitFor { app.reading.folderOrder == ids("ncba") }
        quiet()
        shownAs("ncba")
        assertEquals(emptyList<JsonObject>(), laptop.orders())
    }

    @Test
    fun aCorrectedIdentityLosesToANewerOrderOnAComputerThatConnectsLast() = runTest {
        val all =
            computers(
                "laptop" to named("Atlas", "Book", "Cafe", "New"),
                "office" to emptyList(),
                off = setOf("office"),
            ) {
                features = features + FOLDER_ORDER + SavedSettings.FEATURE
            }
        val laptop = all.getValue("laptop")
        val office = all.getValue("office")
        laptop.drop()
        settle()
        laptop.arranged("abc", 100_000)
        office.arranged("ncba", 50_000)
        laptop.connect()
        waitFor { app.reading.folderOrder == ids("abc") }
        openSettings("projects")
        quiet()
        assertEquals(emptyList<JsonObject>(), laptop.orders())
        laptop.change(atlas)
        settle()
        quiet()
        val corrected = laptop.orders().single()
        assertEquals(listOf("project:a\nshared:$KEY") + ids("bc"), corrected.keys())
        office.connect()
        waitFor { app.reading.folderOrder.first() == "project:n" }
        quiet()
        shownAs("ncba")
        val newer = laptop.orders().last()
        assertTrue(newer.at() > corrected.at() + 40_000)
        assertTrue(office.orders().all { it.at() == newer.at() })
    }

    @Test
    fun aNewFolderSendsNothingUntilAMoveWhichSavesEverythingOnce() = runTest {
        val laptop =
            computers("laptop" to named("Atlas", "Book", "Cafe", "New", "Zoo")) {
                    features = features + FOLDER_ORDER + SavedSettings.FEATURE
                    arranged("cba", 100_000)
                }
                .getValue("laptop")
        waitFor { app.reading.folderOrder == ids("cba") }
        openSettings("projects")
        quiet()
        shownAs("cbanz")
        press("folder-automatic")
        press("folder-manual")
        quiet()
        assertEquals(emptyList<JsonObject>(), laptop.orders())
        press("project-row-z")
        fromMenu("Zoo", "menu-Move up")
        quiet()
        assertEquals(listOf(ids("cbazn")), laptop.orders().map { it.keys() })
    }

    @Test
    fun aJoinedFolderMovesOnceAtItsFirstPositionAndKeepsMissingFolders() = runTest {
        computers("laptop" to listOf(atlas, notes), "office" to listOf(atlasAt("b"))) {
            features = features + FOLDER_ORDER + FOLDER_PINS
        }
        val hidden = "project:away"
        val pins = listOf("project:n")
        compose.runOnIdle {
            app.reading.setPins(pins)
            app.reading.arrangeFolders(listOf("project:b", hidden, "project:n", "project:a"))
        }
        openSettings("projects")
        fun top(id: String) = tag("project-row-$id").fetchSemanticsNode().positionInRoot.y
        assertTrue(top("a") < top("n"))
        tag("project-row-b").assertDoesNotExist()
        press("project-row-a")
        fromMenu("Atlas", "menu-Move down")
        assertEquals(
            listOf("project:n\nshared:folder:notes", hidden, "project:b\nshared:$KEY"),
            app.reading.folderOrder,
        )
        assertEquals(pins, app.reading.pinnedFolders)
        press("back")
        assertTrue(top("n") < top("a"))
    }

    @Test
    fun sessionsFollowTheSharedFolderOrderAcrossComputersAndNewActivity() = runTest {
        fun active(id: String, folder: String) =
            FakeMachine.session(id, folder).sessionData {
                put("unread", true)
                put("title", "Work $id")
            }
        val all =
            computers(
                "laptop" to listOf(atlas, notes, active("s", "a"), active("t", "n")),
                "office" to listOf(atlasAt("b"), active("u", "b")),
            ) {
                features = features + FOLDER_ORDER
            }
        val work = "project:b\nshared:$KEY"
        val book = "project:n\nshared:folder:notes"
        compose.runOnIdle { app.reading.arrangeFolders(listOf(book, work)) }
        settle()
        fun top(id: String) = tag("session-$id").fetchSemanticsNode().positionInRoot.y
        tag("session-folder-shared:$KEY").assertExists()
        assertTrue(top("t") < top("s") && top("t") < top("u"))
        all.getValue("office").change(active("last", "b"))
        settle()
        assertTrue(top("t") < top("last"))
        compose.runOnIdle { app.reading.arrangeFolders(listOf(work, book)) }
        settle()
        assertTrue(top("s") < top("t") && top("u") < top("t"))
        press("search")
        tag("session-folder-shared:$KEY").assertDoesNotExist()
        press("session-search-close")
        compose.runOnIdle { app.reading.automaticFolders() }
        settle()
        tag("session-folder-shared:$KEY").assertDoesNotExist()
        compose.onNodeWithText("Recent").assertExists()
    }

    @Test
    fun joiningTwoPinsKeepsTheEarlierPositionAndUnpinsBothTogether() = runTest {
        val other = FakeMachine.project("m", "notes", "/other/notes", sharedKey = "folder:notes")
        computers("laptop" to listOf(notes, atlas), "office" to listOf(other)) {
            features = features + FOLDER_PINS
        }
        compose.runOnIdle { app.reading.setPins(listOf("project:m", "project:a", "project:n")) }
        openSettings("projects")
        fun top(id: String) = tag("project-row-$id").fetchSemanticsNode().positionInRoot.y
        assertTrue(top("n") < top("a"))
        press("project-row-n")
        fromMenu("notes", "pin-folder")
        assertEquals(listOf("project:a"), app.reading.pinnedFolders)
    }

    @Test
    fun newIssueOffersAPinOnTheSecondComputerFirst() = runTest {
        pinnedOnOffice()
        press("place-FORGE")
        press("forge-ISSUES")
        press("forge-new")
        fun top(id: String) = tag("forge-project-$id").fetchSemanticsNode().positionInRoot.y
        assertTrue(top("n") < top("a"))
    }

    @Test
    fun createWithAgentOffersAPinOnTheSecondComputerFirst() = runTest {
        pinnedOnOffice()
        press("place-AUTOMATIONS")
        press("create-with-agent")
        fun top(id: String) = tag("automation-project-$id").fetchSemanticsNode().positionInRoot.y
        assertTrue(top("n") < top("a"))
    }

    @Test
    fun forgeOffersBothComputersAndOneChoiceForTheSharedRepository() = runTest {
        val machines = computers("laptop" to listOf(atlas), "office" to listOf(notes))
        press("place-FORGE")
        press("forge-filters")
        compose.onAllNodesWithTag("filter-Repositories-acme/widget").assertCountEquals(1)
        press("filter-Computers-laptop")
        press("filter-Computers-office")
        tag("filter-Computers-laptop").assertIsSelected()
        tag("filter-Computers-office").assertIsSelected()
        press("filter-Computers-laptop")
        press("apply-filters")
        press("forge-ISSUES")
        assertTrue(machines.getValue("laptop").params("forge.issues").isEmpty())
        assertEquals(1, machines.getValue("office").params("forge.issues").size)
        press("forge-filters")
        tag("filter-Computers-laptop").assertIsNotSelected()
        tag("filter-Computers-office").assertIsSelected()
    }

    @Test
    fun forgeFiltersPutThePinnedRepositoryOnTheSecondComputerFirst() = runTest {
        val other = "https://github.com/acme/notes.git"
        val pinned =
            FakeMachine.project("n", "notes", "/notes", sharedKey = "folder:notes", address = other)
        computers("laptop" to listOf(atlas), "office" to listOf(pinned)) {
            features = features + FOLDER_PINS
            sends("forge.pullRequests") { ReplyError("forge_failed", "Try again.") }
        }
        press("place-FORGE")
        press("forge-filters")
        fun place(name: String) =
            tag("filter-Repositories-acme/$name").fetchSemanticsNode().positionInRoot.run {
                y * 10_000 + x
            }
        assertTrue(place("atlas") < place("notes"))
        press("cancel-filters")
        compose.runOnIdle { app.reading.setPins(listOf("shared:folder:notes")) }
        settle()
        press("forge-filters")
        assertTrue(place("notes") < place("atlas"))
    }

    @Test
    fun oneProjectIsOneRowThatSaysItsComputersAndEachKeepsItsTrust() = runTest {
        val all =
            computers("laptop" to listOf(atlas, notes), "office" to listOf(atlasAt("b", "trusted")))
        openSettings("projects")
        tag("project-row-a").assertContentDescriptionEquals("Atlas, laptop, office")
        tag("project-row-b").assertDoesNotExist()
        tag("project-row-n").assertContentDescriptionEquals("notes, laptop")
        press("project-row-a")
        compose.onNodeWithText(ADDRESS).assertExists()
        compose.onNodeWithText("/code/atlas", substring = true).assertExists()
        compose.onNodeWithText("/src/atlas", substring = true).assertExists()
        assertControls()
        press("project-on-office")
        compose.onNodeWithText(OWN_SETTINGS_WORDS).assertExists()
        tag("trust-trusted").assertIsSelected()
        press("trust-untrusted")
        assertEquals(
            JsonPrimitive("b"),
            all.getValue("office").params("projects.setTrust").single()["project"],
        )
        assertTrue(all.getValue("laptop").params("projects.setTrust").isEmpty())
        compose.onNodeWithText("$OWN_SETTINGS: Not allowed", substring = true).assertExists()
        compose.onNodeWithText("$OWN_SETTINGS: Ask first", substring = true).assertExists()
    }

    @Test
    fun aNewNameGoesToEveryComputerThatIsConnected() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas),
                "office" to listOf(atlasAt("b")),
                "shelf" to listOf(atlasAt("c")),
            )
        all.getValue("shelf").drop()
        openSettings("projects")
        press("project-row-a")
        fromMenu("Atlas", "rename-project")
        tag("rename").performTextReplacement("Maps")
        press("rename-submit")
        for (name in listOf("laptop", "office")) assertEquals(
            JsonPrimitive("Maps"),
            all.getValue(name).params("projects.rename").single()["name"],
        )
        assertTrue(all.getValue("shelf").params("projects.rename").isEmpty())
        press("back")
        tag("project-row-a").assertContentDescriptionEquals("Maps, laptop, office, shelf")
    }

    @Test
    fun aComputerWithoutItGetsItAndTellsHowFarItIsOrWhyNot() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas),
                "office" to emptyList(),
                "shelf" to emptyList(),
                off = setOf("shelf"),
            )
        val office = all.getValue("office")
        openSettings("projects")
        press("project-row-a")
        press("add-everywhere")
        compose.onNodeWithText("Looking for it…").assertExists()
        compose.onNodeWithText("When it is back").assertExists()
        tag("add-everywhere").assertDoesNotExist()
        assertEquals(JsonPrimitive(ADDRESS), office.params("projects.bring").single()["address"])
        tell(office, cloneOf(ADDRESS, cloneId(2)))
        compose.onNodeWithText("Downloading").assertExists()
        press("back")
        tag("project-row-a")
            .assertContentDescriptionEquals("Atlas, laptop · Coming to office, shelf")
        val failure = "GitHub does not let this computer read it."
        tell(office, cloneOf(ADDRESS, cloneId(2), "failed", code = "denied", message = failure))
        tag("project-row-a")
            .assertContentDescriptionEquals("Atlas, laptop · Coming to shelf, Not added on office")
        compose.onAllNodesWithText(failure).assertCountEquals(0)
        press("project-row-a")
        compose.onNodeWithText(failure).assertExists()
        tap("bring-again")
        settle()
        assertEquals(2, office.params("projects.bring").size)
        office.change(atlasAt("b"))
        settle()
        tag("project-on-office").assertExists()
        all.getValue("shelf").connect()
        settle()
        assertEquals(1, all.getValue("shelf").params("projects.bring").size)
        press("bring-cancel")
        tag("add-on-shelf").assertExists()
    }

    @Test
    fun theFailureIsOnHomeTooUntilItIsDismissed() = runTest {
        val all = computers("laptop" to listOf(atlas), "office" to emptyList())
        val office = all.getValue("office")
        office.failNext("projects.bring", "failed", "No room is left there.")
        app.toBring.bring(listOf("office"), "Atlas", BringWay.Address(ADDRESS))
        settle()
        compose.onNodeWithText("Atlas on office").assertExists()
        compose.onNodeWithText("No room is left there.").assertExists()
        press("bring-dismiss")
        compose.onNodeWithText("Atlas on office").assertDoesNotExist()
        assertTrue(app.toBring.all.value.isEmpty())
    }

    @Test
    fun aComputerOffersTheProjectsOfTheOthers() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas, notes, FakeMachine.project("o", "Old", "/old")),
                "office" to emptyList(),
            )
        openSettings("projects")
        press("choose-connection")
        press("connection-office")
        compose.onNodeWithText("No folders on office yet.").assertExists()
        compose.onNodeWithText("Old").assertDoesNotExist()
        press("offer-all")
        assertEquals(
            setOf(ADDRESS, "notes"),
            all.getValue("office")
                .params("projects.bring")
                .flatMap { it.values }
                .map { it.jsonPrimitive.content }
                .toSet(),
        )
        tag("offer-all").assertDoesNotExist()
    }

    @Test
    fun projectsKnownByNameCanBeKeptApartAndJoinedAgain() = runTest {
        val all =
            computers(
                "laptop" to listOf(notes),
                "office" to
                    listOf(
                        FakeMachine.project("m", "notes", "/home/notes", sharedKey = "folder:notes")
                    ),
            )
        openSettings("projects")
        press("project-row-n")
        fromMenu("notes", "keep-apart")
        for (fake in all.values) assertEquals(
            JsonPrimitive(true),
            fake.params("projects.setApart").single()["apart"],
        )
        press("back")
        tag("project-row-n").assertContentDescriptionEquals("notes, laptop")
        tag("project-row-m").assertContentDescriptionEquals("notes, office")
        press("project-row-m")
        press("menu-notes")
        tag("keep-apart").assertDoesNotExist()
        press("join-again")
        assertEquals(
            JsonPrimitive(false),
            all.getValue("office").params("projects.setApart").last()["apart"],
        )
        assertEquals(1, all.getValue("laptop").params("projects.setApart").size)
    }

    @Test
    fun archivingChecksEveryComputerBeforeChangingAnyFolder() = runTest {
        val all =
            computers("laptop" to listOf(atlas), "office" to listOf(atlasAt("b"))) {
                features = features + FOLDER_ARCHIVE
            }
        val office = all.getValue("office")
        office.drop()
        openSettings("projects")
        press("project-row-a")
        tag("archive-folder").assertIsNotEnabled()
        compose.onNodeWithText("Connect to office.").assertExists()
        office.features = office.features - FOLDER_ARCHIVE
        office.connect()
        settle()
        tag("archive-folder").assertIsNotEnabled()
        compose.onNodeWithText("Update the server on office.").assertExists()
        for (fake in all.values) {
            assertTrue(fake.params("projects.setArchived").isEmpty())
            assertTrue(fake.params("projects.remove").isEmpty())
        }
        office.drop()
        office.features = office.features + FOLDER_ARCHIVE
        office.connect()
        settle()
        press("archive-folder")
        compose.onNodeWithText("Archived").assertExists()
        assertEquals(JsonPrimitive("b"), office.params("projects.setArchived").single()["id"])
    }

    @Test
    fun aJoinedFolderOnlyMovesAfterBothServersAgreeAndARepeatUsesTheirOwnIds() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas, FakeMachine.session("s", "a")),
                "office" to listOf(atlasAt("b")),
            ) {
                features = features + FOLDER_ARCHIVE
            }
        val laptop = all.getValue("laptop")
        val office = all.getValue("office")
        openSettings("projects")
        press("choose-connection")
        press("connection-laptop")
        press("project-row-a")
        office.failNext("projects.setArchived", "failed", "No room.")
        press("archive-folder")
        val message = "Archived on laptop. office — No room."
        compose.onNodeWithText(message).assertExists()
        compose.onNodeWithText("Archived").assertDoesNotExist()
        assertEquals(true, laptop.directory.snapshot.value.project("a")?.archived)
        assertEquals(false, office.directory.snapshot.value.project("b")?.archived)
        val choices =
            joinProjects(all.map { (name, fake) -> name to fake.directory.snapshot.value })
                .forNewSessions()
        assertEquals(listOf("office"), choices.single().places.map { it.machine })
        compose.activityRule.scenario.recreate()
        awaitTag("archive-folder")
        compose.onNodeWithText(message).assertExists()
        press("archive-folder")
        compose.onNodeWithText("Archived").assertExists()
        press("back")
        tag("project-row-a").assertContentDescriptionEquals("Atlas, /code/atlas")
        office.failNext("projects.setArchived", "failed", "Busy.")
        press("restore-folder-a")
        compose.onNodeWithText("Archived").assertDoesNotExist()
        compose.onNodeWithText("Brought back on laptop. office — Busy.").assertExists()
        press("restore-folder-a")
        tag("restore-folder-a").assertDoesNotExist()
        for ((fake, id) in listOf(laptop to "a", office to "b")) {
            assertEquals(
                listOf(true, true, false, false),
                fake.params("projects.setArchived").map {
                    assertEquals(JsonPrimitive(id), it["id"])
                    it.getValue("archived").jsonPrimitive.boolean
                },
            )
            assertEquals(false, fake.directory.snapshot.value.project(id)?.archived)
            assertTrue(fake.params("projects.remove").isEmpty())
        }
        assertEquals("s", laptop.directory.snapshot.value.sessions().single().id)
    }

    @Test
    fun leavingThePageKeepsOnlyItsOwnArchivePending() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas),
                "office" to listOf(atlasAt("b"), notes, FakeMachine.session("s", "n")),
            ) {
                features = features + FOLDER_ARCHIVE
            }
        val office = all.getValue("office")
        val gate = office.stall("projects.setArchived")
        openSettings("projects")
        press("project-row-a")
        press("archive-folder")
        tag("archive-folder").assertIsNotEnabled()
        app.watch.tap(Opening(NoticeDestination("office", "s")))
        settle()
        awaitTag("conversation")
        compose.onNodeWithContentDescription("Menu").performClick()
        press("menu-Details")
        compose.onNode(hasText("notes") and hasClickAction()).performClick()
        settle()
        tag("archive-folder").assertIsEnabled()
        gate.complete(Unit)
        settle()
        tag("archive-folder").assertTextEquals("Archive folder")
        assertEquals(true, office.directory.snapshot.value.project("b")?.archived)
        assertEquals(false, office.directory.snapshot.value.project("n")?.archived)
    }

    @Test
    fun aDifferentCheckoutUsesTheLocalIdOfTheJoinedFolder() = runTest {
        fun checkout(name: String) =
            FakeMachine.project("c", name, "/other/atlas", sharedKey = KEY, address = ADDRESS)
        val all =
            computers(
                "laptop" to listOf(atlas),
                "office" to listOf(atlasAt("b"), checkout("Second")),
            ) {
                features = features + FOLDER_ARCHIVE
            }
        val office = all.getValue("office")
        openSettings("projects")
        press("project-row-a")
        office.change(checkout("Another"))
        settle()
        press("archive-folder")
        assertEquals(JsonPrimitive("c"), office.params("projects.setArchived").single()["id"])
        assertEquals(false, office.directory.snapshot.value.project("b")?.archived)
    }

    @Test
    fun aRepositoryComesToTheTickedComputersAndTheTicksStay() = runTest {
        val all =
            computers(
                "laptop" to listOf(notes),
                "office" to emptyList(),
                "shelf" to emptyList(),
                off = setOf("shelf"),
            )
        openSettings("projects")
        press("add-project")
        tag("also-on-office").assertIsOn()
        tag("also-on-shelf").assertIsOff()
        press("also-on-shelf")
        tag("find").performTextReplacement(ADDRESS)
        settle()
        press("repository-acme/atlas")
        assertEquals(1, all.getValue("laptop").params("projects.clone").size)
        assertEquals(1, all.getValue("office").params("projects.bring").size)
        assertEquals(
            setOf("office", "shelf"),
            app.toBring.all.value.map { it.machine }.toSet(),
        )
        assertTrue(app.toBring.isAlsoOn("shelf", connected = false))
        tell(all.getValue("laptop"), cloneOf(ADDRESS, cloneId(1)))
        compose.onNodeWithText("When it is back").assertExists()
    }

    @Test
    fun aFolderOfARepositoryComesToTheOthersOnceItsAddressIsKnown() = runTest {
        val all = computers("laptop" to listOf(notes), "office" to emptyList())
        val laptop = all.getValue("laptop")
        laptop.folders[null] =
            folderResult(
                "/home",
                null,
                buildJsonObject {
                    put("name", "atlas")
                    put("git", true)
                    put("link", false)
                    put("readable", true)
                },
            )
        laptop.folders["/home/atlas"] = folderResult("/home/atlas")
        laptop.publishProjects = false
        openSettings("projects")
        press("add-project")
        press("look-elsewhere")
        tag("also-on").assertDoesNotExist()
        press("folder-0")
        tag("also-on-office").assertIsOn()
        press("folder-add")
        assertTrue(all.getValue("office").params("projects.bring").isEmpty())
        val id = checkNotNull(laptop.added)
        laptop.change(
            FakeMachine.project(id, "atlas", "/home/atlas", sharedKey = KEY, address = ADDRESS)
        )
        settle()
        assertEquals(
            JsonPrimitive(ADDRESS),
            all.getValue("office").params("projects.bring").single()["address"],
        )
    }

    @Test
    fun theFilterOfTheSessionListShowsAProjectFromAllItsComputers() = runTest {
        computers(
            "laptop" to
                listOf(atlas, notes, FakeMachine.session("s", "a"), FakeMachine.session("t", "n")),
            "office" to listOf(atlasAt("b"), FakeMachine.session("u", "b")),
        )
        tap("search")
        tag("project-a").assertContentDescriptionEquals("Atlas, on laptop, office")
        tag("project-b").assertDoesNotExist()
        tag("project-a").performScrollTo().performClick()
        tap("session-search-close")
        settle()
        tag("session-s").assertExists()
        tag("session-u").assertExists()
        tag("session-t").assertDoesNotExist()
    }

    @Test
    fun aSharedFolderFilterIncludesAComputerThatConnectsLater() = runTest {
        val all =
            computers(
                "laptop" to
                    listOf(
                        atlas,
                        notes,
                        FakeMachine.session("s", "a"),
                        FakeMachine.session("t", "n"),
                    ),
                "office" to listOf(atlasAt("b"), FakeMachine.session("u", "b")),
                off = setOf("office"),
            )
        press("search")
        tag("project-a")
            .assertContentDescriptionEquals("Atlas, on laptop")
            .performScrollTo()
            .performClick()
        press("session-search-close")
        tag("session-t").assertDoesNotExist()
        all.getValue("office").connect()
        settle()
        tag("session-s").assertExists()
        tag("session-u").assertExists()
        tag("session-t").assertDoesNotExist()
        press("search")
        tag("project-a")
            .assertContentDescriptionEquals("Atlas, on laptop, office")
            .assertIsSelected()
    }

    @Test
    fun aSharedFolderFilterLeavesOutSeparateCopiesAndOtherComputersWhenScoped() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas, FakeMachine.session("s", "a")),
                "office" to listOf(atlasAt("b"), FakeMachine.session("u", "b")),
                off = setOf("office"),
            )
        filterBy("filter-laptop", "project-a")
        val office = all.getValue("office")
        office.connect()
        settle()
        tag("session-u").assertDoesNotExist()
        assertNull(shell.machines.value!!.single { it.entry.id == "office" }.project.value)
        filterBy("filter-all", "project-a")
        tag("session-u").assertExists()
        office.change(
            FakeMachine.project("b", "Atlas", "/src/atlas", sharedKey = KEY, apart = true)
        )
        settle()
        tag("session-s").assertExists()
        tag("session-u").assertDoesNotExist()
    }

    @Test
    fun aCachedFolderKeepsItsFilterWhenItsSharedKeyArrives() = runTest {
        shell.lists.write(
            "laptop",
            snapshot(
                    "a" to EntityData.Project("Atlas", "/code/atlas", null, sharedKey = KEY),
                    "s" to session(SessionState.IDLE).copy(project = "a"),
                )
                .forTheList(),
        )
        val all =
            computers(
                "laptop" to listOf(atlas, FakeMachine.session("s", "a")),
                "office" to
                    listOf(
                        atlasAt("b"),
                        FakeMachine.session("u", "b"),
                        notes,
                        FakeMachine.session("t", "n"),
                    ),
                off = setOf("laptop"),
            )
        filterBy("project-a")
        tag("session-u").assertDoesNotExist()
        all.getValue("laptop").connect()
        settle()
        tag("session-t").assertDoesNotExist()
        tag("session-u").assertExists()
        tag("session-s").assertExists()
        press("search")
        tag("project-a").assertIsSelected()
    }

    @Test
    fun aFolderFilterWaitsForItsReplacementConnection() = runTest {
        computers(
            "laptop" to listOf(atlas, FakeMachine.session("s", "a")),
            "office" to listOf(notes, FakeMachine.session("t", "n")),
        )
        filterBy("project-a")
        press("session-s")
        val replacement = FakeMachine(backgroundScope, listOf(atlas, FakeMachine.session("s", "a")))
        supply(replacement)
        val entries =
            shell.machines.value!!.map {
                if (it.entry.id == "laptop")
                    it.entry.copy(addresses = listOf(Address("new.example", 22)))
                else it.entry
            }
        shell.lists.drop("laptop")
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(entries)
        shell.load()
        settle()
        press("back")
        tag("session-t").assertDoesNotExist()
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Atlas")
        replacement.connect()
        settle()
        tag("session-s").assertExists()
        tag("session-t").assertDoesNotExist()
    }

    @Test
    fun aRestoredSharedFolderKeepsBothCopiesWhenTheSecondComputerReturnsFirst() = runTest {
        val laptop = listOf(atlas, FakeMachine.session("s", "a"))
        val office =
            listOf(
                atlasAt("b"),
                FakeMachine.session("u", "b"),
                notes,
                FakeMachine.session("t", "n"),
            )
        val online = computers("laptop" to laptop, "office" to office)
        filterBy("project-a")
        val offline =
            mapOf(
                "laptop" to FakeMachine(backgroundScope, laptop),
                "office" to FakeMachine(backgroundScope, office),
            )
        val machines = shell.machines
        val restored =
            machines.value!!.map { machine ->
                val id = machine.entry.id
                val project = MutableStateFlow<String?>(null)
                val sessions =
                    MachineSessions(
                        offline.getValue(id),
                        id,
                        backgroundScope,
                        project,
                        StandardTestDispatcher(testScheduler),
                    )
                val cached = online.getValue(id).directory.snapshot.value.forTheList()
                sessions.last = KeptList(id, shell.lists, cached)
                machine.copy(project = project, sessions = sessions)
            }
        compose.activity.lifecycle.addObserver(
            LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_DESTROY) machines.value = restored
            }
        )
        compose.activityRule.scenario.recreate()
        settle()
        tag("session-s").assertExists()
        tag("session-t").assertDoesNotExist()
        tag("session-u").assertExists()
        filterBy("project-a")
        offline.getValue("office").connect()
        settle()
        tag("session-u").assertExists()
        tag("session-s").assertExists()
        tag("session-t").assertDoesNotExist()
        press("search")
        tag("project-b").assertIsSelected()
    }

    @Test
    fun aSharedFilterWaitsForAnUnknownCopyAfterTheLastKnownCopyIsRemoved() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas, notes, FakeMachine.session("t", "n")),
                "office" to listOf(atlasAt("b"), FakeMachine.session("u", "b")),
                off = setOf("office"),
            )
        filterBy("project-a")
        all.getValue("laptop").removeProject("a")
        settle()
        tag("session-t").assertDoesNotExist()
        tag("chip-project").assertExists()
        all.getValue("office").connect()
        settle()
        tag("session-u").assertExists()
        tag("session-t").assertDoesNotExist()
    }

    @Test
    fun aFolderKeepsItsFilterWhenAnotherFolderTakesTheSameName() = runTest {
        val all =
            computers(
                "laptop" to listOf(notes, FakeMachine.session("s", "n")),
                "office" to listOf(atlas, FakeMachine.session("t", "a")),
                off = setOf("office"),
            )
        filterBy("project-n")
        val laptop = all.getValue("laptop")
        laptop.change(FakeMachine.project("m", "notes", "/other/notes"))
        laptop.change(FakeMachine.project("n", "notes", "/notes"))
        laptop.change(FakeMachine.session("u", "m"))
        settle()
        tag("session-s").assertExists()
        tag("session-u").assertDoesNotExist()
        all.getValue("office").connect()
        settle()
        tag("session-s").assertExists()
        tag("session-u").assertDoesNotExist()
        tag("session-t").assertDoesNotExist()
    }

    /**
     * Starts the app anew once it has stored what it keeps, with the last list of each computer.
     * The computers have the entities given here when they connect.
     */
    private suspend fun TestScope.afterRestart(
        vararg projects: Pair<String, List<JsonObject>>,
        work: suspend (Map<String, FakeMachine>) -> Unit,
    ) {
        settle()
        val previous = app
        previous.shownOnly.load()
        for (machine in previous.shell.machines.value!!) {
            val list = machine.sessions!!.link.directory.snapshot.value
            if (list.cursor != null) previous.shell.lists.write(machine.entry.id, list.forTheList())
        }
        val fakes = answering(*projects)
        val fresh = ScriptedApp()
        fresh.restartWith(previous)
        fun use(app: ScriptedApp) {
            ReflectionHelpers.setField(Activity::class.java, compose.activity, "mApplication", app)
            compose.runOnUiThread {
                compose.activity.setContent {
                    WhalesharkTheme { WindowLayers { ShellScreen(app.shell) } }
                }
            }
        }
        try {
            compose.waitUntil(10000) {
                shadowOf(Looper.getMainLooper()).idle()
                fresh.shell.machines.value != null
            }
            use(fresh)
            settle()
            work(fakes)
        } finally {
            use(previous)
            fresh.onTerminate()
        }
    }

    private suspend fun TestScope.connect(fake: FakeMachine) {
        fake.connect()
        settle()
    }

    private fun TestScope.showOnly(option: String) {
        press("session-filters")
        press("show-$option")
    }

    private fun TestScope.assertSearchSays(vararg chosen: String) {
        press("search")
        tag("filter-all").assertIsNotSelected()
        for (chip in chosen) tag(chip).assertIsSelected()
        press("session-search-close")
    }

    private val site = FakeMachine.project("w", "site", "/code/site")
    private val onLaptop =
        "laptop" to
            listOf(atlas, site, FakeMachine.session("s", "a"), FakeMachine.session("t", "w"))
    private val onOffice = "office" to listOf(atlasAt("b"), FakeMachine.session("u", "b"))

    @Test
    fun theFilterOutlivesTheAppWhileItsComputersAreAway() = runTest {
        computers(onLaptop, onOffice)
        showOnly("folder-shared:$KEY")
        showOnly("computer-laptop")
        tag("chip-project").assertExists()
        afterRestart(onLaptop, onOffice) { all ->
            fun assertLimited() {
                tag("session-filters").assertContentDescriptionEquals("Filters on")
                tag("chip-connection").assertContentDescriptionEquals("Remove filter: laptop")
                tag("chip-project").assertContentDescriptionEquals("Remove filter: Atlas")
                tag("session-s").assertExists()
                tag("session-t").assertDoesNotExist()
                tag("session-u").assertDoesNotExist()
                assertSearchSays("filter-laptop", "project-a")
                val laptop = shell.machines.value!!.single { it.entry.id == "laptop" }
                assertEquals("a", laptop.project.value)
            }
            assertLimited()
            connect(all.getValue("office"))
            assertLimited()
            connect(all.getValue("laptop"))
            assertLimited()
            showOnly("all-computers")
            tag("session-u").assertExists()
            tag("session-t").assertDoesNotExist()
        }
    }

    @Test
    fun changingComputersOfflineKeepsTheSharedFolder() = runTest {
        val office = "office" to (onOffice.second + notes + FakeMachine.session("v", "n"))
        computers(onLaptop, office)
        showOnly("folder-shared:$KEY")
        showOnly("computer-laptop")
        afterRestart(onLaptop, office) {
            showOnly("computer-office")
            tag("chip-project").assertContentDescriptionEquals("Remove filter: Atlas")
            tag("session-s").assertDoesNotExist()
            tag("session-u").assertExists()
            tag("session-v").assertDoesNotExist()
            assertSearchSays("filter-office", "project-b")
            showOnly("computer-laptop")
            tag("session-s").assertExists()
            tag("session-t").assertDoesNotExist()
        }
    }

    @Test
    fun foldersKeptApartStaySeparateWhenThePhoneRestartsOffline() = runTest {
        val laptop = "laptop" to listOf(notes, FakeMachine.session("s", "n"))
        val other = FakeMachine.project("m", "notes", "/home/notes", sharedKey = "folder:notes")
        val office = "office" to listOf(other, FakeMachine.session("u", "m"))
        computers(laptop, office)
        filterBy("filter-laptop", "project-n")
        assertEquals(mapOf("laptop" to "n", "office" to "m"), app.shownOnly.filter.project?.places)
        openSettings("projects")
        press("project-row-n")
        fromMenu("notes", "keep-apart")
        assertEquals(mapOf("laptop" to "n"), app.shownOnly.filter.project?.places)
        afterRestart(laptop, office) {
            showOnly("all-computers")
            tag("session-s").assertExists()
            tag("session-u").assertDoesNotExist()
            press("session-filters")
            tag("show-folder-laptop/n").assertIsSelected()
            tag("show-folder-office/m").assertIsNotSelected()
        }
    }

    @Test
    fun aFolderOnSeveralComputersIsShownFromEachAfterARestart() = runTest {
        computers(onLaptop, onOffice)
        showOnly("folder-shared:$KEY")
        afterRestart(onLaptop, onOffice) { all ->
            for (name in listOf(null, "office", "laptop")) {
                name?.let { connect(all.getValue(it)) }
                tag("chip-project").assertExists()
                tag("session-s").assertExists()
                tag("session-u").assertExists()
                tag("session-t").assertDoesNotExist()
                press("session-filters")
                tag("show-folder-shared:$KEY")
                    .assertIsSelected()
                    .assertTextEquals("Atlas", "laptop, office")
                tag("show-folder-laptop/a").assertDoesNotExist()
                tag("show-folder-office/b").assertDoesNotExist()
                press("show-folder-shared:$KEY")
                press("search")
                tag("filter-all").assertIsNotSelected()
                tag(if (name == "office") "project-b" else "project-a")
                    .assertContentDescriptionEquals("Atlas, on laptop, office")
                    .assertIsSelected()
                tag(if (name == "office") "project-a" else "project-b").assertDoesNotExist()
                press("session-search-close")
            }
        }
    }

    @Test
    fun foldersWithTheSameNameStillShowTheirPathsOffline() = runTest {
        val laptop =
            "laptop" to
                listOf(
                    FakeMachine.project("work", "notes", "/work/notes"),
                    FakeMachine.project("old", "notes", "/old/notes"),
                    FakeMachine.session("s", "work"),
                    FakeMachine.session("t", "old"),
                )
        computers(laptop)
        afterRestart(laptop) {
            press("session-filters")
            tag("show-folder-laptop/work").assertTextEquals("notes", "/work/notes")
            tag("show-folder-laptop/old").assertTextEquals("notes", "/old/notes").performClick()
            tag("session-s").assertDoesNotExist()
            tag("session-t").assertExists()
        }
    }

    @Test
    fun aFolderRenamedWhileTheAppWasClosedShowsItsNewName() = runTest {
        computers(onLaptop, onOffice)
        showOnly("folder-laptop/w")
        val renamed = FakeMachine.project("w", "shop", "/code/site")
        val laptop = "laptop" to listOf(atlas, renamed, FakeMachine.session("t", "w"))
        afterRestart(laptop, onOffice) { all ->
            tag("chip-project").assertContentDescriptionEquals("Remove filter: site")
            connect(all.getValue("laptop"))
            tag("chip-project").assertContentDescriptionEquals("Remove filter: shop")
            tag("session-t").assertExists()
            tag("session-u").assertDoesNotExist()
            assertEquals("shop", app.shownOnly.filter.project?.name)
        }
    }

    @Test
    fun aFolderThatIsGoneFreesTheListOnceItsComputerConnects() = runTest {
        computers(onLaptop, onOffice)
        showOnly("folder-laptop/w")
        val laptop = "laptop" to listOf(atlas, FakeMachine.session("s", "a"))
        afterRestart(laptop, onOffice) { all ->
            connect(all.getValue("office"))
            tag("chip-project").assertExists()
            tag("session-u").assertDoesNotExist()
            connect(all.getValue("laptop"))
            tag("chip-project").assertDoesNotExist()
            tag("session-u").assertExists()
            tag("session-s").assertExists()
        }
    }

    private suspend fun TestScope.removeConnection(name: String) {
        val left = shell.machines.value!!.map { it.entry }.filter { it.id != name }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(left)
        shell.load()
        settle()
    }

    @Test
    fun aFolderChosenAfterItsComputerKeepsItsOtherPlace() = runTest {
        computers(onLaptop, onOffice)
        filterBy("filter-office", "project-b")
        val both = mapOf("laptop" to "a", "office" to "b")
        assertEquals(both, app.shownOnly.filter.project?.places)
        press("chip-project")
        showOnly("folder-shared:$KEY")
        assertEquals(both, app.shownOnly.filter.project?.places)
        removeConnection("office")
        tag("chip-connection").assertDoesNotExist()
        tag("chip-project").assertExists()
        tag("session-s").assertExists()
        tag("session-t").assertDoesNotExist()
        assertEquals(mapOf("laptop" to "a"), app.shownOnly.filter.project?.places)
    }

    @Test
    fun aRemovedConnectionGoesOutOfTheFilter() = runTest {
        computers(onLaptop, onOffice, "shelf" to listOf(notes, FakeMachine.session("v", "n")))
        showOnly("folder-shared:$KEY")
        showOnly("computer-office")
        removeConnection("office")
        tag("chip-connection").assertDoesNotExist()
        tag("chip-project").assertExists()
        tag("session-s").assertExists()
        tag("session-v").assertDoesNotExist()
        removeConnection("laptop")
        tag("chip-project").assertDoesNotExist()
        tag("session-v").assertExists()
        assertEquals(HomeFilter(), app.shownOnly.filter)
    }

    @Test
    fun aChipThatWasTakenAwayStaysAwayAfterTheNextStart() = runTest {
        computers(onLaptop, onOffice)
        showOnly("computer-laptop")
        showOnly("folder-laptop/w")
        afterRestart(onLaptop, onOffice) {
            press("chip-connection")
            tag("chip-project").assertDoesNotExist()
            afterRestart(onLaptop, onOffice) {
                tag("chip-connection").assertDoesNotExist()
                tag("chip-project").assertDoesNotExist()
                tag("session-filters").assertContentDescriptionEquals("Filters")
                for (id in listOf("s", "t", "u")) tag("session-$id").assertExists()
            }
        }
    }

    private companion object {
        const val KEY = "github.com/acme/atlas"
    }
}
