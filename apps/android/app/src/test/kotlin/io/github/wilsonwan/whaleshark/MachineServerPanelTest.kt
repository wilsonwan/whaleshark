package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.setup.*
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

private class PanelChannel(private val requests: ConcurrentLinkedQueue<Request>) : SshCommand {
    override val stdout = Channel<ByteArray>(Channel.UNLIMITED)
    override val stderr = Channel<ByteArray>(Channel.UNLIMITED)
    private val exit = CompletableDeferred<Int>()
    private val decoder = FrameDecoder()
    var protocol = false
    var respond: (String) -> Unit = {}

    fun finish(code: Int) {
        stdout.close()
        stderr.close()
        exit.complete(code)
    }

    override suspend fun write(bytes: ByteArray) {
        if (!protocol) return respond(bytes.decodeToString())
        decoder.push(bytes)
        while (true) {
            val frame = decoder.next() as? DecodeResult.Message ?: return
            val request =
                (parseMessage(frame.body) as ParsedMessage.Known).message as? Request ?: continue
            requests.add(request)
            val directory =
                Json.parseToJsonElement("""{"epoch":"test","seq":1,"reset":true,"entities":[]}""")
                    .jsonObject
            withContext(Dispatchers.Main) {
                stdout.send(encodeMessage(Reply.Success(request.id, directory)))
            }
        }
    }

    override suspend fun exitStatus() = exit.await()

    override suspend fun finishInput() = Unit

    override suspend fun awaitClose() = Unit

    override fun release() = Unit

    override suspend fun probe() = Unit
}

internal class PanelPeer(private val features: List<String> = emptyList()) : SshConnection {
    val requests = ConcurrentLinkedQueue<Request>()
    var old = false
    var installed = "1.0.0"
    var installs = false
    val replies = ConcurrentLinkedQueue<String>()
    val changes = ConcurrentLinkedQueue<String>()

    override suspend fun signIn(user: String, handler: SignInHandler) = SignInResult.Success

    override suspend fun close() = Unit

    override fun abort() = Unit

    override suspend fun run(command: String): SshCommand =
        PanelChannel(requests).apply {
            if (command == ATTACH_COMMAND) {
                if (old) finish(2)
                else {
                    protocol = true
                    stdout.send(
                        "WHALESHARK-ATTACH 1 ok\n".encodeToByteArray() +
                            PREAMBLE +
                            encodeMessage(
                                Hello(
                                    PROTOCOL_MAJOR.toLong(),
                                    features,
                                    AppInfo("server", installed),
                                )
                            )
                    )
                }
            } else {
                respond = { input ->
                    val operation = input.substringBefore(" ")
                    val text =
                        when (operation) {
                            "stage" -> {
                                changes.add(operation)
                                "STAGED /test\n"
                            }
                            "install" -> {
                                changes.add(operation)
                                if (installs) installed = "2.0.0"
                                "STEP install\n"
                            }
                            else ->
                                replies.poll()
                                    ?: """os=Linux
arch=aarch64
libc=glibc 2.38
systemd=yes
linger=yes
fetch=curl
packages=apt
tools=sha256sum tar gzip
free=800000
current=$installed
service=no
versions=0.9.0
"""
                        }
                    stdout.trySend("WHALESHARK-SETUP\n$text".encodeToByteArray())
                    finish(if (operation == "install" && !installs) 255 else 0)
                }
            }
        }
}

class MachineServerPanelTest : ShellFixture() {
    private val scope by lazy { app.scope + SupervisorJob(app.scope.coroutineContext.job) }
    private val peer = PanelPeer()
    private val address = Address("test.example", 22)
    private lateinit var machine: MachineConnection
    private lateinit var setup: MachineSetup
    private lateinit var panel: MachineServerPanel

    @After fun stop() = scope.cancel()

    private fun start(attach: Boolean = false) {
        val key = app.offered
        val known = app.engine.knownHosts
        known.trust("m", address, key)
        val client = SshClient { _, _, trusts ->
            if (trusts(key)) SshConnectResult.Connected(peer) else SshConnectResult.HostKeyRefused
        }
        val entry = MachineEntry("m", "office", "sam", listOf(address))
        val parts =
            ConnectionParts(
                client,
                app.engine.phoneKeys,
                known,
                shell.prompts,
                { false },
                {},
                "2.0.0",
            )
        machine = MachineConnection(entry, parts, scope)
        setup = SetupFixture.withRelease(machine, scope)
        panel = MachineServerPanel(machine, setup, scope)
        if (attach) {
            machine.start()
            awaitState {
                val state = machine.state.value
                check(state !is MachineState.Failed && state !is MachineState.Reconnecting) {
                    state
                }
                machine.currentAttach != null
            }
        }
        if (!peer.old) send(ServerCommand.OPEN)
        val result = finished(Operation.PROBE)
        assertTrue((result as? Outcome.Failure)?.message, result is Outcome.Checked)
    }

    private fun send(command: ServerCommand, shown: ServerView = panel.current()) {
        compose.runOnUiThread { panel.send(command, shown) }
    }

