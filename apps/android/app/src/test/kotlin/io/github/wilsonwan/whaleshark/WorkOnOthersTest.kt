package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.hub.JoinProblem
import io.github.wilsonwan.whaleshark.hub.LinkedPicture
import io.github.wilsonwan.whaleshark.hub.SwitchAt
import io.github.wilsonwan.whaleshark.protocol.ComputerLinkState
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.LinkSwitch
import io.github.wilsonwan.whaleshark.protocol.LinkedTo
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val KILN = "11111111-1111-4111-8111-111111111111"
private const val LAMP = "22222222-2222-4222-8222-222222222222"
private const val ATTIC = "33333333-3333-4333-8333-333333333333"
private const val KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="

private const val CONTROLS_ALL =
    "Whoever controls the hub can then start work on your other computers."

class WorkOnOthersTest : ComputersFixture() {
    private val ids = linkedMapOf("Kiln" to KILN, "Lamp" to LAMP, "Attic" to ATTIC)
    private val on = mutableMapOf<String, MutableSet<String>>()

    private fun machine(name: String, id: String) = buildJsonObject {
        put("id", "server")
        put("seq", 5)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            put("hostName", name.lowercase())
            put("icon", "")
            put("serverId", id)
        }
    }

    private fun hubState(id: String) = buildJsonObject {
        put("hub", KILN)
        put("stays", "on")
        putJsonArray("removed") {}
        if (id == KILN)
            putJsonArray("members") {
                for (member in listOf(LAMP, ATTIC)) addJsonObject {
                    put("computer", member)
                    put("name", "x")
                    put("key", KEY)
                    put("lastAt", JsonNull)
                }
            }
        else
            putJsonObject("link") {
                put("key", KEY)
                put("state", "reached")
            }
    }

    private fun linkState(id: String) = buildJsonObject {
        put("hub", KILN)
        for (switch in listOf("uses", "takes")) put(switch, switch in on[id].orEmpty())
        for (list in listOf("to", "from", "out")) putJsonArray(list) {}
    }

    /** Kiln is the hub. */
    private suspend fun TestScope.open(old: String? = null): Map<String, FakeMachine> {
        val fakes =
            computers(
                *ids.map { (name, id) -> name to listOf(machine(name, id)) }.toTypedArray(),
                off = ids.keys,
            )
        for ((name, fake) in fakes) {
            val id = ids.getValue(name)
            fake.features += Hub.FEATURE
            if (name != old) fake.features += ComputerLinks.FEATURE
            fake.answers("hub.subscribe") { hubState(id) }
            fake.answers("computerLinks.subscribe") { linkState(id) }
            fake.answers("computerLinks.switch") { params ->
                for (switch in listOf("uses", "takes")) params[switch]?.let {
                    val all = on.getOrPut(id) { mutableSetOf() }
                    if (it.jsonPrimitive.boolean) all += switch else all -= switch
                }
                JsonObject(emptyMap())
            }
            fake.connect()
        }
        settle()
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shell.machines.value.orEmpty().count { it.serverId != null } == 3
        }
        compose.runOnIdle { app.hub.choice.choose(KILN) }
        settle()
        openSettings("hub")
        settle()
        return fakes
    }

    private suspend fun TestScope.hears(fakes: Map<String, FakeMachine>, name: String) {
        val state = linkState(ids.getValue(name))
        fakes.getValue(name).emit(Event(ComputerLinks.CHANGED, state))
        settle()
    }

    private fun row(name: String) = tag(name).performScrollTo()

    private fun FakeMachine.switches() =
        calls.filter { it.method == "computerLinks.switch" }.map { it.params.toString() }

    @Test
    fun bothSwitchesAreOffAtFirstAndAPressSwitchesOneOn() = runTest {
        val fakes = open()
        for (id in ids.values) for (switch in listOf("uses", "takes")) row("links-$switch-$id")
            .assertIsOff()
            .assertIsEnabled()
        row("links-uses-$KILN").assertTextContains(CONTROLS_ALL)
        compose
            .onNodeWithText("It cannot start, read or change anything there.", substring = true)
            .assertExists()
        assertControls()
        row("links-takes-$LAMP").performClick()
        settle()
        hears(fakes, "Lamp")
        row("links-takes-$LAMP").assertIsOn().assertIsEnabled()
        tag("links-confirm-$LAMP").assertDoesNotExist()
        assertEquals(
            listOf("""{"hub":"$KILN","takes":true}"""),
            fakes.getValue("Lamp").switches(),
        )
    }

    @Test
    fun whatAnotherDeviceSwitchedOnIsAskedAndOneThatIsAwayCanOnlyBeSwitchedOff() = runTest {
        on[LAMP] = mutableSetOf("uses")
        val fakes = open(old = "Attic")
        tag("links-uses-$ATTIC").assertDoesNotExist()
        row("links-$ATTIC").assert(hasAnyDescendant(hasText("Its server is too old")))
        row("links-uses-$LAMP").assertIsOn()
        row("links-question-$LAMP")
            .assertTextEquals(
                "Switched on from another device. This phone does not link it before you say so."
            )
        assertControls()
        row("links-confirm-$LAMP").performClick()
        settle()
        tag("links-confirm-$LAMP").assertDoesNotExist()
        fakes.getValue("Lamp").drop()
        settle()
        row("links-takes-$LAMP").assertIsOff().assertIsNotEnabled()
        row("links-uses-$LAMP").assertIsOn().assertIsEnabled().performClick()
        settle()
        row("links-uses-$LAMP").assertIsOff().assertIsNotEnabled()
        assertEquals(emptyList<String>(), fakes.getValue("Lamp").switches())
        fakes.getValue("Lamp").connect()
        settle()
        assertEquals(
            listOf("""{"hub":"$KILN","uses":false}"""),
            fakes.getValue("Lamp").switches(),
        )
    }

    private val lamp = NamedComputer(LAMP, "Lamp")

    private fun state(
        hub: String? = KILN,
        uses: Boolean = false,
        takes: Boolean = false,
        closed: String? = null,
        to: List<LinkedTo> = emptyList(),
        problem: String? = null,
    ) = ComputerLinkState(hub, uses, takes, closed, to, emptyList(), emptySet(), problem)

    private fun lamp(picture: LinkedPicture) =
        linkedPlaces(NamedComputer(KILN, "Kiln"), listOf(lamp), picture).last()

    @Test
    fun aComputerThatCannotTakeWorkSaysWhy() {
        val why = "Computers in the Linux of a Windows computer cannot take work yet."
        val (uses, takes) = lamp(LinkedPicture(mapOf(LAMP to state(closed = why)))).switches
        assertTrue(uses.enabled)
        assertNull(uses.detail)
        assertFalse(takes.enabled)
        assertEquals(why, takes.detail)
    }

    @Test
    fun everyProblemIsUnderItsComputer() {
        val to = LinkedTo(KILN, "Kiln", KEY, "unreachable", "Kiln cannot be reached now.")
        val failed = JoinProblem("No SSH server.", "start it")
        val place =
            lamp(
                LinkedPicture(
                    mapOf(LAMP to state(uses = true, to = listOf(to), problem = "A key is left.")),
                    failed = mapOf(LAMP to listOf(failed)),
                    refused = mapOf(LAMP to "The disk is full."),
                )
            )
        assertEquals(
            listOf(
                failed,
                JoinProblem("The disk is full."),
                JoinProblem("A key is left."),
                JoinProblem("Kiln cannot be reached now."),
            ),
            place.problems,
        )
        assertTrue(place.retry)
    }

    @Test
    fun nothingIsOfferedThatCannotWorkNow() {
        val unaware = lamp(LinkedPicture(mapOf(LAMP to state(hub = null))))
        assertEquals("It does not know of the hub yet", unaware.text)
        assertTrue(unaware.switches.none { it.enabled })
        val looking = lamp(LinkedPicture(looking = setOf(LAMP)))
        assertTrue(looking.switches.none { it.enabled })
        assertTrue(lamp(LinkedPicture()).switches.none { it.enabled || it.on })
        val at = SwitchAt(LAMP, LinkSwitch.TAKES)
        val asked = lamp(LinkedPicture(mapOf(LAMP to state()), changing = mapOf(at to true)))
        val takes = asked.switches.single { it.at == at }
        assertEquals(true to false, takes.on to takes.enabled)
        assertEquals(emptySet<SwitchAt>(), asked.unconfirmed)
        val link = LinkedTo(LAMP, "Lamp", KEY, "open", null)
        val listed = LinkedPicture(mapOf(KILN to state(uses = true, to = listOf(link))))
        assertEquals(listOf(at), lamp(listed).switches.filter { it.on && it.enabled }.map { it.at })
    }
}
