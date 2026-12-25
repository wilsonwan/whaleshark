package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyChanged
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyUnknown
import java.security.MessageDigest
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SetupSshTest {
    @get:Rule val temporary = TemporaryFolder()
    private lateinit var phone: AttachFixture
    private val servers = mutableListOf<TestSshServer>()

    @Before
    fun start() {
        phone = AttachFixture(temporary)
    }

    @After
    fun stop() {
        phone.close()
        servers.forEach { it.awaitNoSessions() }
        phone.awaitNothingRunning()
        servers.forEach { it.close() }
    }

    private fun server(
        auth: ServerAuth = ServerAuth(none = true),
        attach: CommandBehaviour? = null,
    ) =
        TestSshServer(auth = auth, behaviour = attach, setup = echo).also {
            servers.add(it)
            phone.pin(it)
        }

    private fun machine(vararg servers: TestSshServer) =
        MachineConnection(
            phone.entry(servers.first().address).copy(addresses = servers.map { it.address }),
            phone.parts(),
            phone.scope,
        )

    private fun sshTest(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    @Test
    fun onePasswordServesTheSetupAndTheConnectionAfterIt() = sshTest {
        val server =
            server(
                ServerAuth(password = "hunter-22"),
                scripted(line = "WHALESHARK-ATTACH 1 not-installed"),
            )
        phone.prompts.onQuestion = { "hunter-22" }
        val machine = machine(server)
        machine.connect()
        machine.state.first { it is MachineState.NotInstalled }
        repeat(2) {
            val done = machine.withSetup(false, machine.currentAttach?.target) { it.step() }
            assertTrue(done.toString(), done is SetupResult.Completed)
        }
        server.behaviour = ScriptedServer().behind()
        machine.retryAfterChange(machine.currentAttach)
        machine.state.first { it is MachineState.Connected }
        assertEquals(1, phone.prompts.questions.size)
        machine.close()
        machine.state.first { it == MachineState.Idle }
        server.awaitNoSessions()
    }

    @Test
    fun aConnectionThatThePersonSignedInToEndsWithTheMachine() = sshTest {
        val server =
            server(
                ServerAuth(password = "hunter-22"),
                scripted(line = "WHALESHARK-ATTACH 1 not-installed"),
            )
        phone.prompts.onQuestion = { "hunter-22" }
        val machine = machine(server)
        machine.connect()
        machine.state.first { it is MachineState.NotInstalled }
        machine.close()
        machine.state.first { it == MachineState.Idle }
        server.awaitNoSessions()
        val refused = machine.withSetup(false) {} as SetupResult.Failed
        assertEquals(
            AttachResult.NeedsPerson(NeedsPersonReason.SignInNeeded),
            refused.failure,
        )
    }

    private suspend fun SetupConnection.step(check: () -> Unit = {}) =
        run(byteArrayOf(1), WAIT_SECONDS.seconds, check, {}, {})

    @Test fun disconnectAfterStatusInterruptsTheCommand() = lostOutput(false)

    @Test fun losingFlushedOutputAfterStatusInterruptsTheCommand() = lostOutput(true)

    private fun lostOutput(holdTail: Boolean) = sshTest {
        val server = server()
        val command = CompletableDeferred<RemoteCommand>()
        server.setup = {
            check(it.stdin.readBytes().size == 1)
            it.sendStatus(0)
            it.write("part")
            command.complete(it)
            it.awaitExit()
        }
        (if (holdTail) LoopbackRelay(server.address) else null).use { relay ->
            val entry = phone.entry(relay?.address ?: server.address)
            if (relay != null) phone.knownHosts.trust(entry.id, relay.address, server.hostKey)
            val machine = MachineConnection(entry, phone.parts(), phone.scope)
            val received = StringBuilder()
            val consumed = CompletableDeferred<Unit>()
            val result = async {
                machine.withSetup(false) { setup ->
                    setup.run(
                        byteArrayOf(1),
                        WAIT_SECONDS.seconds,
                        {},
                        {
                            received.append(it.decodeToString())
                            if (received.length >= 4) consumed.complete(Unit)
                        },
                        {},
                    )
                }
            }
            consumed.await()
            val remote = command.await()
            if (relay == null) remote.disconnect()
            else {
                relay.pause()
                remote.write("tail")
                relay.awaitHeldReply()
                relay.cutConnections()
            }
            assertEquals(SetupResult.Completed(CommandResult.Interrupted(true)), result.await())
            assertEquals("part", received.toString())
        }
    }

    @Test
    fun anExitSignalWithoutAStatusIsInterrupted() = sshTest {
        val server = server()
        server.setup = {
            check(it.stdin.readBytes().size == 1)
            it.exitBySignal()
            it.awaitExit()
        }
        assertEquals(
            SetupResult.Completed(CommandResult.Interrupted(true)),
            machine(server).withSetup(false) { it.step() },
        )
    }

    @Test
    fun largeStreamsBeforeInputAndTrailingRepliesStayOnTheirOwnChannels() = sshTest {
        val server = server()
        val machine = machine(server)
        val input = ByteArray(16384) { it.toByte() }
        val output = ByteArray(32768) { (it * 3).toByte() }
        val errors = ByteArray(32768) { (it * 7).toByte() }
        val received = CompletableDeferred<ByteArray>()
        server.setup = { remote ->
            repeat(128) {
                remote.stdout.write(output)
                remote.stdout.flush()
                remote.stderr.write(errors)
                remote.stderr.flush()
            }
            received.complete(remote.stdin.readBytes())
            remote.write("end-out")
            remote.stderr.write("end-err".toByteArray())
            remote.stderr.flush()
            23
        }
        fun digest() = MessageDigest.getInstance("SHA-256")
        fun expected(chunk: ByteArray, tail: String) =
            digest()
                .apply {
                    repeat(128) { update(chunk) }
                }
                .digest(tail.toByteArray())

        val result =
            machine.withSetup(false) { setup ->
                assertEquals(server.hostKey, setup.target.key)
                val out = digest()
                val err = digest()
                assertEquals(
                    CommandResult.Exited(23),
                    setup.run(
                        input,
                        15.minutes,
                        {},
                        {
                            assertTrue(it.size <= 16384)
                            out.update(it)
                        },
                        {
                            assertTrue(it.size <= 16384)
                            err.update(it)
                        },
                    ),
                )
                assertArrayEquals(input, received.await())
                assertArrayEquals(expected(output, "end-out"), out.digest())
                assertArrayEquals(expected(errors, "end-err"), err.digest())
                server.setup = { remote -> if (remote.stdin.read() == -1) 0 else 1 }
                setup.run(
                    byteArrayOf(),
                    WAIT_SECONDS.seconds,
                    {},
                    { error("stdout") },
                    { error("stderr") },
                )
            }
        assertEquals(SetupResult.Completed(CommandResult.Exited(0)), result)
        assertEquals(listOf("exec", "exec"), server.channelRequests)
        assertEquals(1, server.sessionsOpened.get())
        assertEquals(1, server.authCalls.get())
        assertEquals(MachineState.Idle, machine.state.value)
        assertFalse(phone.log.text().contains("end-"))
    }

    @Test
    fun aRequiredRouteNeverFallsBackOrTrustsAnotherKey() = sshTest {
        val first = server(attach = scripted(line = "WHALESHARK-ATTACH 1 not-installed"))
        val other =
            TestSshServer(hostKeys = first.hostKeys).also {
                servers.add(it)
                phone.pin(it)
            }
        val machine = machine(first, other)
        machine.start()
        machine.reaches<MachineState.NotInstalled>()
        val attempt = checkNotNull(machine.currentAttach)
        val target = attempt.target
        assertEquals(
            SetupResult.Completed(CommandResult.Exited(0)),
            machine.withSetup(false, target) {
                it.step { check(machine.currentAttach === attempt) }
            },
        )
        assertSame(attempt, machine.currentAttach)
        phone.knownHosts.forget(target.id, target.address)
        assertEquals(
            SetupResult.TargetLost(HostKeyUnknown(first.address)),
            machine.withSetup(true, target) {},
        )
        val changed = hostKeyOf(ed25519Pair())
        phone.knownHosts.trust(target.id, target.address, changed)
        assertEquals(
            SetupResult.TargetLost(
                HostKeyChanged(first.address, target.key.fingerprint, changed.fingerprint)
            ),
            machine.withSetup(true, target) {},
        )
        assertEquals(SetupResult.TargetLost(), machine(first, other).withSetup(true, target) {})
        assertEquals(2, first.sessionsOpened.get())
        assertEquals(0, other.sessionsOpened.get())
        phone.prompts.askedNothing()
    }

    @Test
    fun onlyAnAttachedRouteBecomesTheFirstChoice() = sshTest {
        val first = server()
        val second = server(attach = ScriptedServer().behind())
        val machine = machine(first, first, second)
        val old = hostKeyOf(ed25519Pair())
        phone.knownHosts.trust(machine.entry.id, first.address, old)
        val warning = HostKeyChanged(first.address, old.fingerprint, first.hostKey.fingerprint)
        repeat(2) {
            assertEquals(
                SetupResult.Completed(listOf(warning)),
                machine.withSetup(false) { it.changedHostKeys },
            )
        }
        assertEquals(2, first.sessionsOpened.get())
        assertEquals(0, first.authCalls.get())
        phone.knownHosts.forget(machine.entry.id, second.address)
        assertEquals(
            AttachResult.NeedsPerson(warning),
            (machine.withSetup(false) {} as SetupResult.Failed).failure,
        )
        phone.pin(second)
        machine.start()
        machine.reaches<MachineState.Connected>()
        phone.pin(first)
        assertEquals(
            SetupResult.Completed(second.address),
            machine.withSetup(false) { it.target.address },
        )
        assertEquals(0, first.authCalls.get())
    }

    @Test
    fun aPinChangedDuringAPasswordPromptPreventsLaunch() = sshTest {
        val server = server(ServerAuth(password = "test-answer"))
        val machine = machine(server)
        phone.prompts.onQuestion = {
            phone.knownHosts.forget(machine.entry.id, server.address)
            "test-answer"
        }
        val lost = SetupResult.TargetLost(HostKeyUnknown(server.address))
        val result =
            machine.withSetup(true) {
                assertEquals(lost, it.step { error("launch") })
                it.step()
            }
        assertEquals(SetupResult.Completed(CommandResult.Closed), result)
        assertFalse(phone.log.text().contains("test-answer"))
    }

    @Test
    fun losingEitherSocketLeavesTheOtherAlone() = sshTest {
        val protocol = ScriptedServer()
        val attach = CompletableDeferred<RemoteCommand>()
        val server =
            server(
                attach = { remote ->
                    attach.complete(remote)
                    protocol.behind()(remote)
                }
            )
        val machine = machine(server)
        machine.start()
        machine.reaches<MachineState.Connected>()
        val attempt = checkNotNull(machine.currentAttach)
        server.setup = { remote ->
            check(remote.stdin.readBytes().size == 1)
            remote.disconnect()
            -1
        }
        assertEquals(
            SetupResult.Completed(CommandResult.Interrupted(true)),
            machine.withSetup(false) { it.step() },
        )
        assertSame(attempt, machine.currentAttach)
        assertEquals(JsonObject(emptyMap()), machine.call("ping", JsonObject(emptyMap())))
        val waiting = CompletableDeferred<RemoteCommand>()
        server.setup = { remote ->
            check(remote.stdin.readBytes().size == 1)
            waiting.complete(remote)
            remote.awaitExit()
        }
        val result = async { machine.withSetup(false) { it.step() } }
        val pending = waiting.await()
        attach.await().disconnect()
        machine.reaches<MachineState.Reconnecting>()
        assertNull(machine.currentAttach)
        pending.exit(17)
        assertEquals(SetupResult.Completed(CommandResult.Exited(17)), result.await())
    }

    @Test
    fun losingSetupBetweenOrDuringCommandsNeverReplaysThem() = sshTest {
        val server = server()
        val machine = machine(server)
        val first =
            machine.withSetup(false) {
                assertEquals(CommandResult.Exited(0), it.step())
                server.cutConnections()
                server.awaitNoSessions()
                ClientThreads.awaitNone()
                assertEquals(CommandResult.CouldNotStart, it.step())
                it.step()
            }
        assertEquals(SetupResult.Completed(CommandResult.Closed), first)
        val started = CompletableDeferred<Unit>()
        server.setup = {
            check(it.stdin.readBytes().size == 1)
            started.complete(Unit)
            it.awaitExit()
        }
        val second = async { machine.withSetup(false) { it.step() } }
        started.await()
        server.cutConnections()
        assertEquals(SetupResult.Completed(CommandResult.Interrupted(true)), second.await())
        assertEquals(2, server.sessionsOpened.get())
        assertEquals(2, server.authCalls.get())
        assertEquals(listOf("exec", "exec"), server.channelRequests)
    }

    @Test
    fun openingOwnsTheSlotUntilCleanupEvenOnCancellationOrException() = sshTest {
        val server = server()
        val machine = machine(server)
        phone.knownHosts.forget(machine.entry.id, server.address)
        val asked = CompletableDeferred<Unit>()
        phone.prompts.onHostKey = {
            asked.complete(Unit)
            awaitCancellation()
        }
        val opening = async { machine.withSetup(true) {} }
        asked.await()
        assertEquals(SetupResult.Busy, machine.withSetup(false) {})
        assertEquals(1, server.sessionsOpened.get())
        opening.cancelAndJoin()
        phone.pin(server)
        lateinit var expired: SetupConnection
        val failure =
            thrown<IllegalStateException> {
                machine.withSetup(false) {
                    expired = it
                    error("setup block failed")
                }
            }
        assertEquals("setup block failed", failure.message)
        server.awaitNoSessions()
        assertEquals(CommandResult.Closed, expired.step())
        assertEquals(
            SetupResult.Completed(CommandResult.Exited(0)),
            machine.withSetup(false) { it.step() },
        )
        assertEquals(listOf("exec"), server.channelRequests)
    }

    @Test
    fun replacingOrRemovingTheOwnerCancelsWorkAndNothingResumes() = sshTest {
        val server = server()
        val machines = MachineConnections(phone.scope, phone.parts())
        val entry = phone.entry(server.address)
        for (next in listOf(emptyList(), listOf(entry.copy(user = "other")))) {
            machines.update(listOf(entry))
            val original = checkNotNull(machines.get(entry.id))
            val launched = CompletableDeferred<VerifiedTarget>()
            server.setup = { it.awaitExit() }
            val call = async {
                original.withSetup(false) { setup ->
                    setup.step { launched.complete(setup.target) }
                }
            }
            val target = launched.await()
            machines.update(next)
            call.join()
            assertTrue(call.isCancelled)
            server.awaitNoSessions()
            assertEquals(SetupResult.TargetLost(), original.withSetup(true, target) {})
            machines.update(listOf(entry))
            val fresh = checkNotNull(machines.get(entry.id))
            assertEquals(SetupResult.TargetLost(), fresh.withSetup(true, target) {})
            assertEquals(MachineState.Idle, fresh.state.value)
        }
        assertEquals(2, server.sessionsOpened.get())
        assertEquals(2, server.authCalls.get())
    }
}
