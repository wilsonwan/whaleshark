package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.ComputerDoor
import io.github.wilsonwan.whaleshark.connection.DoorResult
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.KnownHosts
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.connection.SoftwareSealer
import io.github.wilsonwan.whaleshark.connection.SshlibClient
import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOpening
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.ListedKey
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.saved.RealServers
import io.github.wilsonwan.whaleshark.saved.SettingsStorage
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import io.github.wilsonwan.whaleshark.saved.SocketMachine
import io.github.wilsonwan.whaleshark.saved.eventually
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import java.util.Base64
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private val featuresOfPhone = listOf(SavedSettings.FEATURE, Computers.FEATURE)

/** Phones and desktop apps with computers whose Whaleshark and SSH servers are real. */
class PhoneAndDesktopTest {
    @get:Rule val temporary = TemporaryFolder()

    private inner class World(val servers: RealServers, val scope: CoroutineScope) {
        val sockets = linkedMapOf<Int, String>()
        private val ports = mutableMapOf<String, Int>()

        suspend fun computer(name: String, lifetimeMs: Int? = null) {
            val told =
                servers
                    .ask("computer", *listOfNotNull(name, lifetimeMs).map(::json).toTypedArray())
                    .jsonObject
            val port = told.getValue("port").jsonPrimitive.int
            ports[name] = port
            sockets[port] = told.getValue("socket").jsonPrimitive.content
        }

        fun socket(computer: String) = sockets.getValue(ports.getValue(computer))

        suspend fun desktop(name: String, vararg knows: String) {
            servers.ask("device", json(name), JsonArray(knows.map(::json)))
        }

        suspend fun phone(name: String, vararg knows: String) =
            Phone(this, name).also { phone ->
                phone.settings.load()
                for (computer in knows) phone.connect(socket(computer))
            }

        suspend fun yes(command: String, vararg args: String) =
            servers.ask(command, *args.map(::json).toTypedArray()).jsonPrimitive.boolean

        suspend fun card(desktop: String) =
            eventually("a card on $desktop", { servers.ask("cards", desktop).jsonArray }) {
                    it.isNotEmpty()
                }
                .single()
                .jsonObject

        suspend fun noCard(desktop: String) =
            eventually("no card on $desktop", { servers.ask("cards", desktop).jsonArray }) {
                it.isEmpty()
            }

        suspend fun answer(desktop: String, letIn: Boolean) =
            servers.ask("answer", json(desktop), json(letIn))

        suspend fun state(desktop: String, suits: (JsonObject) -> Boolean) =
            eventually("the attempt of $desktop", { servers.ask("state", desktop).jsonObject }) {
                suits(it)
            }

        suspend fun hostKey(computer: String): HostKey {
            val (type, encoded) = servers.ask("hostKey", computer).jsonPrimitive.content.split(" ")
            return HostKey(type, Base64.getDecoder().decode(encoded))
        }
    }

    /** The phone app without its screens. Its session with a server does not go through SSH. */
    private inner class Phone(private val world: World, name: String) : Entrance {
        private val folder = temporary.newFolder()
        private val keys = PhoneKeys(folder, SoftwareSealer(), name)
        private val known = KnownHosts(folder)
        private val machines = linkedMapOf<String, Pair<String, MachineLink>>()
        private val device = Entrance.Device(name, Access.key(keys.getOrMake().publicKey))
        val settings = SharedSettings(NoStorage, world.scope)
        val others =
            OtherComputers(settings.computers, this, world.scope) { System.nanoTime() / 1_000_000 }
        val knocks = mutableListOf<DoorResult>()

        val connected
            get() = machines.size

        suspend fun connect(
            socket: String,
            features: List<String> = featuresOfPhone,
            between: (MachineLink) -> MachineLink = { it },
        ): String {
            val machine = SocketMachine(world.scope, socket, features)
            machine.connect()
            val id =
                machine.directory.snapshot
                    .mapNotNull { snapshot ->
                        snapshot.entities.values
                            .firstNotNullOfOrNull { it.data as? EntityData.Machine }
                            ?.serverId
                    }
                    .first()
            val link = between(machine)
            settings.follow(socket, link)
            machines[socket] = id to link
            tell()
            return socket
        }

        private fun tell() =
            others.update(
                machines.map { (socket, held) ->
                    OwnConnection(socket, held.first, held.second) { null }
                }
            )

        fun remove(computer: String) {
            machines -= world.socket(computer)
            tell()
        }

        override suspend fun device() = device

        override suspend fun join(computer: ListedComputer, letIn: Boolean): JoinResult {
            val listed =
                computer.hostKeys.map {
                    HostKey(it.type, Base64.getDecoder().decode(it.encoded))
                }
            val key =
                (if (letIn) listed else listed.filter { it in known.remembered(computer.id) })
                    .firstOrNull() ?: return JoinResult.NoAccess
            val pins = computer.addresses.associate { Address(it.address, it.port) to key }
            val result = ComputerDoor(SshlibClient(), keys).knock(computer.user, pins)
            knocks += result
            if (result == DoorResult.OTHER_KEY) return JoinResult.OtherKey
            if (result != DoorResult.OPEN) return JoinResult.NoAccess
            known.remember(computer.id, pins)
            val socket = world.sockets.getValue(computer.addresses.first().port)
            return JoinResult.Joined(connect(socket))
        }

        suspend fun listed(name: String) =
            eventually("$name on the list", { others.entries.value.find { it.name == name } }) {
                it != null
            }!!

        suspend fun ask(name: String): Connecting {
            others.connect(listOf(listed(name)))
            return others.connecting.value!!
        }

        suspend fun card() =
            eventually("a card", { others.answering.cards.value }) { it.isNotEmpty() }.single()
    }

