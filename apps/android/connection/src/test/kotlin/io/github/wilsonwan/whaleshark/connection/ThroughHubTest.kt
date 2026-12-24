package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyChanged
import io.github.wilsonwan.whaleshark.protocol.PortRefusedException
import io.github.wilsonwan.whaleshark.protocol.PortStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.measureTime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val DESK = "3d2c6a30-5e19-4b47-a9fc-2b4d6f8e0c32"
private const val BENCH = "machine-1"

private class SocketStream(private val socket: Socket) : PortStream {
    override suspend fun read(): ByteArray? =
        withContext(Dispatchers.IO) {
            val bytes = ByteArray(16384)
            val count = socket.getInputStream().read(bytes)
            if (count < 0) null else bytes.copyOf(count)
        }

    override suspend fun write(bytes: ByteArray) =
        withContext(Dispatchers.IO) { socket.getOutputStream().write(bytes) }

    override suspend fun end() = socket.shutdownOutput()

    override fun close() = socket.close()
}

class ThroughHubTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val server = ScriptedServer()
    private val machines = mutableListOf<TestSshServer>()
    private val ways = HubWays()
    private val opened = CopyOnWriteArrayList<PortStream>()
    private var led: TestSshServer? = null

    /** Takes TCP connections and says nothing, as an address that another device has now. */
    private val silent = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val silentAddress = Address("127.0.0.1", silent.localPort)
    private val away = Address("127.0.0.1", 1)
    private val quick = AttachLimits(connectBeforeHub = 200.milliseconds)

    @Before
    fun start() {
        phone = AttachFixture(temporary)
        ways.open = { hub, computer ->
            assertEquals("kiln", hub)
            assertEquals(DESK, computer)
            val to = led ?: throw PortRefusedException("offline")
            SocketStream(Socket("127.0.0.1", to.port)).also { opened += it }
        }
    }

    @After
    fun stop() {
        phone.close()
        machines.forEach { it.awaitNoSessions() }
        phone.awaitNothingRunning()
        machines.forEach { it.close() }
        silent.close()
    }

    private fun desk(auth: ServerAuth = ServerAuth(none = true), setup: CommandBehaviour? = null) =
        TestSshServer(auth = auth, behaviour = server.behind(), setup = setup).also {
            machines += it
        }

    private fun leads(vararg computers: String) =
        ways.use(HubRoute("kiln", computers.toSet(), emptySet()), mapOf(BENCH to DESK))

    private fun machine(vararg addresses: Address, limits: AttachLimits = quick) =
        MachineConnection(
            phone.entry(addresses.first()).copy(addresses = addresses.toList()),
            phone.parts(limits, hubWays = ways),
            phone.scope,
        )

    private fun pin(server: TestSshServer, vararg addresses: Address) = addresses.forEach {
        phone.knownHosts.trust(BENCH, it, server.hostKey)
    }

    private fun sshTest(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    @Test
    fun aComputerThatDoesNotAnswerIsReachedThroughTheHub() = sshTest {
        val desk = desk()
        led = desk
        pin(desk, away)
        leads(DESK)
        val machine = machine(away)
        machine.start()
        assertTrue(machine.reaches<MachineState.Connected>().throughHub)
        assertEquals(away, machine.currentAttach?.target?.address)
        assertTrue(ways.isNeededBy(BENCH))
        assertTrue(phone.log.text().contains("through the hub, attached"))
        phone.prompts.askedNothing()
        machine.close()
        machine.reaches<MachineState.Idle>()
        assertFalse(ways.isNeededBy(BENCH))
    }

    private suspend fun measured(machine: MachineConnection): List<JsonObject> {
        var entries = emptyList<JsonObject>()
        machine.record.handOver { call ->
            entries = call.params.getValue("entries").jsonArray.map { it.jsonObject }
            true
        }
        return entries
    }

    private fun JsonObject.word(name: String) = this[name]?.jsonPrimitive?.content

    @Test
    fun theWayThroughTheHubIsMeasuredAsOneConnection() = sshTest {
        val desk = desk()
        led = desk
        pin(desk, silentAddress)
        leads(DESK)
        val machine = machine(away, silentAddress)
        machine.start()
        machine.reaches<MachineState.Connected>()
        val entries = measured(machine)
        assertEquals(
            listOf("reach", "sign_in", "attach", "hello", null),
            entries.map { it.word("step") },
        )
        assertEquals(1, entries.map { it.word("trace") }.toSet().size)
        assertTrue(entries.none { "error" in it })
        assertTrue(entries.first().word("seconds")!!.toDouble() >= 0.2)
        assertEquals("true", entries.last().word("throughHub"))
    }

    @Test
    fun aWayThatFailsEverywhereSaysTheReasonOfTheAddress() = sshTest {
        pin(desk(), silentAddress)
        leads(DESK)
        val machine = machine(silentAddress)
        machine.start()
        machine.reaches<MachineState.Failed>()
        val entries = measured(machine)
        assertEquals(listOf("reach", null), entries.map { it.word("step") })
        assertEquals(listOf("timeout", "timeout"), entries.map { it.word("error") })
        assertTrue(entries.none { "throughHub" in it })
    }

    @Test
    fun theAddressComesFirstAlsoWhenOnlyTheSecondOneAnswers() = sshTest {
        val desk = desk()
        led = desk
        pin(desk, silentAddress, desk.address)
        leads(DESK)
        val machine = machine(away, desk.address)
        machine.start()
        assertFalse(machine.reaches<MachineState.Connected>().throughHub)
        assertEquals(desk.address, machine.currentAttach?.target?.address)
        assertEquals(0, opened.size)
        assertFalse(ways.isNeededBy(BENCH))
    }

    @Test
    fun anAddressThatStaysSilentHasLittleTimeOnceTheHubLeadsThere() = sshTest {
        val desk = desk()
        led = desk
        pin(desk, silentAddress)
        leads()
        val machine = machine(silentAddress)
        machine.start()
        delay(400.milliseconds)
        assertTrue(machine.state.value is MachineState.Connecting)
        val took = measureTime {
            leads(DESK)
            assertTrue(machine.reaches<MachineState.Connected>().throughHub)
        }
        assertTrue("$took", took < 5.seconds)
    }

    @Test
    fun aConnectionThatWaitsIsTriedAtOnceWhenTheHubStartsToLeadThere() = sshTest {
        val desk = desk()
        led = desk
        pin(desk, away)
        val machine = machine(away)
        machine.start()
        repeat(3) {
            val failed = machine.reaches<MachineState.Failed>()
            machine.state.first { it != failed }
        }
        machine.reaches<MachineState.Failed>()
        assertFalse(ways.isNeededBy(BENCH))
        leads()
        leads(DESK)
        val took = measureTime {
            assertTrue(machine.reaches<MachineState.Connected>().throughHub)
        }
        assertTrue("$took", took < 2.seconds)
    }

    @Test
    fun anotherHostKeyThroughTheHubIsForThePersonAndIsNeverAskedAbout() = sshTest {
        val desk = desk()
        val known = desk()
        led = desk
        pin(known, away)
        leads(DESK)
        val machine = machine(away)
        machine.connect()
        val reason = machine.reaches<MachineState.NeedsPerson>().reason
        assertEquals(
            HostKeyChanged(away, known.hostKey.fingerprint, desk.hostKey.fingerprint),
            reason,
        )
        assertEquals(0, desk.authCalls.get())
        phone.prompts.askedNothing()
        assertFalse(ways.isNeededBy(BENCH))
    }

    @Test
    fun withoutAKnownHostKeyTheHubIsNoWay() = sshTest {
        led = desk()
        leads(DESK)
        val machine = machine(away)
        machine.connect()
        assertEquals(
            "$away refused the connection.",
            machine.reaches<MachineState.Failed>().message,
        )
        assertEquals(0, opened.size)
        phone.prompts.askedNothing()
    }

    @Test
    fun anotherKeyAtTheAddressIsNoReasonToGoThroughTheHub() = sshTest {
        val desk = desk()
        val other = desk()
        led = desk
        pin(desk, other.address, away)
        leads(DESK)
        val machine = machine(other.address, away)
        machine.start()
        assertTrue(machine.reaches<MachineState.NeedsPerson>().reason is HostKeyChanged)
        assertEquals(0, opened.size)
    }

    @Test
    fun addressesThatDoNotAnswerSayWhyAsWhenTheyAreTriedOneAfterTheOther() = sshTest {
        val closed = Address("localhost", 1)
        val wait = AttachLimits(connect = 1.seconds)
        leads()
        for ((addresses, kind) in
            listOf(
                listOf(away, closed) to UnreachableKind.Refused,
                listOf(silentAddress, closed) to UnreachableKind.Refused,
                listOf(closed, silentAddress) to UnreachableKind.TimeOut,
            )) {
            val machine = machine(*addresses.toTypedArray(), limits = wait)
            machine.start()
            val expected = AttachResult.Unreachable(addresses.last(), kind)
            assertEquals(expected.message, machine.reaches<MachineState.Failed>().message)
            val said = phone.log.text()
            assertTrue(said, said.contains("${addresses.last()}: unreachable: $kind"))
            machine.close()
            machine.reaches<MachineState.Idle>()
        }
    }

    @Test
    fun aHubThatDoesNotLeadThereAfterAllLeavesTheReasonOfTheAddress() = sshTest {
        pin(desk(), silentAddress)
        leads(DESK)
        val limits = AttachLimits(connect = 1.seconds, connectBeforeHub = 100.milliseconds)
        val machine = machine(silentAddress, limits = limits)
        val first = measureTime {
            machine.start()
            assertEquals(
                "$silentAddress did not answer in time.",
                machine.reaches<MachineState.Failed>().message,
            )
        }
        assertTrue("$first", first < 900.milliseconds)
        machine.state.first { it is MachineState.Connecting }
        val next = measureTime { machine.reaches<MachineState.Failed>() }
        assertTrue("the address has its full time again: $next", next > 900.milliseconds)
    }

    @Test
    fun aConnectionThroughTheHubStaysAndTheNextOneIsDirect() = sshTest {
        val desk = desk()
        led = desk
        val relay = LoopbackRelay(desk.address)
        relay.use {
            pin(desk, relay.address)
            leads(DESK)
            relay.target = silentAddress
            val machine = machine(relay.address)
            machine.start()
            val first = machine.reaches<MachineState.Connected>()
            assertTrue(first.throughHub)
            relay.target = desk.address
            machine.networkChanged()
            machine.foreground()
            delay(300.milliseconds)
            assertEquals(first, machine.state.value)
            opened.single().close()
            val second = machine.state.first { it is MachineState.Connected && it != first }
            assertFalse((second as MachineState.Connected).throughHub)
        }
    }

    @Test
    fun aSetupCommandTakesTheSameWay() = sshTest {
        val desk = desk(setup = { 0 })
        led = desk
        pin(desk, away)
        leads(DESK)
        val machine = machine(away)
        machine.start()
        machine.reaches<MachineState.Connected>()
        val target = checkNotNull(machine.currentAttach).target
        val result =
            machine.withSetup(person = false, required = target) { setup ->
                setup.run(byteArrayOf(), 5.seconds, {}, {}, {})
            }
        assertEquals(SetupResult.Completed(CommandResult.Exited(0)), result)
        assertEquals(2, opened.size)
    }

    @Test
    fun aComputerFromTheListOpensToThePhonesKeyThroughTheHub() = sshTest {
        val desk = desk(ServerAuth(publicKeys = listOf(phone.keys.getOrMake().blob)))
        led = desk
        leads(DESK)
        val door = ComputerDoor(ways.client(DESK), phone.keys)
        assertEquals(DoorResult.OPEN, door.knock("me", mapOf(away to desk.hostKey)))
        assertEquals(DoorResult.OTHER_KEY, door.knock("me", mapOf(away to desk().hostKey)))
        led = null
        assertEquals(DoorResult.UNREACHABLE, door.knock("me", mapOf(away to desk.hostKey)))
        launch { opened.forEach { it.close() } }
    }
}
