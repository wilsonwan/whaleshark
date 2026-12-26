package io.github.wilsonwan.whaleshark.connection

import java.io.File
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachCarrierTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val server = TestSshServer()

    @Before
    fun makePhone() {
        phone = AttachFixture(temporary)
        phone.pin(server)
    }

    @After
    fun stop() {
        phone.close()
        server.close()
    }

    private suspend fun failure(
        limits: AttachLimits = AttachLimits(),
        behaviour: CommandBehaviour,
    ): AttachResult {
        server.behaviour = behaviour
        val result = phone.attach(server.address, limits = limits)
        assertTrue("$result", result is AttachResult.Failure)
        server.awaitNoSessions()
        return result
    }

    private suspend fun echoed(carrier: AttachCarrier, text: String) {
        carrier.write(text.toByteArray())
        assertEquals(text, readBytes(carrier.incoming, text.length).decodeToString())
    }

    private suspend fun ended(carrier: AttachCarrier): CarrierEnd =
        withTimeout(WAIT_SECONDS.seconds) { carrier.awaitEnd() }

    @Test
    fun outputBeforeTheLineIsDiscardedAndTheBytesAfterItAreTheProtocols() =
        runBlocking<Unit> {
            server.behaviour =
                scripted(
                    before =
                        "Welcome!\nWHALESHARK-ATTACK 1 ok\n WHALESHARK-ATTACH 1 ok\n".toByteArray(),
                    line = "WHALESHARK-ATTACH 1 ok\nfirst",
                    peer = ::echoInput,
                )
            val carrier = phone.carrier(server.address)
            assertEquals("first\n", readBytes(carrier.incoming, 6).decodeToString())
            echoed(carrier, "protocol-body-41")
            assertFalse(phone.log.text().contains("protocol-body-41"))
            assertEquals(listOf("exec"), server.channelRequests)
            carrier.close()
            assertEquals(CarrierEndReason.Closed, ended(carrier).reason)
        }

    @Test
    fun sixtyFourKibibytesMayComeBeforeTheLineAndNotOneMore() =
        runBlocking<Unit> {
            val noise =
                ByteArray(65_536) { 'x'.code.toByte() }.also { it[65_535] = '\n'.code.toByte() }
            server.behaviour = scripted(before = noise, peer = ::echoInput)
            phone.carrier(server.address).close()
            assertEquals(
                AttachResult.Failed(
                    "The computer printed more than 64 KiB before the server answered. " +
                        "Check the login scripts on Workbench."
                ),
                failure(
                    behaviour = scripted(before = "x".toByteArray() + noise, peer = ::echoInput)
                ),
            )
        }

    @Test
    fun aStatusLineOver128BytesFails() =
        runBlocking<Unit> {
            val start = "WHALESHARK-ATTACH 1 "
            assertEquals(
                AttachResult.Failed(
                    "Workbench answered with a status this app does not know. Update this app."
                ),
                failure(behaviour = scripted(line = start + "x".repeat(128 - start.length))),
            )
            assertEquals(
                AttachResult.Failed("Workbench answered with a status line longer than 128 bytes."),
                failure(behaviour = scripted(line = start + "x".repeat(129 - start.length))),
            )
        }

    @Test
    fun aCommandThatPrintsNoLineIsGivenUpOn() =
        runBlocking<Unit> {
            assertEquals(
                AttachResult.Failed("Workbench did not answer within 1 seconds."),
                failure(
                    AttachLimits(statusLine = 1.seconds),
                    scripted(before = "Welcome\n".toByteArray(), line = null, peer = ::echoInput),
                ),
            )
            phone.awaitNothingRunning()
        }

    @Test
    fun theReasonsOfTheStatusLineAreReported() =
        runBlocking<Unit> {
            val cannotOpen = "The server on Workbench cannot open its socket"
            val cases =
                mapOf(
                    "not-installed" to AttachResult.NotInstalled(NotInstalledReason.Missing),
                    "not-running" to AttachResult.NotRunning,
                    "unusable EACCES" to AttachResult.Failed("$cannotOpen (EACCES)."),
                    "unusable <b>" to AttachResult.Failed("$cannotOpen."),
                )
            for ((reason, result) in cases) {
                assertEquals(
                    reason,
                    result,
                    failure(behaviour = scripted(line = "WHALESHARK-ATTACH 1 $reason")),
                )
            }
        }

    @Test
    fun aCommandThatEndsWithoutALineIsOldOrFailedWithItsLastError() =
        runBlocking<Unit> {
            val old = scripted(line = null, stderr = "Unknown command\n".toByteArray(), exit = 2)
            assertEquals(
                AttachResult.NotInstalled(NotInstalledReason.Old),
                failure(behaviour = old),
            )
            val errors = "first-error-5\nno such \u001bfile-77\r\n \n".toByteArray()
            assertEquals(
                AttachResult.Failed("no such ?file-77", programExited = true),
                failure(behaviour = scripted(line = null, stderr = errors, exit = 1)),
            )
            assertFalse(phone.log.text().contains("file-77"))
            assertEquals(
                AttachResult.Failed(
                    "Workbench ended the command without answering.",
                    programExited = true,
                ),
                failure(behaviour = scripted(line = null, exit = 1)),
            )
        }

    @Test
    fun aFailureMessageIsAtMost300Characters() =
        runBlocking<Unit> {
            assertEquals(
                AttachResult.Failed("e".repeat(300), programExited = true),
                failure(
                    behaviour =
                        scripted(
                            line = null,
                            stderr = ByteArray(400) { 'e'.code.toByte() },
                            exit = 1,
                        )
                ),
            )
        }

    @Test
    fun standardErrorIsDrainedHoweverMuchThereIsAndNeverMixedIntoTheProtocol() =
        runBlocking<Unit> {
            server.behaviour = { command ->
                val noise = ByteArray(1024 * 1024) { 'e'.code.toByte() }
                repeat(5) { command.stderr.write(noise) }
                command.stderr.flush()
                scripted(peer = ::echoInput)(command)
            }
            val carrier = phone.carrier(server.address)
            echoed(carrier, "hello")
            carrier.close()
        }

    @Test
    fun theLast16KibibytesOfStandardErrorAreKept() {
        val tail = TailBuffer(MAX_STDERR_BYTES)
        val bytes = ByteArray(40_000) { ('a' + it % 23).code.toByte() }
        for (chunk in bytes.toList().chunked(7_001)) tail.add(chunk.toByteArray())
        assertEquals(bytes.copyOfRange(40_000 - 16_384, 40_000).decodeToString(), tail.text())
        tail.add(bytes)
        assertEquals(bytes.copyOfRange(40_000 - 16_384, 40_000).decodeToString(), tail.text())
    }

    @Test
    fun theCarrierKeepsTheLast16KibibytesOfStandardError() =
        runBlocking<Unit> {
            for ((blankLines, message) in listOf(16_380 to "kept", 16_381 to "ept")) {
                val errors = "kept" + "\n".repeat(blankLines)
                server.behaviour = scripted(stderr = errors.toByteArray(), exit = 3)
                assertEquals(
                    CarrierEnd(CarrierEndReason.CommandEnded, message),
                    ended(phone.carrier(server.address)),
                )
            }
        }

    @Test
    fun aServerThatStopsReadingEndsTheCarrierWhenTheQueueIsFull() =
        runBlocking<Unit> {
            server.behaviour = scripted(peer = { it.awaitExit() })
            val carrier = phone.carrier(server.address)
            repeat(48) { carrier.write(ByteArray(1024 * 1024)) }
            assertEquals(CarrierEndReason.WriteQueueFull, ended(carrier).reason)
            server.awaitNoSessions()
            phone.awaitNothingRunning()
        }

    @Test
    fun theEndOfTheCommandEndsTheCarrierAfterItsLastBytes() =
        runBlocking<Unit> {
            server.behaviour =
                scripted(
                    stderr = "the server stopped\n".toByteArray(),
                    peer = { it.write("last words") },
                    exit = 3,
                )
            val carrier = phone.carrier(server.address)
            assertEquals("last words", readBytes(carrier.incoming, 10).decodeToString())
            assertEquals(
                CarrierEnd(CarrierEndReason.CommandEnded, "the server stopped"),
                ended(carrier),
            )
            assertTrue(carrier.incoming.receiveCatching().isClosed)
            server.awaitNoSessions()
        }

    @Test
    fun threeIntervalsWithoutAnAnswerEndTheConnectionAndTwoDoNot() =
        runBlocking<Unit> {
            LoopbackRelay(server.address).use { relay ->
                phone.knownHosts.trust("machine-1", relay.address, server.hostKey)
                server.behaviour = scripted(peer = ::echoInput)
                val due = Channel<Unit>()
                val waiting = Channel<Unit>()
                val keepAlive =
                    object : KeepAlive() {
                        override suspend fun awaitNext() {
                            waiting.send(Unit)
                            due.receive()
                        }
                    }
                val carrier =
                    phone.carrier(relay.address, limits = AttachLimits(keepAlive = keepAlive))
                suspend fun intervalPasses() = withTimeout(WAIT_SECONDS.seconds) { due.send(Unit) }
                suspend fun settled() = withTimeout(WAIT_SECONDS.seconds) { waiting.receive() }

                settled()
                relay.pause()
                repeat(2) {
                    intervalPasses()
                    settled()
                }
                assertFalse(carrier.incoming.tryReceive().isClosed)
                assertEquals(1, server.openSessionCount())

                intervalPasses()
                assertEquals(CarrierEndReason.NoKeepAliveAnswer, ended(carrier).reason)
            }
            phone.awaitNothingRunning()
            server.awaitNoSessions()
        }

    @Test
    fun aHealthyConnectionOutlivesManyKeepAlives() =
        runBlocking<Unit> {
            server.behaviour = scripted(peer = ::echoInput)
            val limits =
                AttachLimits(keepAlive = KeepAlive(interval = 200.milliseconds, misses = 50))
            val carrier = phone.carrier(server.address, limits = limits)
            server.awaitProbes(10)
            echoed(carrier, "still here")
            carrier.close()
            assertEquals(CarrierEndReason.Closed, ended(carrier).reason)
            assertEquals(setOf("exec", "env"), server.channelRequests.toSet())
        }

    private fun home(nodeScript: String?): File {
        val home = temporary.newFolder("home")
        if (nodeScript != null) {
            val node = home.resolve(".local/share/whaleshark/server/current/node")
            node.parentFile.mkdirs()
            node.writeText(nodeScript)
            node.setExecutable(true)
        }
        return home
    }

    @Test
    fun theRealCommandReachesTheInstalledServer() =
        runBlocking<Unit> {
            val home =
                home(
                    "#!/bin/sh\n[ \"\$2\" = attach ] || exit 9\n" +
                        "echo login noise\necho 'WHALESHARK-ATTACH 1 ok'\nexec /bin/cat\n"
                )
            server.behaviour = realCommand(home)
            val carrier = phone.carrier(server.address)
            echoed(carrier, "through the shell")
            carrier.close()
            ended(carrier)
            server.awaitNoSessions()
        }

    @Test
    fun theRealCommandSaysWhenNothingIsInstalled() =
        runBlocking<Unit> {
            assertEquals(
                AttachResult.NotInstalled(NotInstalledReason.Missing),
                failure(behaviour = realCommand(home(null))),
            )
        }

    @Test
    fun noPhoneKeyIsMadeForAServerThatNeedsNone() =
        runBlocking<Unit> {
            server.behaviour = scripted(peer = ::echoInput)
            phone.carrier(server.address).close()
            assertArrayEquals(arrayOf<File>(), phone.keysFolder.listFiles())
        }
}
