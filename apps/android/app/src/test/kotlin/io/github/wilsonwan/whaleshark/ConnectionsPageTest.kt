package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class ConnectionsPageTest : ComputersFixture() {
    private val alpha = entry("a", "alpha")
    private val beta = entry("b", "beta")

    private fun entry(id: String, name: String) =
        MachineEntry(id, name, "sam", listOf(Address("$name.example", 22)))

    private fun file() = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)

    private fun openBoth() {
        file().write(listOf(alpha, beta), alpha, mapOf(alpha.addresses.single() to app.offered))
        val current = shell
        runBlocking { current.load() }
        awaitTag("search")
    }

    @Test
    fun theMenuPlusOffersBothWaysWithoutOpeningTheList() {
        openBoth()
        tap("side-sheet-open")
        tag("open-a").assertDoesNotExist()
        tag("add").assertContentDescriptionEquals("Add a connection").performClick()
        tag("start-add").assertTextEquals("Connect manually")
        tag("start-scan").assertTextContains("Scan a code")
        systemBack()
        tag("home").assertIsDisplayed()
    }

    private fun openConnections() {
        openSettings("connections")
        tag("connections").assertIsDisplayed()
    }

    /** Waits for [name] one frame at a time, and fails on a frame about the connection beta. */
    private fun awaitWithoutBeta(next: SemanticsMatcher) =
        compose.waitUntil(10000) {
            compose.onAllNodesWithText("beta.example", substring = true).assertCountEquals(0)
            compose.onAllNodes(next).fetchSemanticsNodes().isNotEmpty()
        }

    /** Removes the open connection and waits for [next] before its host keys can be forgotten. */
    private fun removeOpenConnection(next: SemanticsMatcher) {
        tap("configure")
        tag("remove").performScrollTo().performClick()
        val hosts = app.engine.knownHosts
        val field = hosts.javaClass.getDeclaredField("lock").apply { isAccessible = true }
        val lock = checkNotNull(field.get(hosts))
        synchronized(lock) {
            tap("confirm")
            awaitWithoutBeta(next)
        }
    }

    private fun assertAlphaIsGone() {
        compose.waitUntil(10000) { runBlocking { shell.pins(alpha) }.isEmpty() }
        assertEquals(listOf(beta), file().read().entries)
        assertEquals(listOf(beta), shell.machines.value!!.map { it.entry })
        assertNull(app.engine.connections.get("a"))
    }

    @Test
    fun removalCountsOnlyUnsentMessagesOnThisComputer() {
        openBoth()
        openConnection("a")
        tap("configure")
        val drafts = app.drafts
        val session = DraftKey("a", "s")
        drafts[DraftKey("b", null)] = Draft("elsewhere")
        tag("remove").performScrollTo().performClick()
        compose.onNodeWithText("unsent", substring = true).assertDoesNotExist()
        drafts[DraftKey("a", null)] = Draft("start")
        compose.onNodeWithText("1 unsent message on this phone.", substring = true).assertExists()
        drafts[session] = Draft("later")
        runBlocking { assertNull(drafts.exchange(session)) }
        drafts[session] = Draft("reply")
        val waiting = UnsentMessage("a", 1, SavedText("waiting", emptyList()))
        drafts.outbox.change(session) {
            listOf(waiting, waiting.copy(key = "b", state = UnsentState.TAKEN))
        }
        compose.onNodeWithText("4 unsent messages on this phone.", substring = true).assertExists()
        val question = Question("Which?", null, emptyList(), false, true)
        drafts.answers.keep(
            AnswerKey("a", "s", "epoch", "questions", 1),
            RequestDetails.Questions(listOf(question, question)),
            List(2) { Response().write("This one", false) },
        )
        drafts[DraftKey("a", "s", "approval")] = Draft("Do this instead")
        compose.onNodeWithText("6 unsent messages on this phone.", substring = true).assertExists()
        tap("confirm")
        assertAlphaIsGone()
    }

    @Test
    fun removingFromTheMenuListKeepsTheTabUnderneath() {
        openBoth()
        tap("place-BOTS")
        openConnection("a")
        removeOpenConnection(hasTestTag("connections"))
        tap("back")
        tag("bots-automations").assertIsDisplayed()
        tag("place-BOTS").assertIsSelected()
        compose.onNodeWithText("Connection settings").assertDoesNotExist()
        assertAlphaIsGone()
    }

    @Test
    fun removingFromTheConnectionsPageReturnsToIt() {
        openBoth()
        openConnections()
        tap("open-a")
        removeOpenConnection(hasTestTag("connections"))
        tag("open-a").assertDoesNotExist()
        tag("open-b").assertIsDisplayed()
        assertAlphaIsGone()
        tap("back")
        tag("settings").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun removingTheLastConnectionClosesItsOpenSession() = runTest {
        openList()
        tap("session-s1")
        tag("conversation").assertIsDisplayed()
        openConnection()
        removeOpenConnection(hasTestTag("start-scan"))
        tag("conversation").assertDoesNotExist()
        compose.onNodeWithText("Connection settings").assertDoesNotExist()
        assertTrue(shell.machines.value!!.isEmpty())
    }

    @Test
    fun aConnectionGoneFromTheSavedListClosesItsPages() {
        openBoth()
        openConnections()
        tap("open-a")
        tap("check-connection")
        file().write(listOf(beta))
        val current = shell
        runBlocking { current.load() }
        awaitWithoutBeta(hasTestTag("connections"))
        compose.onNodeWithText("Connection help").assertDoesNotExist()
        tag("open-b").assertIsDisplayed()
    }

    private fun phones(vararg names: String) = buildJsonObject {
        putJsonArray("phones") {
            for (name in names) addJsonObject {
                put("id", "0".repeat(32))
                put("name", name)
                put("addedAt", JsonNull)
                put("lastConnectedAt", JsonNull)
                put("connected", true)
            }
        }
    }

    @Test
    fun aConnectionNamesThePhonesThatAreConnectedToItsComputer() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = listOf("phones")
        fake.answers("phones.subscribe") { phones("Pixel 11", "Sam's phone") }
        fake.connect()
        supply(fake)
        openSavedMachine()
        openConnection()
        flush()
        tag("connected-phones")
            .assertContentDescriptionEquals("Phones connected now")
            .assertTextEquals("Pixel 11, Sam's phone")
        backgroundScope.launch { fake.emit(Event("phones.changed", phones("Pixel 11"))) }
        flush()
        tag("connected-phones").assertTextEquals("Pixel 11")
        backgroundScope.launch { fake.emit(Event("phones.changed", phones())) }
        flush()
        tag("connected-phones").assertDoesNotExist()
    }

    @Test
    fun theComputerShowsOnlyTheReadingsItHas() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.showUse()
        fake.connect()
        supply(fake)
        openSavedMachine()
        openConnection()
        flush()
        compose.onNodeWithText("Disk almost full").assertExists()
        compose.onNodeWithText("98%").assertExists()
        compose.onNodeWithText("Memory").assertDoesNotExist()
        compose.onNodeWithText("12%").assertExists()
        compose.onNodeWithText("Everything else").assertExists()
        compose.onNodeWithText("12%").performScrollTo().performClick()
        flush()
        tag("conversation").assertExists()
    }

    @Test
    fun theNewSessionPickerUsesTheLastWarningWithoutAskingAgain() = runTest {
        val machines =
            computers(
                "studio" to listOf(FakeMachine.project()),
                "attic" to listOf(FakeMachine.project()),
            ) {
                showUse()
            }
        openConnection("studio")
        settle()
        compose.onNodeWithText("Disk almost full").assertExists()
        systemBack()
        systemBack()
        press("new-session")
        press("choose-connection")
        compose.onNodeWithText("Disk almost full").assertExists()
        assertEquals(
            1,
            machines.values.sumOf { machine ->
                machine.calls.count { it.method == "computer.use" }
            },
        )
    }

    private fun FakeMachine.showUse() {
        features = features + "computer-use"
        answers("computer.use") {
            buildJsonObject {
                put("disk", 98)
                put("lowDisk", true)
                put("lowMemory", false)
                putJsonArray("sessions") {
                    addJsonObject {
                        put("session", "s1")
                        put("processor", 12)
                    }
                }
                putJsonObject("other") { put("processor", 9) }
            }
        }
    }

    @Test
    fun anEarlierServerIsNotAskedForItsPhones() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.connect()
        supply(fake)
        openSavedMachine()
        openConnection()
        flush()
        tag("connection").assertIsDisplayed()
        tag("connected-phones").assertDoesNotExist()
        assertTrue(
            fake.calls.none { it.method == "phones.subscribe" || it.method == "computer.use" }
        )
    }

    @Test
    fun settingsListsEveryConnectionAndBackReturnsStepByStep() {
        openBoth()
        tap("side-sheet-open")
        tap("settings-open")
        tag("settings-connections").assertTextContains("2").performClick()
        awaitTag("fix-a")
        tag("fix-b").assertIsDisplayed()
        assertControls()
        tap("open-b")
        tag("connection").assertIsDisplayed()
        compose.onNodeWithText("sam@beta.example:22").assertIsDisplayed()
        systemBack()
        tag("connections").assertIsDisplayed()
        tap("add")
        tap("start-scan")
        tag("paste").assertIsDisplayed()
        systemBack()
        tap("start-add")
        tag("host0").assertExists()
        tag("paste").assertDoesNotExist()
        systemBack()
        systemBack()
        tag("connections").assertIsDisplayed()
        systemBack()
        tag("settings").assertIsDisplayed()
        systemBack()
        tag("home").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun searchOpensThePageBesideTheSettingsListOnAWideScreen() {
        openBoth()
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        tag("settings-search").performTextInput("ssh connect")
        tap("settings-connections")
        tag("side-sheet").assertDoesNotExist()
        tag("settings").assertIsDisplayed()
        tag("connections").assertIsDisplayed()
        tap("open-a")
        tag("connection").assertIsDisplayed()
        tag("settings-connections").assertIsDisplayed().assertIsSelected()
        compose
            .onNode(hasTestTag("back") and hasAnyAncestor(hasTestTag("connection")))
            .performClick()
        tag("connections").assertIsDisplayed()
    }

    @Test
    fun withoutConnectionsThePageOffersToAddOne() {
        openConnections()
        compose.onNodeWithText("No connections yet.").assertIsDisplayed()
        tap("add")
        tap("start-scan")
        tag("paste").assertIsDisplayed()
    }
}
