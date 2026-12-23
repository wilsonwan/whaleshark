package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.protocol.Reply
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class QuietLineTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val server = ScriptedServer()
    private val machines = mutableListOf<TestSshServer>()
    private val remove = Hub.remove(NamedComputer("a", "Lamp"))

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
    }

    @After
    fun stop() {
        phone.close()
        machines.forEach { it.awaitNoSessions() }
        phone.awaitNothingRunning()
        machines.forEach { it.close() }
    }

    private fun ssh(pin: Boolean = true) =
        TestSshServer(auth = ServerAuth(none = true), behaviour = server.behind()).also {
            machines.add(it)
            if (pin) phone.pin(it)
        }

    private fun line() = QuietLine(phone.parts(), listOf("hub"))

    private fun sshTest(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    @Test
    fun itSaysNothingThatWasNotAskedAndBringsEvents() = sshTest {
        server.answer = { Reply.Success(it.id, JsonObject(emptyMap())) }
        val entry = phone.entry(ssh().address)
        val end =
            line().hold(entry) { connection ->
                val event = async(start = CoroutineStart.UNDISPATCHED) { connection.events.first() }
                server.links.receive().send(event("hub.notices", 3))
                assertEquals(event("hub.notices", 3), event.await())
                connection.request(remove)
                assertTrue(connection.answers())
            }
        assertEquals(QuietEnd.Done, end)
        assertEquals(listOf("hub"), (server.received.first() as Hello).features)
        assertEquals(listOf("hub.remove", "ping"), server.requests.map { it.method })
    }

    @Test
    fun itTellsWhenTheConnectionIsLost() = sshTest {
        val entry = phone.entry(ssh().address)
        val end =
            line().hold(entry) {
                server.links.receive().hangUp()
                awaitCancellation()
            }
        assertTrue("$end", end is QuietEnd.Lost)
    }

    @Test
    fun itGoesOnToTheNextAddressAndNeverAsksThePerson() = sshTest {
        val closed = ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { it.localPort }
        val works = ssh().address
        val entry = phone.entry(works).copy(addresses = listOf(Address("127.0.0.1", closed), works))
        assertEquals(QuietEnd.Done, line().hold(entry) {})
        val unknown = line().hold(phone.entry(ssh(pin = false).address)) {}
        val failure = (unknown as QuietEnd.Refused).failure as AttachResult.NeedsPerson
        assertTrue(failure.reason is NeedsPersonReason.HostKeyUnknown)
        phone.prompts.askedNothing()
    }
}
