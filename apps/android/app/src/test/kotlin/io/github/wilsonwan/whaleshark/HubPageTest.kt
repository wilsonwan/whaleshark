package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.hub.JoinProblem
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubLink
import io.github.wilsonwan.whaleshark.protocol.HubMcp
import io.github.wilsonwan.whaleshark.protocol.HubMember
import io.github.wilsonwan.whaleshark.protocol.HubState
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

private const val OFFICE = "11111111-1111-4111-8111-111111111111"
private const val KILN = "22222222-2222-4222-8222-222222222222"
private const val LAMP = "33333333-3333-4333-8333-333333333333"
private const val DESK = "44444444-4444-4444-8444-444444444444"
private const val OLD = "55555555-5555-4555-8555-555555555555"

private fun link(state: String, message: String? = null) =
    HubLink("key", state, null, message, null)

private fun state(
    hub: String? = OFFICE,
    link: HubLink? = null,
    members: List<HubMember>? = null,
    removed: List<NamedComputer> = emptyList(),
    stays: String? = null,
    closed: String? = null,
) = HubState(hub, stays, closed, link, members, null, removed)

class HubPageTest : ComputersFixture() {
    private var hub: String? = null
    private var members = 0
    private var before = emptyList<String>()
    private var reach = emptyList<String>()

    private fun state() = buildJsonObject {
        put("hub", hub)
        put("stays", "sleeps")
        if (hub == OFFICE)
            putJsonArray("members") {
                repeat(members) {
                    addJsonObject {
                        put("computer", KILN)
                        put("name", "kiln")
                        put("key", "A".repeat(43) + "=")
                        put("addedAt", 1)
                        put("lastAt", JsonNull)
                    }
                }
            }
        putJsonArray("removed") {}
        if (reach.isNotEmpty() || hub == OFFICE)
            putJsonObject("reach") {
                put("on", reach.isNotEmpty())
                putJsonArray("computers") { reach.forEach { add(it) } }
            }
        if (before.isNotEmpty()) putJsonArray("mcpBefore") { before.forEach { add(it) } }
    }