    private object NoStorage : SettingsStorage {
        override suspend fun load() = emptyMap<String, String>()

        override fun save(key: String, text: String?) = Unit
    }

    private suspend inline fun <reified T : ConnectStep> Connecting.reach(
        crossinline suits: (T) -> Boolean = { true }
    ) = eventually("${T::class.simpleName}", { state.value.step }) { it is T && suits(it) } as T

    private suspend fun Connecting.number() =
        reach<ConnectStep.Asking> { it.number != null }.number!!

    private fun world(test: suspend World.() -> Unit) {
        val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
        thread.use {
            val scope = CoroutineScope(thread + SupervisorJob())
            RealServers("android-computers.ts").use { servers ->
                runBlocking {
                    val hasSshd = servers.ask("hasSshd").jsonPrimitive.boolean
                    assumeTrue(hasSshd || System.getenv("CI") != null)
                    withContext(thread) { World(servers, scope).test() }
                }
                scope.cancel()
            }
        }
    }

    @Test
    fun aDesktopAppLetsThePhoneInAfterBothComparedTheNumber() = world {
        computer("Lathe")
        computer("Kiln")
        desktop("Anvil", "Lathe", "Kiln")
        val phone = phone("Pixel 6", "Lathe")

        val refused = phone.ask("Kiln")
        refused.number()
        card("Anvil")
        answer("Anvil", letIn = false)
        assertEquals(Ending.REFUSED, refused.reach<ConnectStep.Ended>().end)

        phone.ask("Kiln").number()
        card("Anvil")
        phone.others.stop()
        noCard("Anvil")
        assertFalse(yes("letsIn", "Kiln"))

        val notSame = phone.ask("Kiln")
        notSame.number()
        card("Anvil")
        answer("Anvil", letIn = true)
        notSame.reach<ConnectStep.Comparing>()
        notSame.compared(false)
        assertEquals(Ending.NOT_SAME, notSame.reach<ConnectStep.Ended>().end)
        assertEquals(emptyList<DoorResult>(), phone.knocks)

        val asking = phone.ask("Kiln")
        val number = asking.number()
        val card = card("Anvil")
        assertEquals(json(number), card["number"])
        assertEquals(json("Pixel 6"), card["name"])
        answer("Anvil", letIn = true)
        asking.reach<ConnectStep.Comparing>()
        asking.compared(true)
        assertEquals(Ending.CONNECTED, asking.reach<ConnectStep.Ended>().end)
        assertTrue(yes("letsIn", "Kiln"))
        assertFalse(yes("letsIn", "Lathe"))
        assertEquals(emptyList<ListedComputer>(), phone.others.entries.value)

        phone.remove("Kiln")
        val again = phone.ask("Kiln")
        assertEquals(Ending.CONNECTED, again.reach<ConnectStep.Ended>().end)
        assertFalse(again.hasAsked)
        assertEquals(listOf(DoorResult.OPEN, DoorResult.OPEN), phone.knocks)
    }

    @Test
    fun aPhoneLetsADesktopAppAndAnotherPhoneIn() = world {
        computer("Lathe")
        computer("Kiln")
        val phone = phone("Pixel 6", "Lathe", "Kiln")
        desktop("Bellows", "Lathe")
        eventually("Kiln on the desktop", { yes("sees", "Bellows", "Kiln") }) { it }
        servers.ask("connect", json("Bellows"), json("Kiln"))
        val card = phone.card()
        assertEquals("Bellows", card.name)
        assertEquals(listOf("Kiln"), card.computers)
        state("Bellows") { it["number"] == json(card.number) }
        assertFalse(yes("letsIn", "Kiln"))
        phone.others.answering.answer(card.id, letIn = true)
        state("Bellows") { it["step"] == json("comparing") }
        servers.ask("compared", json("Bellows"), json(true))
        eventually("the desktop connected", { yes("isConnected", "Bellows", "Kiln") }) { it }
        servers.ask("close", "Bellows")

        val second = phone("Pixel 9", "Lathe")
        val asking = second.ask("Kiln")
        val number = asking.number()
        val other = phone.card()
        assertEquals("Pixel 9", other.name)
        assertEquals(number, other.number)
        phone.others.answering.answer(other.id, letIn = true)
        asking.reach<ConnectStep.Comparing>()
        asking.compared(true)
        assertEquals(Ending.CONNECTED, asking.reach<ConnectStep.Ended>().end)
        assertEquals(2, second.connected)
    }

