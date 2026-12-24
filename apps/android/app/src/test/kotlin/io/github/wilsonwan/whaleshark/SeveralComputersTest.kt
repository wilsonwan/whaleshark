package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val ADDRESS = "https://github.com/acme/atlas.git"

class SeveralComputersTest : ShellFixture() {
    private val atlas =
        FakeMachine.project("a", "Atlas", "/code/atlas", sharedKey = KEY, address = ADDRESS)
    private val notes = FakeMachine.project("n", "notes", "/notes", sharedKey = "folder:notes")

    private fun atlasAt(id: String, trust: String = "ask") =
        FakeMachine.project(id, "Atlas", "/src/atlas", trust, sharedKey = KEY, address = ADDRESS)

    /** The computers by their names, each connected unless it is named in [off]. */
    private suspend fun TestScope.computers(
        vararg projects: Pair<String, List<JsonObject>>,
        off: Set<String> = emptySet(),
    ): Map<String, FakeMachine> {
        val fakes =
            projects.toMap().mapValues { (_, entities) ->
                FakeMachine(backgroundScope, entities).apply {
                    features = listOf(SHARED_PROJECTS, GITHUB_REPOSITORIES, NEW_FOLDER)
                    folders[null] = folderResult()
                    answers("clones.subscribe") { clonesOf() }
                    answers("clones.cancel") { buildJsonObject {} }
                    answers("projects.repositories") {
                        buildJsonObject { putJsonArray("projects") {} }
                    }
                    answers("forge.repositories") {
                        buildJsonObject {
                            putJsonArray("repositories") {}
                            put("next", null as String?)
                            put("complete", true)
                        }
                    }
                    answers("projects.clone") { buildJsonObject { put("clone", cloneId(1)) } }
                    answers("projects.bring") { buildJsonObject { put("clone", cloneId(2)) } }
                }
            }
        app.sessions = { connection, project ->
            MachineSessions(
                fakes.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                machineId = connection.entry.id,
                drafts = app.drafts,
                clock = testScheduler.timeSource,
                toBring = app.toBring,
            )
        }
        for ((name, fake) in fakes) if (name !in off) fake.connect()
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                fakes.keys.map { MachineEntry(it, it, "sam", listOf(Address("$it.example", 22))) }
            )
        shell.load()
        settle()
        return fakes
    }

    private fun TestScope.settle() =
        repeat(3) {
            testScheduler.runCurrent()
            compose.waitForIdle()
        }

    private fun TestScope.press(name: String) {
        tap(name)
        settle()
    }

    private fun TestScope.fromMenu(name: String, entry: String) {
        press("menu-$name")
        press(entry)
    }

    private suspend fun TestScope.tell(fake: FakeMachine, vararg clones: JsonObject) {
        fake.emit(Event(CLONES_CHANGED, clonesOf(*clones)))
        settle()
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
        compose.onNodeWithText("/code/atlas").assertExists()
        compose.onNodeWithText("/src/atlas").assertExists()
        assertControls()
        press("project-on-office")
        tag("trust-trusted").assertIsSelected()
        press("trust-untrusted")
        assertEquals(
            JsonPrimitive("b"),
            all.getValue("office").params("projects.setTrust").single()["project"],
        )
        assertTrue(all.getValue("laptop").params("projects.setTrust").isEmpty())
        compose.onNodeWithText("Not trusted").assertExists()
        compose.onNodeWithText("Asks about trust").assertExists()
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
        compose.onNodeWithText("No projects on office yet.").assertExists()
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
    fun removingAsksFromWhichComputersAndLeavesTheOthers() = runTest {
        val all =
            computers(
                "laptop" to listOf(atlas, FakeMachine.session("s", "a")),
                "office" to listOf(atlasAt("b")),
                "shelf" to listOf(atlasAt("c")),
            )
        val laptop = all.getValue("laptop")
        val office = all.getValue("office")
        openSettings("projects")
        press("project-row-a")
        fromMenu("Atlas", "remove-project")
        for (name in all.keys) tag("remove-from-$name").assertIsOff()
        tag("remove-project-confirm").assertIsNotEnabled()
        press("remove-from-laptop")
        press("remove-from-office")
        compose.onNodeWithText("1 session will be deleted, archived ones included").assertExists()
        office.failNext("projects.remove", "failed", "It is in use.")
        press("remove-project-confirm")
        compose.onNodeWithText("It is in use.").assertExists()
        assertTrue(laptop.params("projects.remove").isEmpty())
        compose.activityRule.scenario.recreate()
        awaitTag("remove-from-laptop")
        tag("remove-from-laptop").assertIsOn()
        press("remove-project-confirm")
        assertEquals(1, laptop.params("projects.remove").size)
        assertEquals(2, office.params("projects.remove").size)
        assertTrue(all.getValue("shelf").params("projects.remove").isEmpty())
        tag("remove-project-dialog").assertDoesNotExist()
        tag("project-row-c").assertContentDescriptionEquals("Atlas, shelf")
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
        press("project-github")
        tag("also-on-office").assertIsOn()
        tag("also-on-shelf").assertIsOff()
        press("also-on-shelf")
        tag("repository").performTextReplacement(ADDRESS)
        settle()
        press("repository-offered")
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
        press("project-existing")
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

    private companion object {
        const val KEY = "github.com/acme/atlas"
    }
}
