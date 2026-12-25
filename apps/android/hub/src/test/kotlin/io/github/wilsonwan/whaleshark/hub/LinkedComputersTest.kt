package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.LinkSwitch
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.util.Base64
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val FOREIGN = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA="

/** A computer that keeps its switches and links as its server does, or lies about them. */
private class Linking(private val test: TestScope, val id: String, val name: String) {
    val fake = FakeMachine(test.backgroundScope)
    var hub: String? = KILN
    var members = listOf(LAMP, DESK)
    var uses = false
    var takes = false
    var closed = false
    var toState = "open"
    var toMessage: String? = null
    val to = linkedMapOf<String, String>()
    val from = linkedMapOf<String, String>()
    val out = linkedSetOf<String>()
    var address = Address("$name.example", 2222)
    var hostKeys = listOf(HostKey("ssh-ed25519", id.encodeToByteArray()))
    var admission =
        """{"state":"admitted","user":"sam","addresses":[{"address":"10.0.0.9","port":22}]}"""

    init {
        fake.features = listOf(Hub.FEATURE, ComputerLinks.FEATURE)
        fake.answers("hub.subscribe") { hubState() }
        fake.answers("hub.key") { json("""{"key":"$KEY"}""") }
        fake.answers("hub.admit") { json("""{"state":"removed"}""") }
        fake.answers("hub.remove") { params ->
            members = members - params.text("computer")
            changed()
        }
        fake.answers("computerLinks.subscribe") { state() }
        fake.answers("computerLinks.switch") { params ->
            params["uses"]?.let {
                uses = it.jsonPrimitive.boolean
                if (!uses) to.clear()
            }
            params["takes"]?.let {
                takes = it.jsonPrimitive.boolean
                if (!takes) from.clear()
            }
            changed()
        }
        fake.answers("computerLinks.key") { params ->
            to[params.text("computer")] = KEY
            json("""{"key":"$KEY"}""")
        }
        fake.answers("computerLinks.admit") { params ->
            if ("admitted" in admission) from[params.text("computer")] = params.text("key")
            changed()
            json(admission)
        }
        fake.answers("computerLinks.join") { changed() }
        fake.answers("computerLinks.end") { params ->
            val other = params.text("computer")
            to -= other
            from -= other
            if ("out" in params) out += other
            changed()
        }
        fake.answers("computerLinks.allow") { params ->
            out -= params.text("computer")
            changed()
        }
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.content

    private fun changed(): JsonObject {
        test.backgroundScope.launch { tell() }
        return json("{}")
    }

    private fun hubState(): JsonObject {
        val rows = members.joinToString {
            """{"computer":"$it","name":"$it","key":"$KEY","addedAt":1,"lastAt":null}"""
        }
        val part = if (hub == id) ""","members":[$rows]""" else ""
        return json("""{"hub":${quoted(hub)},"removed":[]$part}""")
    }

    private fun quoted(text: String?) = text?.let { "\"$it\"" }

    private fun state(): JsonObject {
        val message = toMessage?.let { ""","message":"$it"""" }.orEmpty()
        val uses =
            to.entries.joinToString { (id, key) ->
                """{"computer":"$id","name":"x","key":"$key","state":"$toState"$message}"""
            }
        val used =
            from.entries.joinToString { (id, key) ->
                """{"computer":"$id","name":"x","key":"$key","lastAt":null}"""
            }
        val closed = if (closed) ""","closed":"Not here."""" else ""
        return json(
            """{"hub":${quoted(hub)},"uses":${this.uses},"takes":$takes,"to":[$uses],"from":[$used],"out":[${out.joinToString { "\"$it\"" }}]$closed}"""
        )
    }

    suspend fun tell() {
        fake.emit(Event(Hub.CHANGED, hubState()))
        fake.emit(Event(ComputerLinks.CHANGED, state()))
    }

    fun calls(method: String) =
        fake.calls.filter { it.method == "computerLinks.$method" }.map { it.params }

    fun changes() =
        fake.calls
            .filter { it.method.startsWith("computerLinks.") }
            .map { it.method.substringAfter('.') }
            .filter { it != "subscribe" }

    fun own() =
        OwnComputer("at-$id", id, name, fake) {
            WayThere(listOf(address), hostKeys)
        }
}

class LinkedComputersTest {
    private class Phone(
        private val test: TestScope,
        val choice: HubChoice,
        val storage: MemoryStorage,
        val all: List<Linking>,
    ) {
        private val hubs = HubComputers(test.backgroundScope, choice)
        val linked = LinkedComputers(test.backgroundScope, choice, LinkedNotes(storage), hubs)
        val picture
            get() = linked.picture.value

        suspend fun start() {
            linked.load()
            hubs.update(all.map { it.own() })
            linked.update(all.map { it.own() })
            run()
        }

        fun run() = test.testScheduler.runCurrent()

        fun press(one: Linking, switch: LinkSwitch, on: Boolean = true) {
            linked.switch(SwitchAt(one.id, switch), on)
            run()
        }
    }

    private class Home(test: TestScope) {
        val kiln = Linking(test, KILN, "kiln")
        val lamp = Linking(test, LAMP, "lamp")
        val desk = Linking(test, DESK, "desk")
        val all = listOf(kiln, lamp, desk)
    }

    private suspend fun TestScope.phone(
        home: Home,
        storage: MemoryStorage = MemoryStorage(),
        hub: String? = KILN,
    ): Phone {
        val (choice) = choice()
        if (hub != null) choice.choose(hub)
        return Phone(this, choice, storage, home.all).also { it.start() }
    }

    private suspend fun TestScope.connected(home: Home = Home(this)): Pair<Home, Phone> {
        for (one in home.all) one.fake.connect()
        return home to phone(home)
    }

    /** The agents of the lamp may use the desk. */
    private suspend fun TestScope.linked(): Pair<Home, Phone> {
        val (home, phone) = connected()
        phone.press(home.lamp, LinkSwitch.USES)
        phone.press(home.desk, LinkSwitch.TAKES)
        assertEquals(setOf(DESK), home.lamp.to.keys)
        return home to phone
    }

    private fun Home.nothingLinked() {
        for (one in all) for (method in listOf("key", "admit", "join")) assertEquals(
            "${one.name} $method",
            0,
            one.calls(method).size,
        )
    }

    @Test
    fun twoPressesLinkTheTwoWithTheHostKeysOfThisPhone() = runTest {
        val (home, phone) = connected()
        phone.press(home.lamp, LinkSwitch.USES)
        home.nothingLinked()
        phone.press(home.desk, LinkSwitch.TAKES)
        assertEquals(
            json("""{"hub":"$KILN","computer":"$DESK"}"""),
            home.lamp.calls("key").single(),
        )
        assertEquals(
            json("""{"hub":"$KILN","computer":"$LAMP","name":"lamp","key":"$KEY"}"""),
            home.desk.calls("admit").single(),
        )
        val pin = Base64.getEncoder().encodeToString(DESK.encodeToByteArray())
        assertEquals(
            json(
                """{"hub":"$KILN","computer":"$DESK","name":"desk","user":"sam","addresses":[{"address":"desk.example","port":2222},{"address":"10.0.0.9","port":22}],"hostKeys":[{"type":"ssh-ed25519","encoded":"$pin"}]}"""
            ),
            home.lamp.calls("join").single(),
        )
        repeat(3) { for (one in home.all) one.tell() }
        phone.run()
        assertEquals(1, home.desk.calls("admit").size)
        assertEquals(emptyList<JsonObject>(), home.desk.calls("key"))
        assertEquals(emptyList<String>(), home.kiln.changes())
    }

    @Test
    fun theHubItselfCanTakePartToo() = runTest {
        val (home, phone) = connected()
        phone.press(home.kiln, LinkSwitch.USES)
        phone.press(home.lamp, LinkSwitch.TAKES)
        assertEquals(setOf(LAMP), home.kiln.to.keys)
        assertEquals(setOf(KILN), home.lamp.from.keys)
    }

    @Test
    fun aComputerThatLiesAboutItsSwitchesIsNotLinked() = runTest {
        val home = Home(this)
        home.lamp.uses = true
        home.desk.takes = true
        home.kiln.uses = true
        val (_, phone) = connected(home)
        home.nothingLinked()
        phone.press(home.lamp, LinkSwitch.TAKES)
        assertEquals(
            "a press for one switch is none for the other",
            0,
            home.desk.calls("admit").size,
        )
        phone.linked.confirm(setOf(SwitchAt(DESK, LinkSwitch.TAKES)))
        phone.run()
        home.nothingLinked()
        phone.linked.confirm(setOf(SwitchAt(LAMP, LinkSwitch.USES)))
        phone.run()
        assertEquals(listOf("admit"), home.desk.changes())
        assertEquals(listOf(DESK), home.lamp.to.keys.toList())
    }

    @Test
    fun nothingIsConfirmedThatTheComputerDoesNotSay() = runTest {
        val (home, phone) = connected()
        phone.linked.confirm(setOf(SwitchAt(LAMP, LinkSwitch.USES)))
        phone.run()
        assertEquals(emptySet<SwitchAt>(), phone.picture.confirmed)
        home.nothingLinked()
    }

    @Test
    fun aSwitchThatWasOffMeanwhileNeedsAPressAgain() = runTest {
        val (home, phone) = linked()
        home.desk.takes = false
        home.desk.from.clear()
        home.desk.tell()
        phone.run()
        assertEquals(emptySet<String>(), home.lamp.to.keys)
        home.desk.takes = true
        home.desk.tell()
        phone.run()
        assertEquals(1, home.desk.calls("admit").size)
        assertFalse(SwitchAt(DESK, LinkSwitch.TAKES) in phone.picture.confirmed)
    }

    @Test
    fun theyMustAllBelongToTheHubThatIsUsedHere() = runTest {
        val home = Home(this)
        home.kiln.members = listOf(LAMP)
        val (_, phone) = connected(home)
        phone.press(home.lamp, LinkSwitch.USES)
        phone.press(home.desk, LinkSwitch.TAKES)
        home.nothingLinked()
        home.desk.hub = LAMP
        home.desk.tell()
        home.kiln.members = listOf(LAMP, DESK)
        home.kiln.tell()
        phone.run()
        home.nothingLinked()
        home.desk.hub = KILN
        home.kiln.fake.drop()
        home.desk.tell()
        phone.run()
        home.nothingLinked()
        home.kiln.fake.connect()
        phone.run()
        assertEquals(1, home.lamp.calls("join").size)
    }

    @Test
    fun withoutAHubOfThisPhoneNothingHappens() = runTest {
        val home = Home(this)
        for (one in home.all) one.fake.connect()
        val phone = phone(home, hub = null)
        phone.press(home.lamp, LinkSwitch.USES)
        for (one in home.all) assertEquals(emptyList<String>(), one.changes())
    }

    @Test
    fun whatWasConfirmedCountsForOneHubAndAfterARestart() = runTest {
        val home = Home(this)
        for (one in home.all) one.fake.connect()
        val (choice, shared) = choice()
        choice.choose(KILN)
        val storage = MemoryStorage()
        val phone = Phone(this, choice, storage, home.all)
        phone.start()
        phone.press(home.lamp, LinkSwitch.USES)
        val again = LinkedNotes(storage).also { it.load() }
        assertEquals(setOf(SwitchAt(LAMP, LinkSwitch.USES)), again.confirmed)
        shared[Settings.hub] = DESK
        phone.run()
        shared[Settings.hub] = KILN
        choice.confirm()
        phone.run()
        assertTrue(home.lamp.uses)
        assertEquals(emptySet<SwitchAt>(), phone.picture.confirmed)
        phone.press(home.desk, LinkSwitch.TAKES)
        home.nothingLinked()
    }

    @Test
    fun switchingOffTellsThatComputerAndTheOtherForgetsIt() = runTest {
        val (home, phone) = linked()
        phone.press(home.desk, LinkSwitch.TAKES, on = false)
        assertEquals(json("""{"hub":"$KILN","takes":false}"""), home.desk.calls("switch").last())
        assertEquals(json("""{"computer":"$DESK"}"""), home.lamp.calls("end").single())
        assertEquals(emptySet<String>(), home.lamp.to.keys)
        phone.press(home.desk, LinkSwitch.TAKES)
        assertEquals(setOf(DESK), home.lamp.to.keys)
        phone.press(home.lamp, LinkSwitch.USES, on = false)
        assertEquals(json("""{"hub":"$KILN","uses":false}"""), home.lamp.calls("switch").last())
        assertEquals(json("""{"computer":"$LAMP"}"""), home.desk.calls("end").single())
        assertEquals(emptySet<SwitchAt>(), phone.picture.toSwitchOff)
    }

    @Test
    fun oneThatIsAwayIsSwitchedOffBeforeAnythingElseWhenItComesBack() = runTest {
        val (home, phone) = linked()
        home.desk.fake.drop()
        phone.run()
        phone.press(home.desk, LinkSwitch.TAKES, on = false)
        assertEquals(
            json("""{"computer":"$DESK","out":true}"""),
            home.lamp.calls("end").single(),
        )
        assertEquals(setOf(SwitchAt(DESK, LinkSwitch.TAKES)), phone.picture.toSwitchOff)
        val before = home.desk.changes().size
        val restarted = phone(home, phone.storage)
        home.desk.fake.connect()
        restarted.run()
        assertEquals(listOf("switch"), home.desk.changes().drop(before).distinct())
        assertFalse(home.desk.takes)
        assertEquals(1, home.lamp.calls("join").size)
        assertEquals(emptySet<SwitchAt>(), restarted.picture.toSwitchOff)
        assertEquals("only a press allows", 0, home.lamp.calls("allow").size)
    }

    @Test
    fun oneThatUsedOthersIsKeptApartToo() = runTest {
        val (home, phone) = linked()
        home.lamp.fake.drop()
        phone.run()
        phone.press(home.lamp, LinkSwitch.USES, on = false)
        assertEquals(
            json("""{"computer":"$LAMP","out":true}"""),
            home.desk.calls("end").single(),
        )
    }

    @Test
    fun aPhoneWithAnOlderStateDoesNotLinkAgain() = runTest {
        val (home, phone) = linked()
        val older = phone(home, MemoryStorage(phone.storage.texts.toMutableMap()))
        home.desk.fake.drop()
        phone.run()
        phone.press(home.desk, LinkSwitch.TAKES, on = false)
        phone.linked.update(emptyList())
        val joined = home.lamp.calls("join").size
        home.desk.fake.connect()
        older.run()
        assertTrue(SwitchAt(DESK, LinkSwitch.TAKES) in older.picture.confirmed)
        assertTrue("it still says that it takes work", home.desk.takes)
        assertEquals(joined, home.lamp.calls("join").size)
        assertEquals(0, home.lamp.calls("allow").size)
        assertEquals("only the press turned it on", 1, home.desk.calls("switch").size)
    }

    @Test
    fun oneThatIsAwayCannotBeSwitchedOn() = runTest {
        val (home, phone) = connected()
        home.desk.fake.drop()
        phone.run()
        phone.press(home.desk, LinkSwitch.TAKES)
        home.desk.fake.connect()
        phone.run()
        assertEquals(emptyList<String>(), home.desk.changes())
    }

    @Test
    fun aPressAllowsBothSidesAgainAndThenSwitchesOnAndLinks() = runTest {
        val home = Home(this)
        home.lamp.out += DESK
        home.desk.out += LAMP
        val (_, phone) = connected(home)
        phone.press(home.lamp, LinkSwitch.USES)
        assertEquals(listOf("allow", "switch"), home.lamp.changes())
        assertEquals(json("""{"computer":"$LAMP"}"""), home.desk.calls("allow").single())
        phone.press(home.desk, LinkSwitch.TAKES)
        assertEquals(1, home.lamp.calls("join").size)
    }

    @Test
    fun aPressLeavesThoseApartThatAreStillToBeSwitchedOff() = runTest {
        val (home, phone) = linked()
        home.desk.fake.drop()
        phone.run()
        phone.press(home.desk, LinkSwitch.TAKES, on = false)
        phone.press(home.lamp, LinkSwitch.USES, on = false)
        phone.press(home.lamp, LinkSwitch.USES)
        assertEquals(setOf(DESK), home.lamp.out)
        assertEquals(0, home.lamp.calls("allow").size)
    }

    @Test
    fun oneThatIsKeptApartIsNotLinkedByAConfirmation() = runTest {
        val home = Home(this)
        home.lamp.uses = true
        home.desk.takes = true
        home.desk.out += LAMP
        val (_, phone) = connected(home)
        phone.linked.confirm(
            setOf(SwitchAt(LAMP, LinkSwitch.USES), SwitchAt(DESK, LinkSwitch.TAKES))
        )
        phone.run()
        home.nothingLinked()
    }

    @Test
    fun aComputerThatLeavesTheHubLosesItsLinks() = runTest {
        val (home, phone) = linked()
        assertTrue(phone.linked.remove(NamedComputer(DESK, "desk")))
        phone.run()
        assertEquals(json("""{"computer":"$DESK"}"""), home.lamp.calls("end").first())
        assertEquals(emptySet<String>(), home.lamp.to.keys)
        assertEquals(emptySet<String>(), home.desk.from.keys)
        assertEquals(setOf(SwitchAt(LAMP, LinkSwitch.USES)), phone.picture.confirmed)
    }

    @Test
    fun aLinkThatFailsIsTriedOnceAndSaysWhyWhereThePersonCanHelp() = runTest {
        val home = Home(this)
        val works = home.desk.admission
        home.desk.admission = """{"state":"failed","message":"No SSH server.","command":"start"}"""
        val (_, phone) = connected(home)
        phone.press(home.lamp, LinkSwitch.USES)
        phone.press(home.desk, LinkSwitch.TAKES)
        repeat(3) { home.desk.tell() }
        phone.run()
        assertEquals(1, home.desk.calls("admit").size)
        val problem = JoinProblem("No SSH server.", "start")
        assertEquals(mapOf(DESK to listOf(problem)), phone.picture.failed)
        home.desk.admission = works
        phone.linked.again(DESK)
        phone.run()
        assertEquals(1, home.lamp.calls("join").size)
        assertEquals(emptyMap<String, List<JoinProblem>>(), phone.picture.failed)
    }

    @Test
    fun aMomentWithoutRoomPassesByItself() = runTest {
        val home = Home(this)
        val works = home.desk.admission
        home.desk.admission = """{"state":"failed","message":"Wait.","waitMs":15000}"""
        val (_, phone) = connected(home)
        phone.press(home.lamp, LinkSwitch.USES)
        phone.press(home.desk, LinkSwitch.TAKES)
        assertEquals(emptyMap<String, List<JoinProblem>>(), phone.picture.failed)
        home.desk.admission = works
        testScheduler.advanceTimeBy(14_999.milliseconds)
        assertEquals(1, home.desk.calls("admit").size)
        testScheduler.advanceTimeBy(2.milliseconds)
        assertEquals(1, home.lamp.calls("join").size)
    }

    @Test
    fun aPairWithTwoKeysOrWithoutAWayIsLinkedAnew() = runTest {
        val (home, phone) = linked()
        home.desk.from[LAMP] = FOREIGN
        home.desk.tell()
        phone.run()
        assertEquals(2, home.lamp.calls("join").size)
        assertEquals(KEY, home.desk.from[LAMP])
        home.lamp.toState = "new"
        home.lamp.tell()
        phone.run()
        repeat(3) { home.lamp.tell() }
        phone.run()
        assertEquals(3, home.lamp.calls("join").size)
    }

    private fun aLostComputerIsToldOfAgain(state: String) = runTest {
        val (home, phone) = linked()
        home.lamp.toState = state
        repeat(3) { home.lamp.tell() }
        phone.run()
        assertEquals(2, home.lamp.calls("join").size)
        home.desk.fake.drop()
        home.desk.address = Address("192.0.2.99", 22)
        home.desk.fake.connect()
        phone.run()
        assertEquals(3, home.lamp.calls("join").size)
        assertTrue("192.0.2.99" in home.lamp.calls("join").last().toString())
        repeat(3) { for (one in home.all) one.tell() }
        phone.run()
        assertEquals(3, home.lamp.calls("join").size)
        assertEquals(mapOf(DESK to KEY), home.lamp.to)
    }

    @Test
    fun aLinkedComputerThatCannotBeReachedIsToldOfAgainOnceForEachPairOfConnections() =
        aLostComputerIsToldOfAgain("unreachable")

    @Test
    fun aLinkedComputerWithAnotherHostKeyIsToldOfAgainOnceForEachPairOfConnections() =
        aLostComputerIsToldOfAgain("other-key")

    @Test
    fun aLineThatOpensWhileThePhoneAsksIsLeftAlone() = runTest {
        val (home, phone) = linked()
        val admitted = home.desk.fake.stall("computerLinks.admit")
        home.lamp.toState = "unreachable"
        home.lamp.tell()
        phone.run()
        home.lamp.toState = "open"
        home.lamp.tell()
        admitted.complete(Unit)
        phone.run()
        assertEquals(2, home.desk.calls("admit").size)
        assertEquals(1, home.lamp.calls("join").size)
        assertEquals(emptyMap<String, List<JoinProblem>>(), phone.picture.failed)
    }

    @Test
    fun aLostComputerIsNotToldOfWithoutAPressOrAConfirmationOnThisPhone() = runTest {
        val home = Home(this)
        home.lamp.uses = true
        home.lamp.to[DESK] = KEY
        home.lamp.toState = "unreachable"
        home.desk.takes = true
        home.desk.from[LAMP] = KEY
        val (_, phone) = connected(home)
        home.nothingLinked()
        phone.linked.confirm(setOf(SwitchAt(LAMP, LinkSwitch.USES)))
        phone.run()
        home.nothingLinked()
        phone.linked.confirm(setOf(SwitchAt(DESK, LinkSwitch.TAKES)))
        phone.run()
        assertEquals(1, home.lamp.calls("join").size)
    }

    @Test
    fun withoutAPinnedKeyNothingIsOpened() = runTest {
        val home = Home(this)
        home.desk.hostKeys = emptyList()
        val (_, phone) = connected(home)
        phone.press(home.lamp, LinkSwitch.USES)
        phone.press(home.desk, LinkSwitch.TAKES)
        home.nothingLinked()
        assertEquals(setOf(DESK), phone.picture.failed.keys)
    }

    @Test
    fun anOldServerIsNamedAndAskedNothing() = runTest {
        val home = Home(this)
        home.desk.fake.features = listOf(Hub.FEATURE)
        val (_, phone) = connected(home)
        phone.press(home.desk, LinkSwitch.TAKES)
        phone.press(home.lamp, LinkSwitch.USES)
        assertEquals(setOf(DESK), phone.picture.old)
        assertEquals(0, home.desk.fake.calls.count { it.method.startsWith("computerLinks.") })
    }

    @Test
    fun aPressThatFailsSaysWhyAndConfirmsNothing() = runTest {
        val (home, phone) = connected()
        home.desk.fake.failNext("computerLinks.switch", "failed", "The disk is full.")
        phone.press(home.desk, LinkSwitch.TAKES)
        assertEquals(mapOf(DESK to "The disk is full."), phone.picture.refused)
        assertEquals(emptySet<SwitchAt>(), phone.picture.confirmed)
        assertEquals(emptyMap<SwitchAt, Boolean>(), phone.picture.changing)
    }
}
