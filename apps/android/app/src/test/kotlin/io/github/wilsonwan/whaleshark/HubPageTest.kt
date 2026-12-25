package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.hub.JoinProblem
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubLink
import io.github.wilsonwan.whaleshark.protocol.HubMcp
import io.github.wilsonwan.whaleshark.protocol.HubMember
import io.github.wilsonwan.whaleshark.protocol.HubState
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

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

class HubPageTest : ShellFixture() {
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

    private suspend fun TestScope.open(
        vararg features: String = arrayOf(Hub.FEATURE)
    ): FakeMachine {
        val machine = buildJsonObject {
            put("id", "server")
            put("seq", 5)
            put("kind", "machine")
            putJsonObject("data") {
                put("name", "office")
                put("hostName", "office")
                put("icon", "")
                put("serverId", OFFICE)
            }
        }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1"), machine),
            )
        fake.features += features
        fake.answers("hub.subscribe") { state() }
        fake.answers("hub.remove") { JsonObject(emptyMap()) }
        openList(fake)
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
        open()
        tag("hub-question").assertDoesNotExist()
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
