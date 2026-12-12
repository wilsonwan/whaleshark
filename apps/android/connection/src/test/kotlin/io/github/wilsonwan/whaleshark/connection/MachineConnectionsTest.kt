package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.HOME
import io.github.wilsonwan.whaleshark.connection.FakePhone.Companion.TAILNET
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.milliseconds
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

/** The connections of two saved entries. */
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
            body(phone, MachineConnections(phone.scope, phone::machine))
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
}
