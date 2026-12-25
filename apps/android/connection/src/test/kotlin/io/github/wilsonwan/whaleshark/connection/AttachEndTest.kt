package io.github.wilsonwan.whaleshark.connection

import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachEndTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val server = TestSshServer()
    private lateinit var before: Set<Thread>

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
        phone.pin(server)
        before = Thread.getAllStackTraces().keys
    }

    @After
    fun stop() {
        phone.close()
        server.close()
    }

    private fun assertNothingIsLeft() {
        server.awaitNoSessions()
        phone.awaitNothingRunning()
        assertEquals(emptyList<String>(), ClientThreads.startedSince(before))
    }

    @Test
    fun closing() =
        runBlocking<Unit> {
            server.behaviour = scripted(peer = { it.awaitExit() })
            val carrier = phone.carrier(server.address)
            withTimeout(WAIT_SECONDS.seconds) {
                while (ClientThreads.running().isEmpty()) yield()
            }
            carrier.close()
            carrier.close()
            withTimeout(WAIT_SECONDS.seconds) { carrier.awaitEnd() }
            assertNothingIsLeft()
        }

    @Test
    fun aFailedAttempt() =
        runBlocking<Unit> {
            server.behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-running")
            assertEquals(AttachResult.NotRunning, phone.attach(server.address))
            assertNothingIsLeft()
        }

    @Test
    fun theConnectLimit() =
        runBlocking<Unit> {
            ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { silent ->
                val address = Address("127.0.0.1", silent.localPort)
                assertEquals(
                    AttachResult.Unreachable(address, UnreachableKind.TimeOut),
                    phone.attach(address, limits = AttachLimits(connect = 300.milliseconds)),
                )
                silent.accept().use { socket ->
                    socket.soTimeout = TimeUnit.SECONDS.toMillis(WAIT_SECONDS).toInt()
                    socket.getInputStream().readAllBytes()
                }
            }
            assertNothingIsLeft()
        }

    @Test
    fun cancellingTheScopeOfACarrier() =
        runBlocking<Unit> {
            server.behaviour = scripted(peer = { it.awaitExit() })
            val carrier = phone.carrier(server.address)
            phone.close()
            assertEquals(
                CarrierEndReason.Closed,
                withTimeout(WAIT_SECONDS.seconds) { carrier.awaitEnd() }.reason,
            )
            assertTrue(carrier.incoming.receiveCatching().isClosed)
            assertNothingIsLeft()
        }

    @Test
    fun cancellingAnAttemptThatWaitsForTheStatusLine() =
        runBlocking<Unit> {
            server.behaviour = server.handOver()
            val attempt = launch(Dispatchers.Default) { phone.attach(server.address) }
            server.nextRemoteCommand()
            withTimeout(WAIT_SECONDS.seconds) { attempt.cancelAndJoin() }
            assertNothingIsLeft()
        }

    @Test
    fun attemptsThatMayAskThePersonNeverOverlap() =
        runBlocking<Unit> {
            server.behaviour = scripted(line = "WHALESHARK-ATTACH 1 not-running")
            val attacher = phone.attacher()
            List(6) {
                    async(Dispatchers.Default) {
                        attacher
                            .attachTo(phone.entry(server.address), server.address, person = true)
                            .also { server.awaitNoSessions() }
                    }
                }
                .awaitAll()
            val oneAttempt =
                listOf("connecting for the person", "signed in", "Closed", "not running")
            assertEquals(
                List(6) { oneAttempt }.flatten(),
                phone.log.lines().map { it.substringAfterLast(": ") },
            )
            assertEquals(6, server.sessionsOpened.get())
            assertNothingIsLeft()
        }
}
