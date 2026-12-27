package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.HubRoute
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubMcp
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Base64
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A computer whose server knows its part of the hub, as far as an app can see. */
private class Computer(scope: CoroutineScope, val id: String, val name: String) {
    val fake = FakeMachine(scope)
    var hub: String? = null
    var link: String? = null
    var members = listOf<String>()
    var removed = listOf<String>()
    var admission =
        """{"state":"admitted","user":"sam","addresses":[{"address":"10.0.0.9","port":22}]}"""
    var known = true
    var forwarding = true
    var leadsTo: List<String>? = null
    var reachHere: Boolean? = null

    init {
        fake.features = listOf(Hub.FEATURE, Hub.REACH)
        fake.answers("hub.reach") { json("{}") }
        fake.answers("hub.subscribe") { state() }
        fake.answers("hub.key") { json("""{"key":"$KEY"}""") }
        fake.answers("hub.admit") { json(admission) }
        fake.answers("hub.join") { json("{}") }
        fake.answers("hub.remove") { json("{}") }
    }

    private fun row(id: String) =
        """{"computer":"$id","name":"$id","key":"$KEY","addedAt":1,"lastAt":null}"""

    private fun gone(id: String) = """{"computer":"$id","name":"$id"}"""

    fun state(): JsonObject {
        val parts = buildList {
            add(""""hub":${hub?.let { "\"$it\"" }}""")
            link?.let { add(""""link":{"key":"$KEY","state":"$it"}""") }
            if (hub == id) add(""""members":[${members.joinToString(transform = ::row)}]""")
            leadsTo?.let { ids ->
                add(
                    """"reach":{"on":$forwarding,"computers":[${ids.joinToString { "\"$it\"" }}]}"""
                )
            }
            reachHere?.let { add(""""reachHere":{"on":$it,"state":"off"}""") }
            add(""""removed":[${removed.joinToString(transform = ::gone)}]""")
        }
        return json("{${parts.joinToString()}}")
    }

    suspend fun tell() = fake.emit(Event(Hub.CHANGED, state()))

    fun calls(method: String) = fake.calls.filter { it.method == method }.map { it.params }

    fun own() =
        OwnComputer("at-$id", id.takeIf { known }, name, fake) {
            WayThere(
                listOf(Address("$name.example", 2222), Address("192.168.1.20", 22)),
                listOf(HostKey("ssh-ed25519", byteArrayOf(1, 2, 3))),
            )
        }
}

class HubComputersTest {
    private class Home(test: TestScope, val choice: HubChoice) {
        val kiln = Computer(test.backgroundScope, KILN, "kiln")
        val lamp = Computer(test.backgroundScope, LAMP, "lamp")
        val desk = Computer(test.backgroundScope, DESK, "desk")
        val all = listOf(kiln, lamp, desk)
        val computers = HubComputers(test.backgroundScope, choice)

        fun update() = computers.update(all.map { it.own() })

        /** Every computer hears of the hub, as the shared settings bring it there. */
        suspend fun hears(hub: String?) {
            for (one in all) {
                one.hub = hub
                one.link = "new".takeIf { hub != null && hub != one.id }
                one.tell()
            }
        }
    }

    private suspend fun TestScope.home() = Home(this, choice().first)