    private fun machine(name: String, id: String) = buildJsonObject {
        put("id", "server")
        put("seq", 5)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            put("hostName", name)
            put("icon", "")
            put("serverId", id)
        }
    }

    private suspend fun TestScope.open(
        vararg features: String = arrayOf(Hub.FEATURE),
        empty: Boolean = false,
    ): FakeMachine {
        val machine = machine("office", OFFICE)
        val fake =
            FakeMachine(
                backgroundScope,
                listOfNotNull(
                    FakeMachine.project(),
                    FakeMachine.session("s1").takeUnless { empty },
                    machine,
                ),
            )
        fake.features += features
        fake.answers("hub.subscribe") { state() }
        fake.answers("hub.remove") { JsonObject(emptyMap()) }
        openList(fake, empty)
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shell.machines.value?.single()?.serverId == OFFICE
        }
        flush()
        return fake
    }

    private suspend fun TestScope.hears(fake: FakeMachine, id: String?) {
        hub = id
        fake.emit(Event(Hub.CHANGED, state()))
        flush()
    }

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun TestScope.awaitDevice(check: () -> Boolean) {
        compose.waitUntil(15000) {
            flush()
            check()
        }
    }

    @Test
    fun turningOffTheHubWaitsForTheChoiceOfWhichDevicesToKeep() = runTest {
        val key = shell.testDeviceKey()
        val server = HubDeviceServer(OFFICE, KILN, key)
        val fake = open(Hub.FEATURE, Hub.DEVICES)
        server.install(fake)
        fake.answers("hub.switchDevices") { params ->
            buildJsonObject {
                put("done", "keep" in params)
                putJsonArray("affected") {
                    addJsonObject {
                        put("key", key)
                        put("name", "Pixel")
                        put("connected", true)
                    }
                }
            }
        }
        compose.runOnIdle { app.hub.choice.choose(OFFICE) }
        hears(fake, OFFICE)
        awaitDevice { app.hub.devices?.status != null }
        openSettings("hub")
        switch("hub-off").performClick()
        tap("confirm")
        awaitDevice {
            compose.onAllNodesWithTag("hub-keep-$key").fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals(OFFICE, app.shared[Settings.hub])
        tap("confirm")
        awaitDevice { app.shared[Settings.hub] == null }
        assertEquals(
            listOf(
                Hub.switchDevices(OFFICE, false).params,
                Hub.switchDevices(OFFICE, false, listOf(key)).params,
            ),
            fake.calls.filter { it.method == "hub.switchDevices" }.map { it.params },
        )
    }

    @Test
    fun onlyTheJoinedComputerChangesItsSwitchAndItPreviewsWhatItWouldDrop() = runTest {
        val key = shell.testDeviceKey()
        val server = HubDeviceServer(OFFICE, KILN, key)
        server.on = false
        val fakes =
            computers(
                "office" to listOf(machine("office", OFFICE)),
                "barge" to listOf(machine("barge", KILN)),
                off = setOf("office", "barge"),
            )
        val office = fakes.getValue("office")
        val barge = fakes.getValue("barge")
        server.install(office)
        office.features += listOf(Hub.FEATURE, Hub.DEVICES)
        barge.features += Hub.FEATURE
        barge.answers("hub.subscribe") {
            buildJsonObject {
                put("hub", OFFICE)
                putJsonArray("removed") {}
                putJsonObject("link") {
                    put("key", key)
                    put("state", "reached")
                }
            }
        }
        var enabled = false
        barge.answers("hub.devices") {
            buildJsonObject {
                put("enabledFor", OFFICE.takeIf { enabled })
                putJsonArray("affected") {}
                putJsonArray("computers") {}
            }
        }
        barge.answers("hub.switchDevices") { params ->
            val on = params.getValue("on").jsonPrimitive.boolean
            val done = on || "keep" in params
            if (done) enabled = on
            buildJsonObject {
                put("done", done)
                putJsonArray("affected") {
                    if (!on)
                        addJsonObject {
                            put("key", key)
                            put("name", "Pixel")
                            put("connected", true)
                        }
                }
            }
        }
        office.connect()
        barge.connect()
        compose.runOnIdle { app.hub.choice.choose(OFFICE) }
        awaitDevice {
            app.hub.devices?.status != null && KILN in app.hub.computers.picture.value.states
        }
        openSettings("hub")
        val row = "hub-devices-$KILN"
        tag(row).assertDoesNotExist()
        assertFalse(barge.calls.any { it.method == "hub.devices" })
        barge.features += Hub.DEVICES
        barge.restart()
        awaitDevice { compose.onAllNodesWithTag(row).fetchSemanticsNodes().isNotEmpty() }
        switch(row).assertIsOff().assertTextContains("Whoever controls the hub", substring = true)
        tag(row).performClick()
        awaitDevice { enabled }
        settle()
        switch(row).assertIsOn().performClick()
        awaitDevice {
            compose.onAllNodesWithTag("hub-keep-$key").fetchSemanticsNodes().isNotEmpty()
        }
        tag("hub-keep-$key").assertIsOn().assertTextContains("Pixel (this phone)")
        tap("cancel")
        assertTrue(enabled)
        office.drop()
        awaitDevice { app.hub.devices == null }
        switch("hub-off").performClick()
        tap("confirm")
        awaitDevice {
            compose.onAllNodesWithTag("hub-keep-$key").fetchSemanticsNodes().isNotEmpty()
        }
        tag("hub-keep-$key").assertIsOn()
        tap("cancel")
        assertEquals(OFFICE, app.shared[Settings.hub])
        assertTrue(enabled)
        office.connect()
        awaitDevice { compose.onAllNodesWithTag(row).fetchSemanticsNodes().isNotEmpty() }
        switch(row).performClick()
        awaitDevice {
            compose.onAllNodesWithTag("hub-keep-$key").fetchSemanticsNodes().isNotEmpty()
        }
        tap("hub-keep-$key")
        text("This app will lose this connection").assertExists()
        tap("confirm")
        awaitDevice { !enabled }
        val calls = barge.calls.filter { it.method == "hub.switchDevices" }
        assertEquals(Hub.switchDevices(OFFICE, true).params, calls.first().params)
        assertEquals(Hub.switchDevices(OFFICE, false, emptyList()).params, calls.last().params)
        assertFalse(office.calls.any { it.method == "hub.switchDevices" })
        office.answers("hub.remove") { buildJsonObject {} }
        switch("hub-remove-$KILN").performClick()
        tap("confirm")
        awaitDevice {
            compose.onAllNodesWithTag("hub-keep-$key").fetchSemanticsNodes().isNotEmpty()
        }
        assertFalse(office.calls.any { it.method == "hub.remove" })
        tap("confirm")
        awaitDevice { office.calls.any { it.method == "hub.remove" } }
        assertEquals(
            Hub.switchDevices(OFFICE, false, listOf(key)).params,
            barge.calls.last { it.method == "hub.switchDevices" }.params,
        )
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp", fontScale = 2f)
    fun approvalAndRemovalEachNeedOneAnswerAndNameThisPhone() = runTest {
        val key = shell.testDeviceKey()
        val server = HubDeviceServer(OFFICE, KILN, key)
        val fake = open(Hub.FEATURE, Hub.DEVICES, Phones.FEATURE)
        server.install(fake)
        compose.runOnIdle { app.hub.choice.choose(OFFICE) }
        members = 1
        hears(fake, OFFICE)
        openSettings("hub")
        val row = "hub-device-$key"
        awaitDevice { compose.onAllNodesWithTag(row).fetchSemanticsNodes().isNotEmpty() }
        assertControls()
        switch("hub-device-help").performClick()
        text("An approved device can let others in too.").assertExists()
        switch(row).assertTextContains("Pixel (this phone)").assertTextContains(LET_ALL)
        tag("hub-devices-$KILN").assertDoesNotExist()
        tag(row).performClick()
        text("office and kiln").assertExists()
        tag("confirm").assertIsDisplayed()
        tap("cancel")
        assertFalse(server.approved)
        tag(row).performClick()
        tap("confirm")
        awaitDevice { app.hub.devices?.status?.list?.devices?.size == 1 }
        val call = fake.calls.single { it.method == "hub.approveDevice" }
        assertEquals(Hub.approveDevice(key, "Pixel", "phone", app.shared.app).params, call.params)
        switch(row).assertTextContains("Remove everywhere").performClick()
        text("This app will lose its connections").assertExists()
        tag("confirm").assertIsDisplayed()
        tap("cancel")
        assertFalse(server.removed)
        tag(row).performClick()
        tap("confirm")
        awaitDevice { app.hub.devices?.status?.list?.removed?.get(key) == 2L }
        assertEquals(
            Hub.removeDevice(key).params,
            fake.calls.single { it.method == "hub.removeDevice" }.params,
        )
        text("Still to do on kiln").assertExists()
        server.applied = 2
        awaitDevice { app.hub.devices?.status?.computers?.single()?.applied == 2L }
        text("Still to do").assertDoesNotExist()
    }

    @Test
    fun waitingDevicesKeepTheComputerKindAndAreListedOnceByKey() {
        val key = Access.random()
        val other = Access.random()
        val phones =
            Phones.subscribe.result(
                buildJsonObject {
                    putJsonArray("phones") {
                        addJsonObject {
                            put("name", "Desk")
                            put("device", "computer")
                            put("key", key)
                            put("connected", false)
                        }
                    }
                    putJsonArray("byHand") {
                        for ((index, value) in listOf(key, other, null).withIndex()) addJsonObject {
                            put("id", index)
                            put("name", "Tablet")
                            if (value != null) put("key", value)
                        }
                    }
                }
            )
        val empty = Hub.DeviceList(OFFICE, 0, emptyList(), emptyMap())
        val tablet = HubDevice(other, "Tablet", "phone")
        assertEquals(listOf(HubDevice(key, "Desk", "computer"), tablet), phones.waiting(empty))
        val desk = Hub.Device(key, "Desk", "computer", "00000000000a", 1)
        assertEquals(listOf(tablet), phones.waiting(empty.copy(devices = listOf(desk))))
        assertEquals("Tablet", tablet.label(key))
    }

    @Test
    fun onlySwitchedOnComputersCountAndAHandwrittenKeySurvivesConfirmation() {
        val server = HubDeviceServer(OFFICE, KILN, Access.random())
        val member = HubMember(KILN, "barge", server.key, null)
        val picture = HubPicture(mapOf(OFFICE to state(members = listOf(member))))
        fun status() = Hub.devices().method.result(server.status())
        server.removed = true
        for (on in listOf(false, null)) {
            server.on = on
            assertEquals(listOf("office"), status().reached("office", picture))
            assertTrue(status().progress(picture).isEmpty())
        }
        server.on = true
        server.applied = 1
        assertEquals(listOf("office", "barge"), status().reached("office", picture))
        assertEquals(listOf("Still to do on barge"), status().progress(picture))
        server.applied = 2
        server.elsewhere = true
        assertTrue(status().progress(picture).single().contains("by hand"))
    }

    @Test
    fun aPersonWithOneComputerChoosesItAndTurnsItOffAgain() = runTest {
        val fake = open()
        openSettings("hub")
        assertControls()
        tag("hub-choose-m")
            .assertIsEnabled()
            .assertTextContains("Likely to sleep", substring = true)
        tag("hub-off").assertDoesNotExist()
        tag("hub-choose-m").performScrollTo().performClick()
        flush()
        assertEquals(OFFICE, app.shared[Settings.hub])
        assertEquals(OFFICE, app.hub.choice.state.value.used)
        members = 1
        hears(fake, OFFICE)
        text("office is the hub").assertExists()
        text("Devices of the hub").assertDoesNotExist()
        text("Let in the devices of the hub").assertDoesNotExist()
        assertFalse(fake.calls.any { it.method == "hub.devices" })
        tag("hub-notifications").assertExists()
        text("Joined").assertExists()
        assertControls()
        tag("hub-remove-$KILN").performScrollTo().performClick()
        tap("confirm")
        flush()
        assertEquals(1, fake.calls.count { it.method == "hub.remove" })
        tag("hub-stay").performScrollTo().performClick()
        assertFalse(app.hub.choice.state.value.stay)
        tag("hub-notifications").assertDoesNotExist()
        tag("hub-off").performScrollTo().performClick()
        tap("confirm")
        flush()
        assertNull(app.shared[Settings.hub])
        tag("hub-left").assertTextContains("office", substring = true)
        hears(fake, null)
        tag("hub-left").assertTextContains("kiln: the earlier hub", substring = true)
        compose.runOnIdle { app.shared[Settings.hub] = OFFICE }
        flush()
        tag("hub-left").assertDoesNotExist()
    }

    @Test
    fun anEarlierHubWithoutANameIsCalledThat() = runTest {
        open()
        compose.runOnIdle { app.shared[Settings.hub] = KILN }
        flush()
        openSettings("hub")
        tag("hub-choose-m").performScrollTo().performClick()
        flush()
        tag("hub-left").assertTextContains("An earlier hub: the earlier hub", substring = true)
    }

    private fun switch(name: String) = tag(name).performScrollTo()

    @Test
    fun oneSwitchReachesTheComputersAndOneOfThemCanBeLeftOut() = runTest {
        val fake = open(Hub.FEATURE, Hub.REACH)
        fake.answers("hub.reach") { JsonObject(emptyMap()) }
        compose.runOnIdle { app.hub.choice.choose(OFFICE) }
        members = 1
        hears(fake, OFFICE)
        openSettings("hub")
        switch("hub-reach").assertIsOff()
        text("The SSH server of each computer can then be reached from the hub").assertExists()
        tag("hub-reach-$KILN").assertDoesNotExist()
        switch("hub-reach").performClick()
        flush()
        assertEquals(true, app.shared[Settings.hubReach])
        switch("hub-reach-$KILN")
            .assertIsOn()
            .assertTextContains("Not on the hub now", substring = true)
        reach = listOf(KILN)
        hears(fake, OFFICE)
        switch("hub-reach-$KILN").assertTextContains("Can be reached through the hub")
        assertTrue(app.engine.hubWays.leadsTo(KILN))
        assertControls()
        switch("hub-reach-$KILN").performClick()
        flush()
        tag("confirm").assertDoesNotExist()
        switch("hub-reach-$KILN").assertIsOff().assertTextContains("Left out")
        assertFalse(app.engine.hubWays.leadsTo(KILN))
        switch("hub-reach").performClick()
        flush()
        tag("confirm").assertDoesNotExist()
        switch("hub-reach").assertIsOff()
        tag("hub-reach-$KILN").assertDoesNotExist()
    }

    @Test
    fun aSwitchOnAnotherDeviceIsConfirmedHereAndAnOldHubSaysToUpdateIt() = runTest {
        val fake = open(Hub.FEATURE)
        compose.runOnIdle { app.hub.choice.choose(OFFICE) }
        members = 1
        hears(fake, OFFICE)
        openSettings("hub")
        switch("hub-reach").assertIsNotEnabled()
        text("Update the server on the hub first").assertExists()
        compose.runOnIdle { app.shared[Settings.hubReach] = true }
        flush()
        switch("hub-reach").assertIsOn().assertIsEnabled()
        tag("hub-reach-$KILN").assertDoesNotExist()
        assertControls()
        switch("hub-reach-confirm").performClick()
        flush()
        tag("hub-reach-confirm").assertDoesNotExist()
        tag("hub-reach-$KILN").assertExists()
    }

    @Test
    fun endingAConnectionThroughTheHubIsAskedOnce() = runTest {
        val fake = open(Hub.FEATURE, Hub.REACH)
        fake.answers("hub.reach") { JsonObject(emptyMap()) }
        compose.runOnIdle {
            app.hub.choice.choose(OFFICE)
            app.hub.computers.letReach(true)
        }
        members = 1
        hears(fake, OFFICE)
        fake.throughHub = true
        fake.drop()
        fake.connect()
        flush()
        openSettings("hub")
        switch("hub-reach").performClick()
        text(
                "You are connected to office through the hub. This ends that connection, and you can switch it on again only when this app reaches office directly."
            )
            .assertExists()
        assertEquals(true, app.shared[Settings.hubReach])
        tap("cancel")
        switch("hub-reach").assertIsOn()
        tag("hub-off").performScrollTo().performClick()
        text("This ends that connection").assertExists()
        tap("cancel")
        switch("hub-reach").performClick()
        tap("confirm")
        flush()
        switch("hub-reach").assertIsOff()
    }

    @Test
    fun theQuestionNamesEveryComputer() {
        assertNull(endsWay(emptyList()))
        assertEquals(
            "You are connected to desk, kiln and lamp through the hub. This ends those connections, and you can switch it on again only when this app reaches desk, kiln and lamp directly.",
            endsWay(listOf("desk", "kiln", "lamp")),
        )
    }

    @Test
    fun anEarlierHubNamesTheServersThatOnlyItHasNow() = runTest {
        val fake = open(Hub.FEATURE, HubMcp.FEATURE)
        openSettings("hub")
        text("what the agents on your computers send to these servers").assertExists()
        tag("hub-mcp-$OFFICE").assertDoesNotExist()
        before = listOf("a")
        hears(fake, null)
        text("An MCP server ran there for your other computers and is only for office now.")
            .assertExists()
        before = listOf("a", "b")
        hears(fake, null)
        text("2 MCP servers ran there for your other computers and are only for office now.")
            .assertExists()
        assertControls()
        tag("hub-mcp-$OFFICE").performScrollTo().performClick()
        flush()
        tag("mcp").assertIsDisplayed()
    }

    @Test
    fun aChoiceMadeElsewhereIsAQuestionWithTheNameOfTheComputer() = runTest {
        open(empty = true)
        tag("hub-question").assertDoesNotExist()
        compose.runOnIdle { app.shared[Settings.hub] = OFFICE }
        flush()
        tag("hub-question").assertDoesNotExist()
        assertNull(app.hub.choice.state.value.used)
        openSettings("hub")
        tag("hub-confirm").assertExists()
        tap("back")
        tap("back")
        compose.runOnIdle { app.shared[Settings.hub] = KILN }
        flush()
        tag("hub-question").assertExists()
        compose.runOnIdle { app.shared[Settings.hub] = OFFICE }
        flush()
        text("office is chosen as the hub").assertExists()
        assertNull(app.hub.choice.state.value.used)
        tap("hub-question")
        awaitTag("hub-confirm")
        assertControls()
        tag("hub-confirm").performScrollTo().performClick()
        flush()
        assertEquals(OFFICE, app.hub.choice.state.value.used)
        compose.runOnIdle { app.shared[Settings.hub] = KILN }
        flush()
        text("Another computer is chosen as the hub").assertExists()
        text("no connection to it").assertExists()
        tag("hub-confirm").assertDoesNotExist()
        assertNull(app.hub.choice.state.value.used)
        tap("back")
        tap("back")
        tap("hub-question-dismiss")
        tag("hub-question").assertDoesNotExist()
    }

    @Test
    fun anOldServerIsNotOffered() = runTest {
        open(features = emptyArray())
        openSettings("hub")
        tag("hub-choose-m").assertIsNotEnabled().assertTextContains("Its server is too old")
    }

    @Test
    fun withoutSharedSettingsThePageSaysWhatItNeeds() = runTest {
        open()
        compose.runOnIdle { app.shared.shareWithOthers(false) }
        openSettings("hub")
        tag("same-settings").assertExists()
        tag("hub-choose-m").assertDoesNotExist()
    }

    @Test
    fun theSuggestionStaysOnAndTakesOthers() {
        fun machine(id: String) = shellMachine(id)
        val picture =
            HubPicture(
                mapOf(
                    KILN to state(stays = "sleeps"),
                    LAMP to state(stays = "on", closed = "No other computer can reach it."),
                    DESK to state(stays = "on"),
                )
            )
        val all = hubCandidates(listOf(KILN, LAMP, DESK).map(::machine), emptyMap(), picture)
        assertEquals(DESK, all.first().computer)
        assertEquals(listOf(true, false, false), all.map { it.good })
        assertEquals(
            "a limit is told before the choice",
            "Works only for its own notices. No other computer can reach it.",
            all.single { it.computer == LAMP }.detail,
        )
        assertTrue(all.all { it.canBe })
    }

    private fun shellMachine(id: String) =
        Machine(
            MachineEntry(id, id, "sam", listOf(Address("a.example", 22))),
            id,
            null,
            MutableStateFlow(null),
            null,
            null,
            null,
            serverId = id,
        )

    @Test
    fun everyComputerSaysHowItStandsWithTheHub() {
        fun member(id: String, at: Long?) = HubMember(id, "name of $id", "key", at)
        val names = listOf(KILN, LAMP, DESK, OLD).map { NamedComputer(it, it) }
        fun texts(picture: HubPicture, known: List<NamedComputer> = names) =
            hubPlaces(OFFICE, known, picture) { "$it ago" }
                .associate {
                    it.computer.computer to it.text
                }
        val office = state(members = listOf(member(KILN, 5), member(LAMP, null)))
        assertEquals(
            mapOf(
                KILN to "Last heard 5 ago",
                LAMP to "Joined",
                DESK to "Joins when it is connected",
                OLD to "Its server is too old to join",
            ),
            texts(HubPicture(mapOf(OFFICE to office), old = setOf(OLD))),
        )
        val open =
            HubPicture(
                mapOf(
                    OFFICE to office.copy(removed = listOf(NamedComputer(OLD, "old"))),
                    KILN to state(link = link("reached")),
                    LAMP to state(link = link("failed", "It cannot reach the hub.")),
                    DESK to state(link = link("new")),
                ),
                problems = mapOf(DESK to JoinProblem("No SSH server.", "start it")),
            )
        assertEquals(
            mapOf(
                KILN to "Reaches the hub",
                LAMP to "Cannot reach the hub",
                DESK to "Could not join",
            ),
            texts(open),
        )
        val problems = hubPlaces(OFFICE, names, open) { "" }.mapNotNull { it.problem?.message }
        assertEquals(setOf("It cannot reach the hub.", "No SSH server."), problems.toSet())
        val waits =
            "Waiting for the hub. It takes no new connections for a moment, then this goes on by itself."
        val waiting =
            HubPicture(
                mapOf(
                    OFFICE to office,
                    LAMP to state(link = link("new")),
                    DESK to state(link = link("new", "It tries again by itself.")),
                ),
                waiting = setOf(LAMP),
            )
        assertEquals(listOf(waits, waits), listOf(LAMP, DESK).map(texts(waiting)::getValue))
        assertTrue(hubPlaces(OFFICE, names, waiting) { "" }.none { it.retry || it.problem != null })
        assertEquals(
            "Joins when the hub is connected",
            texts(HubPicture(mapOf(DESK to state(link = link("new"))))).getValue(DESK),
        )
    }
}
