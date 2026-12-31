package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyChanged
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.HostKeyUnknown
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason.SignInNeeded
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.Bye
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.PortClosedException
import io.github.wilsonwan.whaleshark.protocol.Reply
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MachineSshTest {
    @get:Rule val temporary = TemporaryFolder()

    private lateinit var phone: AttachFixture
    private val server = ScriptedServer()
    private val machines = mutableListOf<TestSshServer>()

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

    private fun ssh(
        auth: ServerAuth = ServerAuth(none = true),
        pin: Boolean = true,
        behaviour: CommandBehaviour = server.behind(),
    ) =
        TestSshServer(auth = auth, behaviour = behaviour).also {
            machines.add(it)
            if (pin) phone.pin(it)
        }

    private fun machine(
        vararg addresses: Address,
        limits: AttachLimits = AttachLimits(),
        scope: CoroutineScope = phone.scope,
    ) =
        MachineConnection(
            phone.entry(addresses.first()).copy(addresses = addresses.toList()),
            phone.parts(limits),
            scope,
        )

    private fun sshTest(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    private val DirectorySnapshot.machineName: String?
        get() =
            entities.values
                .map { it.data }
                .filterIsInstance<EntityData.Machine>()
                .singleOrNull()
                ?.name

    private fun assertSameEvents(sent: List<Event>, seen: List<Event>) {
        fun brief(event: Event?) = event?.let {
            "${it.name} ${it.data["n"]} of ${it.data.toString().length} characters"
        }
        val at = (0..maxOf(sent.size, seen.size)).find { sent.getOrNull(it) != seen.getOrNull(it) }
        if (at == null) return
        fail(
            "Sent ${sent.size} events and saw ${seen.size}. The first difference is at $at: " +
                "sent ${brief(sent.getOrNull(at))}, saw ${brief(seen.getOrNull(at))}"
        )
    }

    private fun snapshots(machine: MachineConnection): List<DirectorySnapshot> {
        val shown = CopyOnWriteArrayList<DirectorySnapshot>()
        phone.scope.launch(Dispatchers.Unconfined) {
            machine.directory.snapshot.collect { shown.add(it) }
        }
        return shown
    }

    @Test
    fun equivalentIncompatibleRepliesHaveDistinctEvidenceEvenWhenThePinChanges() = sshTest {
        server.greeting = Hello(2, emptyList(), AppInfo("whaleshark-server", "9.0.0"))
        val ssh = ssh()
        val machine = machine(ssh.address)
        assertNull(machine.currentAttach)
        machine.start()
        val first = machine.reaches<MachineState.Incompatible>()
        val attempt = checkNotNull(machine.currentAttach)
        assertSame(first, attempt.state)
        assertEquals(ssh.address, attempt.target.address)
        assertEquals(ssh.hostKey, attempt.target.key)
        val waiting = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        ssh.behaviour = { remote ->
            waiting.complete(Unit)
            runBlocking { resume.await() }
            server.behind()(remote)
        }
        machine.connect()
        waiting.await()
        assertNull(machine.currentAttach)
        phone.knownHosts.forget(machine.entry.id, ssh.address)
        resume.complete(Unit)
        assertEquals(first, machine.reaches<MachineState.Incompatible>())
        val second = checkNotNull(machine.currentAttach)
        assertNotSame(attempt, second)
        assertEquals(ssh.hostKey, second.target.key)
        phone.close()
        assertNull(machine.currentAttach)
    }

    @Test
    fun missingAndOldServersRetainTheVerifiedRoute() = sshTest {
        for ((reply, reason) in
            listOf(
                scripted(line = "WHALESHARK-ATTACH 1 not-installed") to NotInstalledReason.Missing,
                scripted(line = null, exit = 2) to NotInstalledReason.Old,
            )) {
            val ssh = ssh(behaviour = reply)
            val machine = machine(ssh.address)
            machine.start()
            val state = machine.reaches<MachineState.NotInstalled>()
            assertEquals(reason, state.reason)
            val attempt = checkNotNull(machine.currentAttach)
            assertSame(state, attempt.state)
            assertEquals("machine-1", attempt.target.id)
            assertEquals("me", attempt.target.user)
            assertEquals(ssh.address, attempt.target.address)
            assertEquals(ssh.hostKey, attempt.target.key)
            machine.close()
            machine.reaches<MachineState.Idle>()
            assertNull(machine.currentAttach)
        }
    }

    @Test
    fun theClockOfTheServerIsKnown() = sshTest {
        val ahead = 3_600_000L
        server.greeting =
            Hello(
                1,
                emptyList(),
                AppInfo("whaleshark-server", "3.2.1"),
                now = System.currentTimeMillis() + ahead,
            )
        val machine = machine(ssh().address)
        machine.start()
        val known = machine.reaches<MachineState.Connected>().clockAhead
        assertTrue("$known", known in ahead - 60_000..ahead)
    }

    @Test
    fun theDirectoryIsSubscribedAndFollowsItsChanges() = sshTest {
        val machine = machine(ssh().address)
        machine.start()
        assertEquals(
            MachineState.Connected(
                AppInfo("whaleshark-server", "3.2.1"),
                emptyList(),
                emptyList(),
            ),
            machine.reaches<MachineState.Connected>(),
        )
        assertEquals(
            Hello(
                1,
                announcedFeatures,
                AppInfo("whaleshark-android", AttachFixture.APP_VERSION),
            ),
            server.received.first(),
        )
        assertEquals("workstation", machine.directory.snapshot.value.machineName)
        assertEquals(3, machine.directory.snapshot.value.entities.size)
        server.links.receive().send(DirectoryExamples.change(4))
        machine.directory.snapshot.first { it.machineName == "workstation.lan" }
    }

    @Test
    fun aServerWithAnotherMajorVersionIsIncompatible() = sshTest {
        server.greeting = Hello(2, emptyList(), AppInfo("whaleshark-server", "9.0.0"))
        val machine = machine(ssh().address)
        machine.start()
        assertEquals(
            MachineState.Incompatible(AppInfo("whaleshark-server", "9.0.0"), 2),
            machine.reaches<MachineState.Incompatible>(),
        )
    }

    @Test
    fun aForwardedPortCarriesBytesBothWaysUntilTheSshConnectionEnds() = sshTest {
        server.greeting = Hello(1, listOf(PORT_STREAMS), AppInfo("whaleshark-server", "3.2.1"))
        val ssh = ssh(ServerAuth(publicKeys = listOf(phone.keys.getOrMake().blob)))
        val machine = machine(ssh.address)
        machine.start()
        val connected = machine.reaches<MachineState.Connected>()
        val link = server.links.receive()
        val opening = async { machine.openPort(connected, "s1", 5173) }
        val open = link.streams.receive()
        assertEquals(3, open.kind)
        assertEquals(
            Json.parseToJsonElement("""{"type":"open","stream":1,"session":"s1","port":5173}"""),
            Json.parseToJsonElement(open.body.decodeToString()),
        )
        link.sendStream(
            open.kind,
            """{"type":"result","stream":1,"code":"ok"}""".encodeToByteArray(),
        )
        val port = opening.await()
        val bytes = ByteArray(8192) { it.toByte() }
        port.write(bytes)
        val sent = link.streams.receive()
        assertEquals(4, sent.kind)
        assertArrayEquals(byteArrayOf(0, 0, 0, 1) + bytes, sent.body)
        link.sendStream(sent.kind, sent.body)
        assertArrayEquals(bytes, port.read())
        val reading =
            async(start = CoroutineStart.UNDISPATCHED) {
                thrown<PortClosedException> { port.read() }
            }
        assertFalse(reading.isCompleted)
        ssh.cutConnections()
        assertTrue(reading.await().connectionEnded)
        machine.close()
        machine.reaches<MachineState.Idle>()
        phone.prompts.askedNothing()
    }

    @Test
    fun aKilledSessionReconnectsAndCatchesUpWithoutShowingAnEmptyDirectory() = sshTest {
        val ssh = ssh()
        val machine = machine(ssh.address)
        machine.start()
        machine.reaches<MachineState.Connected>()
        val shown = snapshots(machine)
        val before = System.currentTimeMillis()
        ssh.cutConnections()
        val reconnecting = machine.reaches<MachineState.Reconnecting>()
        assertTrue(reconnecting.nextAttemptAt - before >= 800)
        machine.reaches<MachineState.Connected>()
        assertEquals("workstation.lan", machine.directory.snapshot.value.machineName)
        assertEquals(
            listOf(JsonObject(emptyMap()), DirectoryExamples.cursorParams(seq = 3)),
            server.requests.map { it.params },
        )
        assertEquals(listOf(3, 3), shown.map { it.entities.size })
        assertEquals(2, ssh.sessionsOpened.get())
    }

    @Test
    fun aRestartedServerReplacesTheDirectory() = sshTest {
        val machine = machine(ssh().address)
        machine.start()
        machine.reaches<MachineState.Connected>()
        val shown = snapshots(machine)
        server.epoch = "another-epoch"
        server.links.receive().hangUp()
        machine.reaches<MachineState.Reconnecting>()
        machine.reaches<MachineState.Connected>()
        assertEquals("another-epoch", machine.directory.cursor?.epoch)
        assertEquals(listOf(3, 3), shown.map { it.entities.size })
        assertEquals(DirectoryExamples.cursorParams(seq = 3), server.requests.last().params)
    }

    @Test
    fun eventsDuringASubscribeAreJudgedOnceTheReplyIsApplied() = sshTest {
        val links = LinkedBlockingQueue<ScriptedServer.Link>()
        server.answer = { request ->
            server.links.tryReceive().getOrNull()?.let {
                it.send(DirectoryExamples.change(4))
                links.put(it)
            }
            server.answerFromExamples(request)
        }
        val machine = machine(ssh().address)
        machine.start()
        machine.reaches<MachineState.Connected>()
        machine.directory.snapshot.first { it.machineName == "workstation.lan" }
        assertEquals(1, server.requests.size)

        val pinged = event("after.the.gap")
        val seen = CompletableDeferred<Event>()
        phone.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            seen.complete(machine.events.first { it == pinged })
        }
        val subscription = machine.directory.activity.value.subscription
        links.take().send(DirectoryExamples.change(6), pinged)
        seen.await()
        machine.directory.activity.first { it.subscription > subscription && !it.pending }
        machine.call("ping", JsonObject(emptyMap()))
        assertEquals(
            listOf("directory.subscribe", "directory.subscribe", "ping"),
            server.requests.map { it.method },
        )
        assertEquals(4L, machine.directory.cursor?.seq)
    }

    @Test
    fun aBusyServerFailsWithItsMessageAndIsTriedAgain() = sshTest {
        val greeting = server.greeting
        server.greeting = Bye("busy", "The server already has 256 connections")
        val machine = machine(ssh().address)
        machine.start()
        assertEquals(
            "The server already has 256 connections",
            machine.reaches<MachineState.Failed>().message,
        )
        server.greeting = greeting
        machine.reaches<MachineState.Connected>()
    }

    @Test
    fun theReasonOfAByeWinsOverTheEndOfTheCommandRightAfterIt() = sshTest {
        val machine = machine(ssh(behaviour = server.behind(stderr = "not this\n")).address)
        repeat(5) {
            machine.start()
            machine.reaches<MachineState.Connected>()
            val link = server.links.receive()
            link.send(event("last.words"), Bye("stopping", "The server is stopping"))
            link.hangUp()
            assertEquals(
                "The server is stopping",
                machine.reaches<MachineState.Reconnecting>().lastFailure,
            )
            machine.close()
            machine.reaches<MachineState.Idle>()
        }
    }

    @Test
    fun twoConnectionsToOneMachineAreIndependent() = sshTest {
        val ssh = ssh()
        phone.knownHosts.trust("machine-2", ssh.address, ssh.hostKey)
        val first = machine(ssh.address)
        val second =
            MachineConnection(
                phone.entry(ssh.address).copy(id = "machine-2"),
                phone.parts(),
                phone.scope,
            )
        first.start()
        first.reaches<MachineState.Connected>()
        val firstLink = server.links.receive()
        second.start()
        second.reaches<MachineState.Connected>()
        firstLink.send(DirectoryExamples.change(4))
        first.directory.snapshot.first { it.cursor?.seq == 4L }
        first.close()
        first.reaches<MachineState.Idle>()
        second.call("ping", JsonObject(emptyMap()))
        assertEquals(3L, second.directory.cursor?.seq)
        assertEquals(2, ssh.sessionsOpened.get())
    }

    @Test
    fun aCollectorThatIsBehindForManyKeepAlivesLosesNeitherEventsNorTheConnection() = sshTest {
        val ssh = ssh()
        val limits = AttachLimits(keepAlive = KeepAlive(interval = 200.milliseconds, misses = 50))
        val machine = machine(ssh.address, limits = limits)
        machine.start()
        machine.reaches<MachineState.Connected>()
        val stuck = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val filler = JsonPrimitive("x".repeat(256 * 1024))
        val sent =
            List(64) { number ->
                Event("large", JsonObject(mapOf("n" to JsonPrimitive(number), "filler" to filler)))
            }
        val seen = CopyOnWriteArrayList<Event>()
        val allSeen = CompletableDeferred<Unit>()
        phone.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            machine.events.collect {
                seen.add(it)
                if (seen.size == sent.size) allSeen.complete(Unit)
                stuck.complete(Unit)
                release.await()
            }
        }
        val link = server.links.receive()
        val sending = launch(Dispatchers.IO) { sent.forEach { link.send(it) } }
        stuck.await()
        ssh.awaitProbes(ssh.probes.get() + 8)
        assertTrue("The window never filled", sending.isActive)
        assertEquals(1, seen.size)
        assertTrue(machine.state.value is MachineState.Connected)

        release.complete(Unit)
        sending.join()
        machine.call("ping", JsonObject(emptyMap()))
        withTimeoutOrNull(10.seconds) { allSeen.await() }
        assertSameEvents(sent, seen)
        assertEquals(1, ssh.sessionsOpened.get())
    }

    @Test
    fun theLogOfAWholeRunHoldsOnlyNamesAddressesAndClassifications() = sshTest {
        val auth =
            ServerAuth(
                keyboard =
                    Keyboard(
                        "name-4401",
                        "instruction-4402",
                        listOf("prompt-4403" to false),
                        listOf("answer-4404"),
                    ),
                banners = listOf("banner-4405"),
            )
        val ssh = ssh(auth, pin = false, behaviour = server.behind(stderr = "stderr-4406\n"))
        phone.prompts.onHostKey = { true }
        phone.prompts.onNotice = {}
        phone.prompts.onQuestion = { "answer-4404" }
        val machine = machine(ssh.address)
        machine.connect()
        machine.reaches<MachineState.Connected>()
        server.answer = {
            Reply.Success(it.id, JsonObject(mapOf("b" to JsonPrimitive("reply-4407"))))
        }
        machine.call("test.echo", JsonObject(mapOf("path" to JsonPrimitive("params-4408"))))
        server.links.receive().hangUp()
        assertEquals("stderr-4406", machine.reaches<MachineState.Reconnecting>().lastFailure)
        assertEquals(
            MachineState.NeedsPerson(SignInNeeded),
            machine.reaches<MachineState.NeedsPerson>(),
        )

        assertEquals(listOf(listOf("answer-4404")), ssh.keyboardAnswers)
        val lines = phone.log.lines()
        val start = "whaleshark-android 9.8.7 Workbench ${ssh.address}: "
        assertEquals(emptyList<String>(), lines.filterNot { it.startsWith(start) })
        val expected = listOf("connected", "the protocol ended", "connecting")
        assertEquals(expected, lines.map { it.removePrefix(start) }.filter { it in expected })
        val log = phone.log.text()
        assertFalse(log, Regex("[a-z]+-44\\d\\d").containsMatchIn(log))
        assertFalse(log, log.contains("workstation"))
        val key = phone.keys.getOrMake()
        val secrets =
            phone.keysFolder.listFiles().orEmpty().map { it.readBytes() } +
                listOf(key.blob, ssh.hostKey.blob)
        assertEquals(4, secrets.size)
        for (secret in secrets) {
            assertFalse(log, log.contains(Base64.getEncoder().encodeToString(secret).take(20)))
        }
    }

    @Test
    fun anUnknownHostKeyIsAskedAboutOnlyInAnAttemptOfThePerson() = sshTest {
        val ssh = ssh(pin = false)
        val machine = machine(ssh.address)
        machine.start()
        assertEquals(
            MachineState.NeedsPerson(HostKeyUnknown(ssh.address)),
            machine.reaches<MachineState.NeedsPerson>(),
        )
        phone.prompts.askedNothing()
        phone.prompts.onHostKey = { true }
        machine.connect()
        machine.reaches<MachineState.Connected>()
        assertEquals(1, phone.prompts.hostKeyQuestions.size)
    }

    @Test
    fun anAddressWithAChangedHostKeyIsNeverSignedInToAndAnotherIsUsed() = sshTest {
        val changed = ssh(pin = false)
        val stored = hostKeyOf(ed25519Pair())
        phone.knownHosts.trust("machine-1", changed.address, stored)
        val good = ssh()
        val machine = machine(changed.address, good.address)
        machine.start()
        assertEquals(
            listOf(
                HostKeyChanged(changed.address, stored.fingerprint, changed.hostKey.fingerprint)
            ),
            machine.reaches<MachineState.Connected>().changedHostKeys,
        )
        assertEquals(0, changed.authCalls.get())
    }

    @Test
    fun forgettingAHostKeyDuringAnAttemptCountsFromTheNext() = sshTest {
        val ssh = ssh(ServerAuth(stallNone = true), pin = false)
        val stored = ssh.hostKey
        phone.knownHosts.trust("machine-1", ssh.address, stored)
        val machine = machine(ssh.address)
        machine.start()
        awaitSignIn(ssh)
        phone.knownHosts.forget("machine-1", ssh.address)
        machine.close()
        machine.start()
        assertEquals(
            MachineState.NeedsPerson(HostKeyUnknown(ssh.address)),
            machine.reaches<MachineState.NeedsPerson>(),
        )
        assertEquals(null, phone.knownHosts.find("machine-1", ssh.address))
        phone.prompts.askedNothing()
    }

    private fun awaitSignIn(ssh: TestSshServer) {
        while (ssh.authCalls.get() == 0) Thread.yield()
    }

    private suspend fun atEachStep(
        body: suspend (step: String, machine: MachineConnection, stop: suspend () -> Unit) -> Unit
    ) {
        val keyboard = Keyboard(prompts = listOf("Pin:" to false), answers = listOf("1"))
        val steps: Map<String, suspend (CoroutineScope) -> MachineConnection> =
            mapOf(
                "connecting" to
                    { scope ->
                        val silent = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
                        val machine = machine(Address("127.0.0.1", silent.localPort), scope = scope)
                        machine.start()
                        val accepted = silent.accept()
                        scope.coroutineContext.job.invokeOnCompletion {
                            accepted.close()
                            silent.close()
                        }
                        machine
                    },
                "asking about the host key" to
                    { scope ->
                        val asked = CompletableDeferred<Unit>()
                        phone.prompts.onHostKey = {
                            asked.complete(Unit)
                            awaitCancellation()
                        }
                        val machine = machine(ssh(pin = false).address, scope = scope)
                        machine.connect()
                        asked.await()
                        machine
                    },
                "signing in" to
                    { scope ->
                        val ssh = ssh(ServerAuth(stallNone = true))
                        val machine = machine(ssh.address, scope = scope)
                        machine.start()
                        awaitSignIn(ssh)
                        machine
                    },
                "asking a question" to
                    { scope ->
                        val asked = CompletableDeferred<Unit>()
                        phone.prompts.onQuestion = {
                            asked.complete(Unit)
                            awaitCancellation()
                        }
                        val ssh = ssh(ServerAuth(keyboard = keyboard))
                        val machine = machine(ssh.address, scope = scope)
                        machine.connect()
                        asked.await()
                        machine
                    },
                "waiting for the status line" to
                    { scope ->
                        val ssh = ssh()
                        ssh.behaviour = ssh.handOver()
                        val machine = machine(ssh.address, scope = scope)
                        machine.start()
                        ssh.nextRemoteCommand()
                        machine
                    },
                "waiting for the hello" to
                    { scope ->
                        val started = CompletableDeferred<Unit>()
                        val behaviour =
                            scripted(
                                peer = {
                                    it.stdin.read()
                                    started.complete(Unit)
                                    it.awaitExit()
                                }
                            )
                        val machine = machine(ssh(behaviour = behaviour).address, scope = scope)
                        machine.start()
                        started.await()
                        machine
                    },
                "connected" to
                    { scope ->
                        val machine = machine(ssh().address, scope = scope)
                        machine.start()
                        machine.reaches<MachineState.Connected>()
                        machine
                    },
            )
        for ((step, reach) in steps) {
            val job = SupervisorJob(phone.scopeJob)
            val machine = reach(CoroutineScope(phone.scope.coroutineContext + job))
            body(step, machine) { job.cancelAndJoin() }
            machines.forEach { it.awaitNoSessions() }
            ClientThreads.awaitNone()
            job.cancelAndJoin()
        }
    }

    @Test
    fun closingAtAnyStepLeavesNothingOpen() = sshTest {
        atEachStep { step, machine, _ ->
            assertTrue(step, machine.state.value != MachineState.Idle)
            machine.close()
            machine.reaches<MachineState.Idle>()
        }
    }

    @Test
    fun cancellingTheScopeAtAnyStepLeavesNothingOpen() = sshTest {
        atEachStep { step, machine, stop ->
            assertTrue(step, machine.state.value != MachineState.Idle)
            stop()
            assertEquals(step, MachineState.Idle, machine.state.value)
        }
    }
}