    @Test
    fun anotherHostKeyAtTheAddressIsNotConnectedTo() = world {
        computer("Lathe")
        computer("Kiln")
        desktop("Anvil", "Lathe", "Kiln")
        val phone = phone("Pixel 6", "Lathe")
        val asking = phone.ask("Kiln")
        asking.number()
        card("Anvil")
        answer("Anvil", letIn = true)
        asking.reach<ConnectStep.Comparing>()
        val before = hostKey("Kiln")
        servers.ask("takeOver", "Kiln")
        assertNotEquals(before, hostKey("Kiln"))
        asking.compared(true)
        assertEquals(Ending.PROBLEMS, asking.reach<ConnectStep.Ended>().end)
        assertEquals(listOf(ProblemAt("Kiln", Problem.OtherKey)), asking.state.value.problems)
        assertEquals(1, phone.connected)
    }

    @Test
    fun aRequestEndsWithoutAnAnswerAndAnOlderServerCarriesNone() = world {
        computer("Lathe", lifetimeMs = 2000)
        computer("Kiln")
        desktop("Anvil", "Lathe", "Kiln")
        val phone = phone("Pixel 6", "Lathe")
        val asking = phone.ask("Kiln")
        asking.number()
        card("Anvil")
        assertEquals(Ending.EXPIRED, asking.reach<ConnectStep.Ended>().end)
        noCard("Anvil")

        phone.connect(socket("Lathe"), listOf(SavedSettings.FEATURE))
        val old = phone.ask("Kiln")
        assertEquals(Ending.OLD_SERVERS, old.reach<ConnectStep.Ended>().end)
        assertFalse(yes("letsIn", "Kiln"))
    }

    /** A server in between that puts a key of its own in place of the asking device's. */
    private class SwappingKeys(real: MachineLink, private val hostKey: HostKey) :
        MachineLink by real {
        private val own = mutableMapOf<JsonElement, AccessOpening>()
        private val random = Access.random()

        private fun swapped(request: JsonObject): JsonObject {
            val opening =
                own.getOrPut(request.getValue("request")) {
                    val key = ListedKey(hostKey.type, base64(hostKey.blob))
                    AccessOpening(
                        random,
                        random,
                        "Bellows",
                        request.getValue("computers").jsonArray.map {
                            AccessOpening.Asked(it.jsonPrimitive.content, listOf(key))
                        },
                    )
                }
            val value = request["opened"]?.jsonObject?.get("value")?.jsonPrimitive?.contentOrNull
            val opened = value?.let {
                val shown = Access.open("0".repeat(32), it, opening).params
                mapOf("opened" to JsonObject(shown - "request"))
            }
            return JsonObject(
                request + ("commitment" to json(opening.commitment())) + opened.orEmpty()
            )
        }

        override val events =
            real.events.map { event ->
                if (event.name != Access.CHANGED) event
                else {
                    val requests = event.data.jsonObject.getValue("requests").jsonArray
                    val swapped = JsonArray(requests.map { swapped(it.jsonObject) })
                    Event(event.name, JsonObject(mapOf("requests" to swapped)))
                }
            }
    }

    @Test
    fun theNumbersDifferWhenTheServerInBetweenSwapsTheKey() = world {
        computer("Lathe")
        computer("Kiln")
        val phone = phone("Pixel 6", "Kiln")
        val hostKey = hostKey("Kiln")
        phone.connect(socket("Lathe")) { SwappingKeys(it, hostKey) }
        desktop("Bellows", "Lathe")
        eventually("Kiln on the desktop", { yes("sees", "Bellows", "Kiln") }) { it }
        servers.ask("connect", json("Bellows"), json("Kiln"))
        val card = phone.card()
        val number = state("Bellows") { "number" in it }.getValue("number")
        assertNotEquals(number, json(card.number))
        phone.others.answering.answer(card.id, letIn = false)
        state("Bellows") { it["end"] == json("refused") }
    }
}

private fun base64(bytes: ByteArray) = Base64.getEncoder().encodeToString(bytes)

private fun json(value: Any): JsonElement =
    when (value) {
        is Boolean -> JsonPrimitive(value)
        is Number -> JsonPrimitive(value)
        else -> JsonPrimitive(value.toString())
    }
