package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.HOME
import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.TAILNET
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyChanged
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyUnknown
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.SignInNeeded
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.Bye
import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.ListedAddress
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.Request
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SERVER = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10"
private const val OTHER = "8c3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5"
private val MOVED = Address("192.168.7.4", 22)

class LearnedAddressesTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var fixture: AttachFixture
    private lateinit var ways: LearnedWays
    private val entry = MachineEntry("machine-1", "Workbench", "me", listOf(HOME))

    @Before
    fun makeFixture() {
        fixture = AttachFixture(temporary)
        ways = LearnedWays(temporary.newFolder("ways"))
    }

    @After
    fun stop() {
        fixture.close()
        fixture.prompts.askedNothing()
    }

    private fun phoneTest(body: suspend TestScope.(FakePhone) -> Unit) = runTest {
        val phone = FakePhone(this, fixture, ways)
        phone.server.id = SERVER
        body(phone)
        phone.end()
    }

    private fun FakePhone.tells(vararg addresses: Address, id: String = SERVER) {
        server.greeting = Hello(1, listOf(Computers.FEATURE), AppInfo("whaleshark-server", "3.2.1"))
        server.computer =
            ListedComputer(
                id,
                "Kiln",
                user = "sam",
                addresses = addresses.map { ListedAddress(it.host, it.port) },
                hostKeys = emptyList(),
            )
    }

    private val MachineConnection.learned
        get() = ways.value.filter { it.isLearned }.map { it.address }

    private suspend fun FakePhone.next() = attempts.receive()

    private fun FakeAttempt.isUnreachable() =
        end(AttachResult.Unreachable(address, UnreachableKind.TimeOut))

    private suspend fun FakePhone.connect(machine: MachineConnection, at: Address) {
        val attempt = next()
        assertEquals(at, attempt.address)
        attach(attempt)
        machine.reaches<MachineState.Connected>()
        settle()
    }

    @Test
    fun theAddressesThatAServerTellsAreKeptAndFollowIt() = phoneTest { phone ->
        phone.tells(HOME, TAILNET)
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, HOME)
        assertEquals(
            listOf(
                Way(HOME, WayKind.Local),
                Way(TAILNET, WayKind.Tailscale, isLearned = true),
            ),
            machine.ways.value,
        )
        assertEquals(Learned(SERVER, listOf(TAILNET), HOME), ways.of(entry.id))

        phone.tells(MOVED, TAILNET)
        phone.link.send(phone.server.computerChanged())
        phone.settle()
        assertEquals(listOf(MOVED, TAILNET), machine.learned)
        assertEquals(listOf(MOVED, TAILNET), ways.of(entry.id).addresses)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun leavingANetworkLeadsToTheOtherAddressWithinSeconds() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), HOME))
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, HOME)
        val left = currentTime
        phone.server.answer = { null }
        machine.networkChanged()
        val home = phone.next()
        assertEquals(HOME, home.address)
        phone.server.answer = phone.server::answerFromExamples
        val away = phone.next()
        assertEquals(TAILNET to false, away.address to away.person)
        phone.attach(away)
        machine.reaches<MachineState.Connected>()
        assertEquals(2_000L, currentTime - left)
        phone.settle()
        assertEquals(1, phone.links.last().let { phone.links.count { link -> link.closed == 0 } })
        assertEquals(TAILNET, ways.of(entry.id).last)
    }

    @Test
    fun comingBackKeepsTheConnectionThatWorks() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), TAILNET))
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, TAILNET)
        machine.networkChanged()
        delay(30.seconds)
        phone.noAttempt()

        phone.link.send(Bye("stopping", "The server is stopping"))
        val tailnet = phone.next()
        assertEquals(TAILNET, tailnet.address)
        val home = phone.attemptAfter(HEAD_START)
        assertEquals(HOME, home.address)
        phone.attach(home)
        machine.reaches<MachineState.Connected>()
        phone.settle()
        assertEquals(HOME, ways.of(entry.id).last)
        assertEquals(listOf(TAILNET), machine.learned)
    }

    @Test
    fun whatFailsAtALearnedAddressIsNeverShown() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET)))
        val changed = HostKeyChanged(TAILNET, "SHA256:old", "SHA256:new")
        for (reason in listOf(changed, HostKeyUnknown(TAILNET), SignInNeeded)) {
            val machine = phone.machine(HOME)
            machine.start()
            phone.next().isUnreachable()
            phone.next().end(AttachResult.NeedsPerson(reason))
            assertEquals(
                "10.0.0.7:22 did not answer in time.",
                machine.reaches<MachineState.Failed>().message,
            )
            machine.close()
        }
    }

    @Test
    fun aQuestionIsForAnAddressOfThePersonOnly() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), TAILNET))
        val machine = phone.machine(HOME)
        machine.connect()
        phone.next().end(AttachResult.NeedsPerson(SignInNeeded))
        phone.next().end(AttachResult.NeedsPerson(SignInNeeded))
        val asked = phone.next()
        assertEquals(HOME to true, asked.address to asked.person)
        asked.end(AttachResult.NeedsPerson(SignInNeeded))
        assertEquals(SignInNeeded, machine.reaches<MachineState.NeedsPerson>().reason)
        phone.settle()
        phone.noAttempt()

        machine.networkChanged()
        phone.connect(machine, TAILNET)
    }

    @Test
    fun aHubRouteStartsTheCheckAfterAChangedKey() = phoneTest { phone ->
        val machine = phone.machine(HOME)
        machine.start()
        val changed = HostKeyChanged(HOME, "SHA256:old", "SHA256:new")
        phone.next().end(AttachResult.NeedsPerson(changed))
        assertEquals(changed, machine.reaches<MachineState.NeedsPerson>().reason)
        phone.tells(TAILNET)
        ways.keepHub(entry.id, SERVER, listOf(TAILNET))
        machine.hubRoutesChanged()
        phone.attemptAfter(30.seconds).end(AttachResult.NeedsPerson(changed))
        phone.connect(machine, TAILNET)
    }

    @Test
    fun aHubCanGiveAForwardedAddressThatAServerCannot() = phoneTest { phone ->
        val forwarded = Address("forward.example", 2222)
        val public = Address("203.0.113.2", 2200)
        val machine = phone.machine(HOME)
        ways.keepHub(entry.id, SERVER, listOf(forwarded, public))
        machine.hubRoutesChanged()
        phone.settle()
        assertEquals(listOf(forwarded, public), machine.learned)
        machine.start()
        phone.next().isUnreachable()
        val second = phone.next()
        assertEquals(forwarded, second.address)
        second.isUnreachable()
        phone.connect(machine, public)
    }

    @Test
    fun onlyAllowedLearnedRoutesAreTriedWithoutLanPermission() = phoneTest { phone ->
        ways.keepHub(entry.id, SERVER, listOf(MOVED, TAILNET))
        val machine = phone.machine(entry.copy(onlyLearned = setOf(TAILNET)), phone.scope)
        machine.start()
        phone.connect(machine, TAILNET)
        phone.noAttempt()
    }

    @Test
    fun closeSuspendsTheCheckForOtherWaysUntilStart() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), HOME))
        val changed = HostKeyChanged(HOME, "SHA256:old", "SHA256:new")
        val machine = phone.machine(HOME)
        machine.start()
        phone.next().end(AttachResult.NeedsPerson(changed))
        phone.next().isUnreachable()
        val stopped = machine.reaches<MachineState.NeedsPerson>()
        machine.close()
        delay(31.seconds)
        phone.noAttempt()
        assertEquals(stopped, machine.state.value)
        machine.start()
        assertEquals(HOME, phone.attemptAfter(30.seconds).address)
    }

    @Test
    fun anotherComputerAtTheGivenAddressEndsTheWarningOnceThereIsAWay() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), HOME))
        val changed = HostKeyChanged(HOME, "SHA256:old", "SHA256:new")
        val machine = phone.machine(HOME)
        machine.start()
        phone.next().end(AttachResult.NeedsPerson(changed))
        phone.next().isUnreachable()
        assertEquals(changed, machine.reaches<MachineState.NeedsPerson>().reason)
        val again = phone.attemptAfter(30.seconds)
        again.end(AttachResult.NeedsPerson(changed))
        phone.connect(machine, TAILNET)
        assertEquals(
            listOf(changed),
            machine.reaches<MachineState.Connected>().changedHostKeys,
        )
    }

    @Test
    fun anotherServerAtALearnedAddressIsPassedOver() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), TAILNET))
        phone.server.id = OTHER
        val machine = phone.machine(HOME)
        machine.start()
        phone.attach(phone.next())
        val home = phone.next()
        assertEquals(HOME, home.address)
        phone.settle()
        assertEquals(null, machine.directory.snapshot.value.server)
        assertEquals(MachineState.Connecting(person = false), machine.state.value)
        phone.noAttempt()
        home.isUnreachable()
        machine.reaches<MachineState.Failed>()

        phone.server.id = SERVER
        val again = phone.next()
        assertEquals(HOME, again.address)
        phone.attach(again)
        machine.reaches<MachineState.Connected>()
        phone.settle()
        phone.link.send(Bye("stopping", "The server is stopping"))
        phone.next().isUnreachable()
        phone.connect(machine, TAILNET)
    }

    @Test
    fun aNewServerAtTheGivenAddressEndsWhatTheOldOneTold() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), HOME))
        phone.server.id = OTHER
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, HOME)
        assertEquals(emptyList<Address>(), machine.learned)
        assertEquals(Learned(OTHER, emptyList(), HOME), ways.of(entry.id))
    }

    @Test
    fun aServerThatLiesAddsNothing() = phoneTest { phone ->
        val lies = listOf("127.0.0.1", "::1", "0.0.0.0", "169.254.1.1", "203.0.113.9", "localhost")
        phone.tells(*lies.map { Address(it, 22) }.toTypedArray(), HOME)
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, HOME)
        assertEquals(emptyList<Address>(), machine.learned)

        phone.tells(TAILNET, id = OTHER)
        phone.link.send(phone.server.computerChanged())
        phone.settle()
        assertEquals(emptyList<Address>(), machine.learned)
    }

    @Test
    fun anOlderServerKeepsWhatIsKnown() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), HOME))
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, HOME)
        assertEquals(listOf(TAILNET), machine.learned)
        assertEquals(emptyList<Request>(), phone.asksForComputer())
    }

    private fun FakePhone.asksForComputer() =
        server.requests.filter { it.method == "computers.subscribe" }

    @Test
    fun aChangeThatArrivesBeforeTheReplyIsNotUndone() = phoneTest { phone ->
        phone.tells(MOVED)
        phone.server.answer = { request ->
            if (request.method != "computers.subscribe") phone.server.answerFromExamples(request)
            else {
                phone.link.send(phone.server.computerChanged())
                phone.tells(TAILNET)
                phone.server.answerFromExamples(request) as Reply.Success
            }
        }
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, HOME)
        machine.ways.first { ways -> ways.any { it.isLearned } }
        assertEquals(listOf(MOVED), machine.learned)
    }

    @Test
    fun aConnectionThatStaysOnItsNetworkIsCheckedOnly() = phoneTest { phone ->
        ways.keep(entry.id, Learned(SERVER, listOf(TAILNET), HOME))
        val machine = phone.machine(HOME)
        machine.start()
        phone.connect(machine, HOME)
        machine.networkChanged()
        delay(1_400.milliseconds)
        phone.noAttempt()
        delay(20.seconds)
        phone.noAttempt()
        assertEquals("ping", phone.server.requests.last().method)
    }
}
