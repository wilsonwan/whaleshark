package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.HOME
import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.TAILNET
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.Bye
import io.github.wilsonwan.whaleshark.protocol.Hello
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread
import kotlin.time.Duration
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MachineConnectionsTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var fixture: AttachFixture
    private val bench = MachineEntry("bench", "Workbench", "me", listOf(HOME))
    private val attic = MachineEntry("attic", "Attic", "me", listOf(TAILNET))

    @Before
    fun makeFixture() {
        fixture = AttachFixture(temporary)
    }

    @After
    fun stop() {
        fixture.close()
        fixture.prompts.askedNothing()
    }

    private fun phoneTest(body: suspend TestScope.(FakePhone, MachineConnections) -> Unit) =
        runTest {
            val phone = FakePhone(this, fixture)
            body(phone, MachineConnections(phone.scope, phone::machine, phone.hubWays))
            phone.end()
        }

    private fun MachineConnections.connection(entry: MachineEntry) = checkNotNull(get(entry.id))

    private fun MachineConnections.states() =
        listOf(bench, attic).map { connection(it).state.value::class.simpleName }

    private suspend fun FakePhone.attachAll(connections: MachineConnections) {
        val both = List(2) { attempts.receive() }
        assertEquals(setOf(HOME, TAILNET), both.map { it.address }.toSet())
        assertEquals(listOf(false, false), both.map { it.person })
        both.forEach { attach(it) }
        settle()
        assertEquals(listOf("Connected", "Connected"), connections.states())
    }

    @Test
    fun onlyWatchedLinksSurviveTheOriginalDeadline() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        val link = connections.connection(bench)
        connections.watch(setOf(link))
        connections.appHidden()
        delay(31.seconds)
        assertEquals(false, link.appVisibility.value.visible)
        assertEquals(listOf("Connected", "Idle"), connections.states())
        connections.watch(emptySet())
        phone.settle()
        assertEquals(listOf("Idle", "Idle"), connections.states())
        assertEquals(1L, connections.hiddenCloses(bench.id))
    }

    @Test
    fun theHubIsOpenWhileHiddenOnlyForAWatchedLinkThatNeedsIt() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        val servers = mapOf(bench.id to "bench-server", attic.id to "attic-server")
        phone.hubWays.use(HubRoute(bench.id, emptySet(), setOf("bench-server")), servers)
        connections.appVisible()
        phone.attachAll(connections)
        connections.watch(setOf(connections.connection(attic)))
        connections.appHidden()
        delay(31.seconds)
        assertEquals("a direct one does not", listOf("Idle", "Connected"), connections.states())
        phone.links.single { it.closed == 0 }.server.send(Bye("stopping", "Stopping"))
        val direct = phone.attempts.receive()
        assertEquals(TAILNET, direct.address)
        direct.end(AttachResult.Unreachable(TAILNET, UnreachableKind.TimeOut))
        phone.settle()
        val hub = phone.attempts.receive()
        assertEquals(HOME, hub.address)
        phone.attach(hub)
        delay(5.minutes)
        assertEquals("Connected", connections.states().first())
        connections.watch(emptySet())
        phone.settle()
        assertEquals(listOf("Idle", "Idle"), connections.states())
    }

    @Test
    fun aKeptLinkStaysOpenWhileHiddenAndClosesOnceItIsReleased() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        val link = connections.connection(bench)
        val first = connections.keep(link)
        val second = connections.keep(link)
        connections.appHidden()
        delay(10.minutes)
        assertEquals(listOf("Connected", "Idle"), connections.states())
        connections.watch(emptySet())
        first()
        first()
        phone.settle()
        assertEquals("Connected", connections.states().first())
        second()
        phone.settle()
        phone.nothingIsOpen()
    }

    @Test
    fun releasingALinkWhileTheAppShowsLeavesItOpen() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        connections.keep(connections.connection(bench))()
        phone.settle()
        assertEquals(listOf("Connected", "Connected"), connections.states())
    }

    @Test
    fun heldMachinesRetryWithoutPromptsAndReleaseIndependently() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        val a = connections.connection(bench)
        val b = connections.connection(attic)
        connections.watch(setOf(a, b))
        connections.appHidden()
        delay(31.seconds)
        connections.watch(setOf(a))
        phone.settle()
        assertEquals(listOf("Connected", "Idle"), connections.states())
        phone.links.single { it.closed == 0 }.stdout.close()
        a.reaches<MachineState.Reconnecting>()
        val retry = phone.attemptAfter(1.seconds)
        assertEquals(false, retry.person)
        phone.attach(retry)
        phone.settle()
        assertTrue(a.state.value is MachineState.Connected)
        assertEquals(false, a.appVisibility.value.visible)
        connections.watch(emptySet())
        phone.settle()
        phone.nothingIsOpen()
    }

    @Test
    fun elapsedDeadlineSurvivesSleepBeforeTheDelayFires() = phoneTest { phone, _ ->
        var now = 10L
        val connections = MachineConnections(phone.scope, phone::machine) { now }
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        connections.watch(setOf(connections.connection(bench)))
        connections.appHidden()
        now += 30000
        connections.watch(emptySet())
        phone.settle()
        phone.nothingIsOpen()
    }

    @Test
    fun savedEntriesConnectInTheBackgroundOnceTheAppIsVisible() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        delay(1.days)
        phone.noAttempt()
        assertEquals(listOf("Idle", "Idle"), connections.states())
        connections.appVisible()
        phone.attachAll(connections)
    }

    @Test
    fun entriesSavedWhileTheAppIsVisibleConnectAndRemovedOnesAreClosed() =
        phoneTest { phone, connections ->
            connections.appVisible()
            connections.update(listOf(bench, attic))
            phone.attachAll(connections)
            val kept = connections.connection(bench)
            val removed = connections.connection(attic)

            connections.update(listOf(bench))
            phone.settle()
            assertSame(kept, connections.get("bench"))
            assertTrue(kept.state.value is MachineState.Connected)
            assertNull(connections.get("attic"))
            assertEquals(MachineState.Idle, removed.state.value)
            assertEquals(listOf(0, 1), phone.links.map { it.closed })
            removed.connect()
            connections.appVisible()
            phone.settle()
            phone.noAttempt()
        }

    @Test
    fun aChangedEntryGetsANewConnection() = phoneTest { phone, connections ->
        connections.appVisible()
        connections.update(listOf(bench, attic))
        phone.attachAll(connections)
        val old = connections.connection(bench)
        connections.update(listOf(attic, bench.copy(user = "ada")))
        phone.settle()
        assertNotSame(old, connections.get("bench"))
        assertEquals(MachineState.Idle, old.state.value)
        assertEquals(listOf("Connecting", "Connected"), connections.states())
        assertEquals(HOME, phone.attempts.receive().address)
        phone.noAttempt()
        thrown<IllegalArgumentException> { connections.update(listOf(bench, bench)) }
    }

    @Test
    fun beingHiddenFor30SecondsClosesAllAndKeepsTheDirectories() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        delay(1.days)
        connections.appHidden()
        delay(20.seconds)
        connections.appHidden()
        delay(10.seconds - 1.milliseconds)
        phone.settle()
        assertEquals(listOf("Connected", "Connected"), connections.states())
        delay(1.milliseconds)
        phone.settle()
        assertEquals(listOf("Idle", "Idle"), connections.states())
        phone.nothingIsOpen()
        val directory = connections.connection(bench).directory
        assertEquals(3, directory.snapshot.value.entities.size)
        connections.networkChanged()
        delay(1.days)
        phone.noAttempt()

        connections.appVisible()
        phone.attachAll(connections)
        assertSame(directory, connections.connection(bench).directory)
        assertEquals(4L, directory.cursor?.seq)
    }

    private fun FakePhone.pings() = server.requests.count { it.method == "ping" }

    @Test
    fun comingBackWithin30SecondsKeepsAndChecksTheConnections() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        connections.appHidden()
        connections.appHidden()
        delay(30.seconds - 1.milliseconds)
        connections.appVisible()
        phone.settle()
        assertEquals(2, phone.pings())
        delay(1.days)
        assertEquals(listOf("Connected", "Connected"), connections.states())
        assertEquals(2, phone.links.size)
        phone.noAttempt()
    }

    @Test
    fun comingBackWhileTheConnectionsAreAboutToCloseKeepsThem() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        connections.appHidden()
        val closer = Thread.currentThread()
        val holding = CountDownLatch(1)
        val back =
            thread(isDaemon = true) {
                synchronized(connections) {
                    holding.countDown()
                    while (closer.state != Thread.State.BLOCKED) Thread.yield()
                    connections.appVisible()
                }
            }
        holding.await()
        delay(31.seconds)
        back.join()
        phone.settle()
        assertEquals(listOf("Connected", "Connected"), connections.states())
        assertEquals(listOf(0, 0), phone.links.map { it.closed })
    }

    @Test
    fun aNetworkChangeReachesEachConnection() = phoneTest { phone, connections ->
        connections.update(listOf(bench, attic))
        connections.appVisible()
        phone.attachAll(connections)
        connections.networkChanged()
        phone.settle()
        assertEquals(2, phone.pings())
    }

    @Test
    fun aClosedSignInIgnoresNetworkChangesUntilVisible() = phoneTest { phone, connections ->
        val entry = bench.copy(addresses = listOf(HOME, TAILNET))
        connections.update(listOf(entry))
        connections.appVisible()
        val machine = connections.connection(entry)
        repeat(2) {
            phone.attempts.receive().end(AttachResult.NeedsPerson(NeedsPersonReason.SignInNeeded))
        }
        phone.settle()
        val stopped = MachineState.NeedsPerson(NeedsPersonReason.SignInNeeded)
        assertEquals(stopped, machine.state.value)
        connections.appHidden()
        delay(31.seconds)
        connections.networkChanged()
        phone.settle()
        phone.noAttempt()
        assertEquals(stopped, machine.state.value)
        connections.appVisible()
        connections.networkChanged()
        assertEquals(false, phone.attemptNow().person)
    }

    @Test
    fun onlyThePersonStartsAConnectionThatStoppedForThem() = phoneTest { phone, connections ->
        val changed = NeedsPersonReason.HostKeyChanged(HOME, "SHA256:a", "SHA256:b")
        val reasons =
            listOf(
                NeedsPersonReason.HostKeyUnknown(HOME),
                changed,
                NeedsPersonReason.SignInNeeded,
                NeedsPersonReason.AuthRejected,
                NeedsPersonReason.KeyUnreadable,
            )
        connections.update(listOf(bench))
        connections.appVisible()
        val machine = connections.connection(bench)
        suspend fun staysAcrossHiding(stopped: MachineState) {
            assertEquals(stopped, machine.state.value)
            connections.appHidden()
            delay(1.days)
            assertEquals(stopped, machine.state.value)
            connections.appVisible()
            delay(1.days)
            assertEquals(stopped, machine.state.value)
            phone.noAttempt()
            machine.connect()
        }
        for (reason in reasons) {
            phone.attempts.receive().end(AttachResult.NeedsPerson(reason))
            phone.settle()
            staysAcrossHiding(MachineState.NeedsPerson(reason))
        }
        val server = AppInfo("whaleshark-server", "9.0.0")
        phone.server.greeting = Hello(2, emptyList(), server)
        phone.attach(phone.attempts.receive())
        phone.settle()
        staysAcrossHiding(MachineState.Incompatible(server, 2))
        assertTrue(phone.attemptNow().person)
    }

    @Test fun anUpdateFinishingBeforeTheHiddenLimitRetriesOnReturn() = updateWhileHidden(10.seconds)

    @Test fun anUpdateFinishingAfterTheHiddenLimitRetriesOnReturn() = updateWhileHidden(40.seconds)

    private fun updateWhileHidden(after: Duration) = phoneTest { phone, connections ->
        phone.verifiedKey = hostKeyOf(ed25519Pair())
        phone.server.greeting = Hello(0, emptyList(), AppInfo("server", "1.0.0"))
        connections.update(listOf(bench))
        connections.appVisible()
        phone.attach(phone.attemptNow())
        phone.settle()
        val machine = connections.connection(bench)
        val attempt = checkNotNull(machine.currentAttach)
        assertTrue(attempt.state is MachineState.Incompatible)
        connections.appHidden()
        delay(after)
        machine.retryAfterChange(attempt)
        delay(30.seconds)
        assertEquals(1L, connections.hiddenCloses(bench.id))
        phone.noAttempt()
        connections.appVisible()
        assertEquals(false, phone.attemptNow().person)
    }

    @Test
    fun anyOtherFailureIsTriedAgainInTheBackgroundAfterHiding() = phoneTest { phone, connections ->
        val failures =
            listOf(
                AttachResult.Failed("No luck."),
                AttachResult.NotRunning,
                AttachResult.NotInstalled(NotInstalledReason.Old),
                AttachResult.Unreachable(HOME, UnreachableKind.Refused),
            )
        connections.update(listOf(bench))
        for (failure in failures) {
            connections.appVisible()
            val attempt = phone.attemptNow()
            assertEquals(false, attempt.person)
            connections.appHidden()
            delay(30.seconds - 1.milliseconds)
            attempt.end(failure)
            delay(1.days)
            assertEquals(MachineState.Idle, connections.connection(bench).state.value)
            phone.noAttempt()
        }
    }
}