    private fun awaitState(condition: () -> Boolean) {
        compose.waitUntil(10000) { compose.runOnIdle(condition) }
    }

    private fun finished(action: Operation): Outcome {
        awaitState {
            setup.progress.value.let { it.action == action && it.result != null }
        }
        return checkNotNull(setup.progress.value.result)
    }

    @Test
    fun independentAndCancelledProbesKeepUnknownInstallOutcome() {
        peer.installed = "none"
        start()
        send(ServerCommand.INSTALL)
        val failure = finished(Operation.INSTALL) as Outcome.Failure
        assertEquals(failure.message, 255, failure.step?.exit)
        assertTrue(failure.step?.unknown == true)
        val before = panel.current().offer?.facts
        val probe = scope.async { setup.probe(person = false) }
        awaitState { probe.isCompleted }
        val checked = setup.progress.value.result as Outcome.Checked
        assertNotSame(before, checked.facts)
        assertSame(checked.facts, panel.current().offer?.facts)
        assertSame(failure, panel.current().progress.result)
        app.engine.knownHosts.forget("m", address)
        send(ServerCommand.CHECK)
        awaitTag("trust")
        assertSame(failure, panel.current().progress.result)
        tap("cancel")
        finished(Operation.PROBE)
        val after = panel.current()
        assertSame(failure, after.progress.result)
        assertTrue(after.failure?.unknown == true)
        assertNotNull(after.refreshFailure)
        assertEquals(
            panel.current().failure?.message,
            listOf("stage", "install"),
            peer.changes.toList(),
        )
    }

    @Test
    fun anInstallIsForgottenOnceTheComputerAnswers() {
        peer.installed = "none"
        peer.installs = true
        start()
        send(ServerCommand.INSTALL)
        assertTrue(finished(Operation.INSTALL) is Outcome.Installed)
        assertTrue(panel.current().progress.result is Outcome.Installed)
        compose.runOnUiThread { machine.start() }
        awaitState { panel.current().progress.action == null }
        send(ServerCommand.CHECK)
        finished(Operation.PROBE)
        assertNull(panel.current().progress.result as? Outcome.Installed)
    }

    @Test
    fun updateAnywayConfirmsTheDisplayedOldServerOffer() {
        peer.old = true
        start(attach = true)
        assertNotNull(panel.current().offer?.confirmation)
        send(ServerCommand.ANYWAY)
        finished(Operation.UPDATE)
        assertEquals(
            panel.current().failure?.message,
            listOf("stage", "install"),
            peer.changes.toList(),
        )
    }

    @Test
    fun waitingOnlyStagesAndAnOldCancelCannotStopANewWait() {
        start()
        send(ServerCommand.WAIT)
        awaitState { setup.progress.value.waiting || panel.current().failure != null }
        assertTrue(panel.current().failure?.message, setup.progress.value.canCancel)
        val first = panel.current()
        send(ServerCommand.CANCEL, first)
        assertEquals(Outcome.Cancelled, finished(Operation.UPDATE))
        send(ServerCommand.WAIT)
        awaitState { setup.progress.value.waiting }
        compose.runOnUiThread { panel.sendIfCurrent(ServerCommand.CANCEL, first) }
        assertTrue(setup.progress.value.waiting)
        assertNotNull(panel.current().refreshFailure)
        assertEquals(listOf("stage", "stage"), peer.changes.toList())
    }

    @Test
    fun rollbackUsesOnlyTheReviewedPlanOnItsOriginalAttempt() {
        start(attach = true)
        val plan = """{"from":"1.0.0","to":"0.9.0","restoresBackupFrom":null}"""
        fun review(): ServerView {
            peer.replies.add(plan)
            send(ServerCommand.PREVIEW)
            val result = finished(Operation.PREVIEW)
            assertTrue((result as? Outcome.Failure)?.message, result is Outcome.Reviewed)
            val reviewed = result as Outcome.Reviewed
            return panel.current().also {
                assertSame(reviewed.plan, it.offer?.plan)
                assertSame(machine.currentAttach, it.attempt)
            }
        }
        val first = review()
        val second = review()
        assertNotSame(first.offer?.plan, second.offer?.plan)
        send(ServerCommand.ROLLBACK, first)
        assertNotNull(panel.current().refreshFailure)
        assertSame(second.offer?.plan, panel.current().offer?.plan)
        machine.retryAfterChange(checkNotNull(machine.currentAttach))
        awaitState { machine.currentAttach != null && machine.currentAttach !== second.attempt }
        assertNull(panel.current().offer?.plan)
        send(ServerCommand.ROLLBACK, second)
        assertNotNull(panel.current().refreshFailure)
        val fresh = review()
        peer.replies.add(plan)
        peer.replies.add(
            """{"from":"1.0.0","to":"0.9.0","restoredBackup":null,"keptDatabase":null}"""
        )
        send(ServerCommand.ROLLBACK, fresh)
        val result = finished(Operation.ROLLBACK)
        assertTrue((result as? Outcome.Failure)?.message, result is Outcome.RolledBack)
    }
}
