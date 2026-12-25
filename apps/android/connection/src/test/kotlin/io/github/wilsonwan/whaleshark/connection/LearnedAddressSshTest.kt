package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyUnknown
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.SignInNeeded
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import java.net.InetAddress
import java.net.ServerSocket
import java.security.KeyPair
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SERVER = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10"

class LearnedAddressSshTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private lateinit var ways: LearnedWays
    private val server = ScriptedServer().apply { id = SERVER }
    private val computer = ed25519Pair()
    private val machines = mutableListOf<TestSshServer>()

    /** It takes connections and never says anything, as an address in another network may. */
    private lateinit var silent: ServerSocket

    private val nowhere
        get() = Address("127.0.0.1", silent.localPort)

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
        ways = LearnedWays(temporary.newFolder("ways"))
        silent = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    }

    @After
    fun stop() {
        phone.close()
        machines.forEach { it.awaitNoSessions() }
        phone.awaitNothingRunning()
        machines.forEach { it.close() }
        silent.close()
        phone.prompts.askedNothing()
    }

    private fun ssh(hostKey: KeyPair = computer, auth: ServerAuth = ServerAuth(none = true)) =
        TestSshServer(listOf(hostKey), auth, behaviour = server.behind()).also(machines::add)

    private fun parts() = phone.parts(learnedWays = ways, acceptsWay = { true })

    /** A connection that knows the computer at [given] and was told the addresses [told]. */
    private fun entry(given: Address, vararg told: Address, isKnown: Boolean = true) =
        phone.entry(given).also {
            if (isKnown) phone.knownHosts.trust(it.id, given, hostKeyOf(computer))
            ways.keep(it.id, Learned(SERVER, told.toList(), given))
        }

    private fun machine(entry: MachineEntry) = MachineConnection(entry, parts(), phone.scope)

    private fun sshTest(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    @Test
    fun aLearnedAddressLeadsThereWhileTheGivenOneIsSilent() = sshTest {
        val away = ssh()
        val entry = entry(nowhere, away.address)
        val machine = machine(entry)
        machine.start()
        machine.reaches<MachineState.Connected>()
        val target = checkNotNull(machine.currentAttach).target
        assertEquals(away.address, target.address)
        assertEquals(away.address, ways.of(entry.id).last)
        assertEquals(null, phone.knownHosts.find(entry.id, away.address))
        val result = machine.withSetup(false, target) { it.target.address }
        assertTrue(result.toString(), result is SetupResult.Completed)
    }

    @Test
    fun severalGivenAddressesAreTriedBesideEachOther() = sshTest {
        val away = ssh()
        val entry = phone.entry(nowhere).copy(addresses = listOf(nowhere, away.address))
        phone.pin(away)
        val machine = machine(entry)
        machine.start()
        machine.reaches<MachineState.Connected>()
        assertEquals(away.address, checkNotNull(machine.currentAttach).target.address)
    }

    @Test
    fun anotherMachineAtALearnedAddressIsNeverSignedInTo() = sshTest {
        val stranger = ssh(ed25519Pair(), ServerAuth(password = "hunter-22"))
        val away = ssh()
        val machine = machine(entry(nowhere, stranger.address, away.address))
        machine.connect()
        val connected = machine.reaches<MachineState.Connected>()
        assertEquals(away.address, checkNotNull(machine.currentAttach).target.address)
        assertEquals(emptyList<Any>(), connected.changedHostKeys)
        assertEquals(0, stranger.authCalls.get())
    }

    @Test
    fun aLearnedAddressThatWantsAPasswordIsPassedOver() = sshTest {
        val home = ssh(auth = ServerAuth(password = "hunter-22"))
        val away = ssh()
        val machine = machine(entry(nowhere, home.address, away.address))
        machine.connect()
        machine.reaches<MachineState.Connected>()
        assertEquals(away.address, checkNotNull(machine.currentAttach).target.address)
    }

    @Test
    fun noHostKeyIsLearnedFromAServer() = sshTest {
        val away = ssh()
        val entry = entry(nowhere, away.address, isKnown = false)
        val result = phone.attacher().attachVerified(entry, away.address, true, road = learned())
        assertEquals(AttachResult.NeedsPerson(HostKeyUnknown(away.address)), result.result)
        assertEquals(0, away.sessionsOpened.get())
    }

    private fun learned() = Road(SshlibClient(), isLearned = true)

    @Test
    fun aCheckOfALearnedAddressAsksNothing() = sshTest {
        val home = ssh(auth = ServerAuth(password = "hunter-22"))
        val away = ssh()
        val entry = entry(nowhere, home.address, away.address)
        val attacher = phone.attacher()
        assertEquals(
            AddressCheck(
                home.address,
                CheckStep.SignIn,
                AttachResult.NeedsPerson(SignInNeeded),
            ),
            attacher.check(entry, home.address, isLearned = true),
        )
        assertEquals(
            AddressCheck(away.address, null),
            attacher.check(entry, away.address, isLearned = true),
        )
    }

    @Test
    fun aQuietLineTakesALearnedAddress() = sshTest {
        server.computer =
            ListedComputer(
                SERVER,
                "Kiln",
                user = "sam",
                addresses = emptyList(),
                hostKeys = emptyList(),
            )
        val away = ssh()
        val entry = entry(nowhere, away.address)
        val line = QuietLine(parts(), emptyList())
        assertEquals(QuietEnd.Done, line.hold(entry) { assertTrue(it.answers()) })
        assertEquals(QuietEnd.Done, line.hold(entry) { assertTrue(it.answers()) })
        assertEquals(2, away.sessionsOpened.get())
    }
}
