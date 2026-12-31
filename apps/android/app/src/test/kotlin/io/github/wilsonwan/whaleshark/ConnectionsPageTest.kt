package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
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
    @Config(qualifiers = "w320dp-h640dp")
    fun theSelectedComputerShowsEveryPairingAndRemovesOnlyTheChosenOne() = runTest {
        val computers =
            computers(
                "office" to listOf(FakeMachine.project()),
                "loft" to listOf(FakeMachine.project()),
            ) {
                features = listOf(Phones.FEATURE, Phones.SIGN_OUT)
                answers("phones.subscribe") { pairedDevices() }
            }
        val office = computers.getValue("office")
        office.answers("phones.remove") {
            office.answers("phones.subscribe") { pairedDevices(withLost = false) }
            buildJsonObject { put("keyElsewhere", true) }
        }
        openConnection("office")
        settle()
        tag("paired-devices").assertTextEquals("Devices on office")
        tag("paired-$current").assertTextContains("This device", substring = true)
        tag("last-$current").assertTextEquals("Now")
        tag("last-$lost").assertTextEquals("3d ago")
        tag("last-$desk").assertTextEquals("Never connected")
        tag("last-$noKey").assertTextEquals("Never connected")
        tag("last-$otherKeyless").assertTextEquals("Never connected")
        tag("connected-phones").assertTextEquals("Same, By hand")
        pressDevice("paired-$current")
        tag("remove-pairing-$current").assertDoesNotExist()
        pressDevice("paired-$desk")
        compose.onNodeWithText("Use Remove everywhere", substring = true).assertExists()
        tag("remove-pairing-$desk").assertDoesNotExist()
        pressDevice("paired-hand-1")
        compose.onNodeWithText("Manage this access separately", substring = true).assertExists()
        tag("remove-pairing-hand-1").assertDoesNotExist()
        pressDevice("paired-$lost")
        compose.onNodeWithText("Added 4d ago").assertExists()
        pressDevice("remove-pairing-$lost")
        compose.onNodeWithText("Remove Same from office?", substring = true).assertExists()
        press("cancel")
        assertTrue(office.calls.none { it.method == "phones.remove" })
        pressDevice("remove-pairing-$lost")
        press("confirm")
        assertEquals(
            buildJsonObject { put("id", lost) },
            office.calls.single { it.method == "phones.remove" }.params,
        )
        assertTrue(computers.getValue("loft").calls.none { it.method == "phones.remove" })
        tag("paired-$lost").assertDoesNotExist()
        tag("paired-$current").assertExists()
        tag("devices-result").assertTextContains("office", substring = true)
        tag("devices-result").assertTextContains("key also has access by hand", substring = true)
        assertEquals(2, office.calls.count { it.method == "phones.subscribe" })
    }

    private val current = "1".repeat(32)
    private val lost = "2".repeat(32)
    private val desk = "3".repeat(32)
    private val noKey = "4".repeat(32)
    private val otherKeyless = "5".repeat(32)

    private fun pairedDevices(
        withLost: Boolean = true,
        caller: String? = current,
        signedOut: Boolean = false,
    ) = buildJsonObject {
        val now = System.currentTimeMillis()
        val day = 86_400_000L
        if (caller != null) put("currentId", caller)
        putJsonArray("phones") {
            for (id in listOf(current, lost, desk, noKey, otherKeyless)) {
                if (id == lost && !withLost || signedOut && id != current && id != desk) continue
                addJsonObject {
                    put("id", id)
                    put("name", if (id == desk) "Laptop" else "Same")
                    put("connected", id == (caller ?: current))
                    if (id == lost) {
                        put("addedAt", now - 4 * day)
                        put("lastConnectedAt", now - 3 * day)
                    } else {
                        put("addedAt", JsonNull)
                        put("lastConnectedAt", JsonNull)
                    }
                    if (id != noKey && id != otherKeyless && (caller != null || id != current))
                        put("key", id + "AAAAAAAAAAA=")
                    if (id == desk) {
                        put("device", "computer")
                        put("byHub", true)
                    }
                }
            }
        }
        putJsonArray("byHand") {
            addJsonObject {
                put("id", 1)
                put("name", "By hand")
            }
        }
    }

    private fun TestScope.pressDevice(name: String) {
        tag(name).performScrollTo().performClick()
        settle()
    }

    private suspend fun TestScope.devicePage(old: Boolean = false): FakeMachine {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = if (old) listOf(Phones.FEATURE) else listOf(Phones.FEATURE, Phones.SIGN_OUT)
        fake.answers("phones.subscribe") { pairedDevices(caller = if (old) null else current) }
        fake.answers("phones.signOutOthers") {
            fake.answers("phones.subscribe") { pairedDevices(signedOut = true) }
            buildJsonObject {
                put("removed", 3)
                put("keyElsewhere", true)
                put("keptByHub", 1)
            }
        }
        fake.connect()
        supply(fake)
        openSavedMachine()
        openConnection()
        settle()
        return fake
    }

    @Test
    fun theLatestListIdentifiesTheCallerEvenWhenTheFirstReplyIsLate() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = listOf(Phones.FEATURE, Phones.SIGN_OUT)
        fake.answers("phones.subscribe") { pairedDevices() }
        val gate = fake.hold("phones.subscribe")
        fake.connect()
        supply(fake)
        openSavedMachine()
        openConnection()
        settle()
        compose.onNodeWithText("Reading devices…").assertExists()
        backgroundScope.launch { fake.emit(Event("phones.changed", pairedDevices(caller = lost))) }
        settle()
        gate.complete(Unit)
        settle()
        tag("paired-$lost").assertTextContains("This device", substring = true)
        tag("last-$lost").assertTextEquals("Now")
        pressDevice("paired-$lost")
        tag("remove-pairing-$lost").assertDoesNotExist()
        backgroundScope.launch { fake.emit(Event("phones.changed", phones())) }
        settle()
        compose.onNodeWithText("No pairings on office.").assertExists()
        tag("paired-$lost").assertDoesNotExist()
        assertTrue(fake.calls.none { it.method == "phones.remove" })
    }

    @Test
    fun cancelPreservesAccessAndSignOutRunsOnceAndShowsExceptions() = runTest {
        val fake = devicePage()
        val gate = fake.hold("phones.signOutOthers")
        tag("sign-out-others").assertTextEquals("Sign out other devices on office")
        pressDevice("sign-out-others")
        compose.onNodeWithText("Sign out other devices on office?", substring = true).assertExists()
        compose.onNodeWithText("stays open", substring = true).assertExists()
        compose.onNodeWithText("need to pair again", substring = true).assertExists()
        compose.onNodeWithText("codes will stop working", substring = true).assertExists()
        compose.onNodeWithText("through a hub may remain", substring = true).assertExists()
        press("cancel")
        assertTrue(fake.calls.none { it.method == "phones.signOutOthers" })
        tag("paired-$lost").assertExists()
        pressDevice("sign-out-others")
        press("confirm")
        tag("sign-out-others").assertIsNotEnabled()
        assertEquals(
            JsonObject(emptyMap()),
            fake.calls.single { it.method == "phones.signOutOthers" }.params,
        )
        gate.complete(Unit)
        settle()
        tag("sign-out-others").assertIsEnabled()
        tag("paired-$lost").assertDoesNotExist()
        tag("paired-$noKey").assertDoesNotExist()
        tag("paired-$otherKeyless").assertDoesNotExist()
        tag("paired-$current").assertExists()
        tag("paired-$desk").assertExists()
        tag("paired-hand-1").assertExists()
        tag("devices-result").assertTextContains("office · Removed 3 pairings", substring = true)
        tag("devices-result")
            .assertTextContains("hub still grants access to 1 device", substring = true)
        tag("devices-result").assertTextContains("Remove everywhere", substring = true)
        tag("devices-result").assertTextContains("key also has access by hand", substring = true)
        tag("devices-retry").assertDoesNotExist()
    }

    @Test
    fun aFailedKeyChangeIsNotReplayedWhenTheComputerConnectsAgain() = runTest {
        val fake = devicePage()
        fake.failNext("phones.signOutOthers", "not_allowed", "The file is read-only.")
        pressDevice("sign-out-others")
        press("confirm")
        tag("devices-result").assertTextContains("office · Access may remain.", substring = true)
        tag("devices-result").assertTextContains("read-only", substring = true)
        fake.drop()
        settle()
        tag("devices-retry").assertIsNotEnabled()
        tag("paired-$lost").assertDoesNotExist()
        compose.onNodeWithText("Cannot reach office.", substring = true).assertExists()
        fake.connect()
        settle()
        assertEquals(1, fake.calls.count { it.method == "phones.signOutOthers" })
        pressDevice("devices-retry")
        assertEquals(2, fake.calls.count { it.method == "phones.signOutOthers" })
        tag("devices-retry").assertDoesNotExist()
        tag("devices-result").assertTextContains("Removed 3 pairings", substring = true)
    }

    @Test
    fun anOldServerShowsTheListWithoutGuessingWhoIsHereOrRemovingEveryone() = runTest {
        val fake = devicePage(old = true)
        tag("paired-$current").assertTextEquals("Same")
        tag("last-$lost").assertTextEquals("3d ago")
        pressDevice("paired-$current")
        tag("remove-pairing-$current").assertDoesNotExist()
        pressDevice("paired-$otherKeyless")
        tag("remove-pairing-$otherKeyless").assertExists()
        tag("sign-out-others").assertIsNotEnabled()
        compose.onNodeWithText("Update the server to sign out other devices.").assertExists()
        assertTrue(
            fake.calls.none { it.method == "phones.signOutOthers" || it.method == "phones.remove" }
        )
    }

    @Test
    fun losingAccessLeavesTheComputerSavedAndOffersAFreshCode() = runTest {
        val fake = devicePage()
        fake.disconnect(
            MachineState.NeedsPerson(NeedsPersonReason.KeyNotKnown, pairingEnded = true)
        )
        settle()
        tag("refusal").assertTextEquals("Access to office through this pairing has ended.")
        tag("connection").assertExists()
        pressDevice("pair-again")
        tag("paste").assertExists()
        assertTrue(fake.calls.none { it.method == "phones.remove" })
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
        assertTrue(fake.calls.none { it.method == "computer.processes" })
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

    @Test
    fun processesPauseWithThePageAndOnlyConfirmationStopsTheSelectedProgram() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.showUse()
        fake.features = fake.features + "computer-processes"
        var running = true
        var otherUse = 1
        var sampledAt = 0
        fake.answers("computer.processes") {
            sampledAt += 1000
            buildJsonObject {
                put("sampledAt", sampledAt)
                putJsonArray("processes") {
                    if (running)
                        addJsonObject {
                            put("session", "s1")
                            put("id", "7-1")
                            put("name", "builder")
                            put("pid", 7)
                            put("kind", "child")
                            put("processor", 115)
                            put("bytes", 2000000)
                            put("stopToken", "ticket")
                        }
                    addJsonObject {
                        put("session", "s2")
                        put("id", "8-1")
                        put("name", "compiler")
                        put("pid", 8)
                        put("kind", "agent")
                        put("processor", otherUse)
                    }
                }
            }
        }
        fake.answers("computer.stopProcess") {
            running = false
            buildJsonObject {}
        }
        fake.connect()
        supply(fake)
        openSavedMachine()
        openConnection()
        settle()
        fun reads() = fake.calls.count { it.method == "computer.processes" }
        val scenario = compose.activityRule.scenario
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.STARTED)
        settle()
        val paused = reads()
        compose.mainClock.advanceTimeBy(2000)
        settle()
        assertEquals(paused, reads())
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        settle()
        assertTrue(reads() > paused)
        fun top(id: String) = tag("process-$id").getUnclippedBoundsInRoot().top
        pressDevice("process-7-1")
        assertTrue(top("7-1") < top("8-1"))
        otherUse = 180
        compose.mainClock.advanceTimeBy(1100)
        settle()
        assertTrue(top("8-1") < top("7-1"))
        compose.onNodeWithText("PID 7 · child").assertExists()
        pressDevice("interrupt-7-1")
        tag("cancel-process").assertExists()
        dialogBack()
        settle()
        tag("cancel-process").assertDoesNotExist()
        assertTrue(fake.calls.none { it.method == "computer.stopProcess" })
        pressDevice("force-7-1")
        compose.onNodeWithText("lose unfinished work", substring = true).assertExists()
        tag("confirm-process").performClick()
        settle()
        val request = fake.calls.single { it.method == "computer.stopProcess" }.params.jsonObject
        assertEquals(JsonPrimitive("force"), request["action"])
        assertEquals(JsonPrimitive("s1"), request["session"])
        assertEquals(JsonPrimitive("ticket"), request["stopToken"])
        compose.onNodeWithText("builder stopped.").assertExists()
        tag("process-7-1").assertDoesNotExist()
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