    @Test
    fun theComputersJoinTheHubThatWasChosenHere() = runTest {
        val home = home()
        home.kiln.fake.connect()
        home.lamp.fake.connect()
        home.update()
        testScheduler.runCurrent()
        assertEquals(setOf(KILN, LAMP), home.computers.picture.value.states.keys)
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertEquals(
            json("""{"computer":"$LAMP","name":"lamp","key":"$KEY"}"""),
            home.kiln.calls("hub.admit").single(),
        )
        val pin = Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3))
        assertEquals(
            json(
                """{"hub":"$KILN","user":"sam","addresses":[{"address":"kiln.example","port":2222},{"address":"192.168.1.20","port":22},{"address":"10.0.0.9","port":22}],"hostKeys":[{"type":"ssh-ed25519","encoded":"$pin"}]}"""
            ),
            home.lamp.calls("hub.join").single(),
        )
        assertEquals("the hub joins nobody", 0, home.kiln.calls("hub.join").size)
        home.lamp.link = "reached"
        home.kiln.members = listOf(LAMP)
        home.lamp.tell()
        home.kiln.tell()
        testScheduler.runCurrent()
        assertEquals(1, home.kiln.calls("hub.admit").size)
        home.desk.hub = KILN
        home.desk.link = "new"
        home.desk.fake.connect()
        testScheduler.runCurrent()
        assertEquals("one that comes later joins by itself", 1, home.desk.calls("hub.join").size)
    }

    @Test
    fun aHubThatWasChosenElsewhereGetsNoComputerUntilThePersonSaysSo() = runTest {
        val (choice, shared) = choice()
        val home = Home(this, choice)
        for (one in home.all) one.fake.connect()
        home.update()
        shared[Settings.hub] = KILN
        home.hears(KILN)
        testScheduler.runCurrent()
        for (one in home.all) assertEquals(0, one.calls("hub.key").size)
        home.choice.confirm()
        testScheduler.runCurrent()
        assertEquals(2, home.kiln.calls("hub.admit").size)
    }

    @Test
    fun confirmingAnOfflineHubDoesNotUndoAnEarlierRemoval() = runTest {
        val (choice, shared) = choice()
        val home = Home(this, choice)
        home.kiln.removed = listOf(LAMP)
        home.kiln.fake.connect()
        home.lamp.fake.connect()
        home.update()
        shared[Settings.hub] = DESK
        home.hears(DESK)
        testScheduler.runCurrent()
        home.computers.choose(DESK)
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertTrue(home.kiln.calls("hub.admit").isEmpty())

        home.desk.fake.connect()
        testScheduler.runCurrent()
        addLampOnDeskAndReturnToKiln(home)
    }

    @Test
    fun aHubThatNeverSawLampCannotUndoItsRemoval() = runTest {
        val (choice, shared) = choice()
        val home = Home(this, choice)
        home.kiln.removed = listOf(LAMP)
        home.desk.fake.connect()
        home.update()
        shared[Settings.hub] = KILN
        home.hears(KILN)
        testScheduler.runCurrent()
        home.computers.choose(DESK)
        home.hears(DESK)
        home.kiln.fake.connect()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        home.lamp.fake.connect()
        testScheduler.runCurrent()
        assertTrue(home.lamp.calls("hub.key").isEmpty())
    }

    @Test
    fun replacingAnUnconfirmedHubUsesItsLiveList() = runTest {
        val (choice, shared) = choice()
        val home = Home(this, choice)
        home.kiln.removed = listOf(LAMP)
        home.desk.members = listOf(KILN, LAMP)
        for (one in home.all) one.fake.connect()
        home.update()
        shared[Settings.hub] = DESK
        home.hears(DESK)
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertTrue(
            json("""{"computer":"$LAMP","name":"lamp","key":"$KEY","again":true}""") in
                home.kiln.calls("hub.admit")
        )
    }

    @Test
    fun aHubThatTakesNobodyForAMomentIsAskedAgainWithoutThePerson() = runTest {
        val home = home()
        val admission = home.kiln.admission
        home.kiln.admission = """{"state":"failed","message":"Wait.","waitMs":15000}"""
        home.kiln.fake.connect()
        home.lamp.fake.connect()
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertEquals(setOf(LAMP), home.computers.picture.value.waiting)
        assertEquals(emptyMap<String, JoinProblem>(), home.computers.picture.value.problems)
        testScheduler.advanceTimeBy(14_999.milliseconds)
        assertEquals(1, home.kiln.calls("hub.admit").size)
        home.kiln.admission = admission
        testScheduler.advanceTimeBy(2.milliseconds)
        assertEquals(2, home.kiln.calls("hub.admit").size)
        assertEquals(1, home.lamp.calls("hub.join").size)
        assertEquals(emptySet<String>(), home.computers.picture.value.waiting)
    }

    @Test
    fun nothingWaitsForAHubThatWasTurnedOff() = runTest {
        val home = home()
        home.kiln.admission = """{"state":"failed","message":"Wait.","waitMs":15000}"""
        home.kiln.fake.connect()
        home.lamp.fake.connect()
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        home.computers.choose(null)
        testScheduler.advanceTimeBy(1.minutes)
        assertEquals(1, home.kiln.calls("hub.admit").size)
        assertEquals(emptySet<String>(), home.computers.picture.value.waiting)
    }

    @Test
    fun whatWasRemovedStaysAwayAlsoFromTheNextHub() = runTest {
        val home = home()
        for (one in home.all) one.fake.connect()
        home.kiln.removed = listOf(LAMP)
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertEquals(0, home.lamp.calls("hub.key").size)
        assertEquals(1, home.desk.calls("hub.join").size)
        addLampOnDeskAndReturnToKiln(home)
    }

    private suspend fun TestScope.addLampOnDeskAndReturnToKiln(home: Home) {
        home.computers.choose(DESK)
        assertEquals(
            json("""{"computer":"$LAMP","name":"$LAMP"}"""),
            home.desk.calls("hub.remove").single(),
        )
        home.desk.removed = listOf(LAMP)
        home.hears(DESK)
        testScheduler.runCurrent()
        home.computers.join(LAMP, again = true)
        testScheduler.runCurrent()
        assertEquals(
            json("""{"computer":"$LAMP","name":"lamp","key":"$KEY","again":true}"""),
            home.desk.calls("hub.admit").last(),
        )
        home.desk.removed = emptyList()
        home.desk.members = listOf(KILN, LAMP)
        home.lamp.link = "reached"
        home.lamp.tell()
        home.desk.tell()
        testScheduler.runCurrent()

        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertEquals(2, home.lamp.calls("hub.join").size)
        assertTrue(
            json("""{"computer":"$LAMP","name":"lamp","key":"$KEY","again":true}""") in
                home.kiln.calls("hub.admit")
        )
    }

    @Test
    fun aComputerThatCannotJoinSaysWhyAndIsNotAskedAllTheTime() = runTest {
        val home = home()
        home.kiln.admission =
            """{"state":"failed","message":"No SSH server is running.","command":"sudo systemctl start ssh"}"""
        for (one in listOf(home.kiln, home.lamp)) one.fake.connect()
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        repeat(3) { home.kiln.tell() }
        testScheduler.runCurrent()
        assertEquals(1, home.kiln.calls("hub.admit").size)
        assertEquals(
            JoinProblem("No SSH server is running.", "sudo systemctl start ssh"),
            home.computers.picture.value.problems[LAMP],
        )
        home.computers.join(LAMP, again = false)
        testScheduler.runCurrent()
        assertEquals(2, home.kiln.calls("hub.admit").size)
    }

    @Test
    fun turningTheHubOffNamesWhoStillHasToCleanUp() = runTest {
        val home = home()
        for (one in listOf(home.kiln, home.lamp)) one.fake.connect()
        home.kiln.members = listOf(LAMP, DESK)
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        home.computers.choose(null)
        assertNull(home.choice.state.value.computer)
        assertEquals(setOf(KILN, LAMP, DESK), home.choice.left.value.map { it.computer }.toSet())
        home.hears(null)
        testScheduler.runCurrent()
        assertEquals(listOf(DESK), home.choice.left.value.map { it.computer })
        home.desk.fake.connect()
        testScheduler.runCurrent()
        assertEquals(emptyList<NamedComputer>(), home.choice.left.value)
    }

    @Test
    fun whatIsLeftToCleanUpEndsAlsoWhenAnotherDeviceChoseTheNextHub() = runTest {
        val (choice, shared) = choice()
        val home = Home(this, choice)
        home.kiln.fake.connect()
        home.kiln.members = listOf(LAMP, DESK)
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        home.computers.choose(null)
        home.lamp.fake.connect()
        testScheduler.runCurrent()
        assertTrue(
            "one that did not hear of the change is still to clean up",
            LAMP in choice.left.value.map { it.computer },
        )
        shared[Settings.hub] = DESK
        home.hears(DESK)
        testScheduler.runCurrent()
        assertNull(choice.state.value.used)
        assertEquals(listOf(DESK), choice.left.value.map { it.computer })
        home.desk.fake.connect()
        testScheduler.runCurrent()
        assertEquals(emptyList<NamedComputer>(), choice.left.value)
    }

    @Test
    fun aListFromAnOlderVersionEndsWhenTheComputersConnect() = runTest {
        val notes = MemoryStorage(mutableMapOf("left" to """{"$LAMP":"lamp","$DESK":"desk"}"""))
        val home = Home(this, choice(notes).first)
        home.lamp.fake.connect()
        home.update()
        testScheduler.runCurrent()
        assertEquals(listOf(DESK), home.choice.left.value.map { it.computer })
    }

    @Test
    fun anOldServerIsNotOfferedAndHoldsUpNobody() = runTest {
        val home = home()
        home.lamp.fake.features = emptyList()
        for (one in home.all) one.fake.connect()
        home.update()
        testScheduler.runCurrent()
        assertEquals(setOf(LAMP), home.computers.picture.value.old)
        assertEquals(0, home.lamp.calls("hub.subscribe").size)
        home.computers.choose(KILN)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertEquals(1, home.desk.calls("hub.join").size)
        home.lamp.fake.drop()
        testScheduler.runCurrent()
        assertFalse(LAMP in home.computers.picture.value.old)
    }

    @Test
    fun removingTellsTheHubAndNeedsIt() = runTest {
        val home = home()
        home.kiln.fake.connect()
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        assertTrue(home.computers.remove(NamedComputer(LAMP, "lamp")))
        assertEquals(1, home.kiln.calls("hub.remove").size)
        home.kiln.fake.drop()
        testScheduler.runCurrent()
        assertFalse(home.computers.remove(NamedComputer(DESK, "desk")))
    }

    @Test
    fun aChangeOfTheMcpServersGoesToOneComputerAndSaysWhyItFailed() = runTest {
        val home = home()
        home.kiln.fake.features += HubMcp.FEATURE
        home.kiln.fake.answers("hub.mcpKeep") { json("{}") }
        for (one in listOf(home.kiln, home.lamp)) one.fake.connect()
        home.update()
        testScheduler.runCurrent()
        assertEquals(setOf(KILN), home.computers.picture.value.withMcp)
        assertEquals(
            SessionResult.Success(Unit),
            home.computers.changeMcp(KILN, HubMcp.keep("d1")),
        )
        assertEquals(json("""{"server":"d1"}"""), home.kiln.calls("hub.mcpKeep").single())
        home.kiln.fake.failNext("hub.mcpKeep", "failed", "The disk is full.")
        assertEquals(
            SessionResult.Failure("The disk is full.", "failed"),
            home.computers.changeMcp(KILN, HubMcp.keep("d1")),
        )
        val away = home.computers.changeMcp(DESK, HubMcp.keep("d1")) as SessionResult.Failure
        assertTrue(away.message, away.message.startsWith("It is not connected now."))
        home.kiln.fake.drop()
        testScheduler.runCurrent()
        assertEquals(emptySet<String>(), home.computers.picture.value.withMcp)
    }

    @Test
    fun oneSwitchTurnsTheWayThroughTheHubOnWhereverTheSettingsArrived() = runTest {
        val (choice, shared) = choice(scope = backgroundScope)
        val home = Home(this, choice)
        val on = json("""{"hub":"$KILN","on":true}""")
        val off = json("""{"hub":"$KILN","on":false}""")
        for (one in home.all) one.reachHere = false
        home.kiln.reachHere = null
        for (one in listOf(home.kiln, home.lamp)) {
            one.fake.keepsSettings()
            one.fake.connect()
        }
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.kiln.leadsTo = listOf()
        home.hears(KILN)
        testScheduler.runCurrent()
        assertEquals("off until switched on", 0, home.lamp.calls("hub.reach").size)
        assertNull(home.computers.picture.value.way)
        home.computers.letReach(true)
        testScheduler.runCurrent()
        assertEquals("not before it has the settings", 0, home.lamp.calls("hub.reach").size)
        for (one in home.all) shared.follow("at-${one.id}", one.fake)
        testScheduler.runCurrent()
        assertEquals(listOf(on), home.lamp.calls("hub.reach"))
        assertEquals("it is on there", 0, home.kiln.calls("hub.reach").size)
        repeat(2) { home.lamp.tell() }
        testScheduler.runCurrent()
        assertEquals("once for a connection", 1, home.lamp.calls("hub.reach").size)
        home.desk.fake.keepsSettings()
        home.desk.fake.connect()
        testScheduler.runCurrent()
        assertEquals("one that connects later follows", listOf(on), home.desk.calls("hub.reach"))
        home.kiln.leadsTo = listOf(LAMP, DESK)
        home.kiln.tell()
        testScheduler.runCurrent()
        assertEquals(
            HubRoute("at-$KILN", setOf(LAMP, DESK), setOf(KILN)),
            home.computers.picture.value.way,
        )
        home.computers.leaveOut(LAMP, out = true)
        testScheduler.runCurrent()
        assertEquals(listOf(on, off), home.lamp.calls("hub.reach"))
        assertEquals(
            HubRoute("at-$KILN", setOf(DESK), setOf(KILN, LAMP)),
            home.computers.picture.value.way,
        )
        home.kiln.fake.drop()
        testScheduler.runCurrent()
        assertEquals(emptySet<String>(), home.computers.picture.value.way?.computers)
        home.computers.letReach(false)
        testScheduler.runCurrent()
        assertNull(home.computers.picture.value.way)
        assertEquals(off, home.desk.calls("hub.reach").last())
    }

    @Test
    fun theSwitchOfAnotherDeviceDoesNothingHere() = runTest {
        val (choice, shared) = choice(scope = backgroundScope)
        val home = Home(this, choice)
        home.lamp.reachHere = false
        for (one in home.all) {
            one.fake.keepsSettings()
            one.fake.connect()
            shared.follow("at-${one.id}", one.fake)
        }
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        shared[Settings.hubReach] = true
        home.kiln.leadsTo = listOf(LAMP)
        home.hears(KILN)
        testScheduler.runCurrent()
        assertTrue(choice.state.value.reach.on)
        assertNull(home.computers.picture.value.way)
        for (one in home.all) assertEquals(0, one.calls("hub.reach").size)
    }

    @Test
    fun aComputerLeftOutCanLeadToOthersWhenItBecomesTheHub() = runTest {
        val (choice, shared) = choice(scope = backgroundScope)
        val home = Home(this, choice)
        for (one in home.all) {
            one.fake.keepsSettings()
            one.fake.connect()
            shared.follow("at-${one.id}", one.fake)
        }
        home.update()
        testScheduler.runCurrent()
        home.computers.choose(KILN)
        home.hears(KILN)
        home.computers.letReach(true)
        home.computers.leaveOut(LAMP, out = true)
        testScheduler.runCurrent()
        home.computers.choose(LAMP)
        home.lamp.forwarding = false
        home.lamp.leadsTo = emptyList()
        home.hears(LAMP)
        testScheduler.advanceTimeBy(1000.milliseconds)
        testScheduler.runCurrent()
        val on = json("""{"hub":"$LAMP","on":true}""")
        assertEquals(on, home.lamp.calls("hub.reach").lastOrNull())
        home.computers.letReach(false)
        testScheduler.runCurrent()
        home.computers.letReach(true)
        testScheduler.advanceTimeBy(1000.milliseconds)
        testScheduler.runCurrent()
        assertEquals(on, home.lamp.calls("hub.reach").last())
    }
}
