package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.setup.*
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

/** How a computer without what it needs answers a hand-over. */
private const val NOT_TAKEN = 22

private val emptyDirectory =
    Json.parseToJsonElement("""{"epoch":"test","seq":1,"reset":true,"entities":[]}""").jsonObject

private class PanelChannel(
    private val requests: ConcurrentLinkedQueue<Request>,
    private val answer: (Request) -> JsonObject?,
) : SshCommand {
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
            val result = answer(request) ?: emptyDirectory
            withContext(Dispatchers.Main) {
                stdout.send(encodeMessage(Reply.Success(request.id, result)))
            }
        }
    }

    override suspend fun exitStatus() = exit.await()

    override suspend fun finishInput() = Unit

    override suspend fun awaitClose() = Unit

    override fun release() = Unit

    override suspend fun probe() = Unit
}

internal class PanelPeer(
    private val features: List<String> = emptyList(),
    /** Null leaves a request to the reply with an empty directory. */
    private val answer: (Request) -> JsonObject? = { null },
) : SshConnection {
    val requests = ConcurrentLinkedQueue<Request>()
    var old = false
    var installed = "1.0.0"
    var installs = false
    var missing = false
    var damaged = false
    var service = "no"
    var update = "none"
    var installExit = 255
    val replies = ConcurrentLinkedQueue<String>()
    val changes = ConcurrentLinkedQueue<String>()

    override suspend fun signIn(user: String, handler: SignInHandler) = SignInResult.Success

    override suspend fun close() = Unit

    override fun abort() = Unit

    override suspend fun run(command: String): SshCommand =
        PanelChannel(requests, answer).apply {
            if (command == ATTACH_COMMAND) {
                if (old) finish(2)
                else if (damaged || missing && installed == "none") {
                    stdout.send("WHALESHARK-ATTACH 1 not-installed\n".encodeToByteArray())
                    finish(0)
                } else {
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
                            "handOver" -> {
                                changes.add(operation)
                                ""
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
service=$service
update=$update
result=none
versions=0.9.0
"""
                        }
                    stdout.trySend("WHALESHARK-SETUP\n$text".encodeToByteArray())
                    finish(
                        when (operation) {
                            "handOver" -> NOT_TAKEN
                            "install" -> if (installs) 0 else installExit
                            else -> 0
                        }
                    )
                }
            }
        }
}

class MachineServerPanelTest : ShellFixture() {
    private val scope by lazy { app.scope + SupervisorJob(app.scope.coroutineContext.job) }
    private var peer = PanelPeer {
        if (it.method == "server.activity") Json.parseToJsonElement("""{"busy":false}""").jsonObject
        else null
    }
    private val address = Address("test.example", 22)
    private lateinit var machine: MachineConnection
    private lateinit var setup: MachineSetup
    private lateinit var panel: MachineServerPanel
    private val added = AddedConnections()
    private var pauses = InstallPauses()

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
        panel = MachineServerPanel(machine, setup, scope, added, pauses)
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

    private fun connectAdded(): Probe? {
        peer.installed = "none"
        peer.missing = true
        added.add("m")
        start()
        val factsBeforeConnecting = panel.current().offer?.facts
        compose.runOnUiThread { machine.start() }
        return factsBeforeConnecting
    }

    @Test
    fun anAddedConnectionInstallsByItselfOnceAndLeavesNothingToDismiss() {
        peer.installs = true
        connectAdded()
        awaitState { machine.state.value is MachineState.Connected }
        awaitState { panel.current().progress.action == null && !panel.current().busy }
        assertEquals(listOf("stage", "install"), peer.changes.toList())
        assertFalse(added.holds("m"))
        peer.installed = "none"
        compose.runOnUiThread { machine.retryAfterChange(machine.currentAttach) }
        awaitState { machine.state.value is MachineState.NotInstalled }
        awaitState { panel.current().offer?.install == true && !panel.current().busy }
        assertEquals(2, peer.changes.size)
    }

    @Test
    fun aFailedInstallKeepsItsReasonAndIsNotRepeatedAtOnce() {
        peer.installExit = 1
        connectAdded()
        awaitState { panel.current().installFailed && !panel.current().busy }
        assertEquals(listOf("stage", "install"), peer.changes.toList())
        assertTrue(added.holds("m"))
        compose.runOnUiThread { machine.retryAfterChange(machine.currentAttach) }
        awaitState { machine.state.value is MachineState.NotInstalled && !panel.current().busy }
        assertEquals(2, peer.changes.size)
    }

    @Test
    fun anInstallThatFailedGoesOnByItselfTheNextTimeUntilItWorked() {
        pauses = InstallPauses(cutOff = 1.milliseconds, failed = 1.milliseconds)
        for (exit in listOf(1, 255)) {
            peer.changes.clear()
            peer.installExit = exit
            peer.installs = false
            if (exit == 1) connectAdded() else added.add("m")
            awaitState { panel.current().installFailed && !panel.current().busy }
            peer.installs = true
            compose.runOnUiThread { machine.retryAfterChange(machine.currentAttach) }
            awaitState { machine.state.value is MachineState.Connected && !added.holds("m") }
            peer.installed = "none"
            compose.runOnUiThread { machine.retryAfterChange(machine.currentAttach) }
            awaitState { machine.state.value is MachineState.NotInstalled }
            awaitState { panel.current().offer?.install == true && !panel.current().busy }
        }
    }

    @Test
    fun anInstallThatWasNotDoneWhenTheAppClosedStartsWithTheNextOne() {
        peer.installExit = 1
        connectAdded()
        awaitState { panel.current().installFailed && !panel.current().busy }
        compose.runOnUiThread { panel.close() }
        peer.installs = true
        setup.cancel()
        setup = SetupFixture.withRelease(machine, scope)
        panel = MachineServerPanel(machine, setup, scope, added)
        awaitState { machine.state.value is MachineState.Connected && !added.holds("m") }
    }

    @Test
    fun anInstallThatThePersonPressedAndThatFailedIsNotRepeatedAtOnce() {
        peer.installExit = 1
        peer.installed = "none"
        peer.missing = true
        start(attach = true)
        awaitState { panel.current().offer?.install == true && !panel.current().busy }
        assertTrue(peer.changes.isEmpty())
        send(ServerCommand.INSTALL)
        awaitState { panel.current().installFailed && !panel.current().busy }
        assertTrue(added.holds("m"))
        compose.waitForIdle()
        assertEquals(listOf("stage", "install"), peer.changes.toList())
    }

    @Test
    fun aComputerThatIsWantedLaterGetsItsServerWithoutAnotherConnection() {
        peer.installs = true
        peer.installed = "none"
        peer.missing = true
        start(attach = true)
        awaitState { panel.current().offer?.install == true && !panel.current().busy }
        compose.runOnUiThread { panel.want() }
        awaitState { machine.state.value is MachineState.Connected && !added.holds("m") }
    }

    @Test
    fun anAddedConnectionOffersRepairWithoutAutomaticallyReplacingFiles() {
        peer.installed = "2.0.0"
        peer.damaged = true
        added.add("m")
        start(attach = true)
        awaitState { panel.current().repair && !panel.current().busy }
        assertEquals(InstallNext.REPAIR, panel.current().installNext())
        assertTrue(peer.changes.isEmpty())
        send(ServerCommand.INSTALL)
        finished(Operation.INSTALL)
        assertEquals(listOf("stage", "install"), peer.changes.toList())
    }

    @Test
    fun anAddedConnectionNeverReplacesAServerWithoutAsking() {
        peer.service = "yes"
        val before = connectAdded()
        var view = panel.current()
        awaitState {
            view = panel.current()
            machine.state.value is MachineState.NotInstalled &&
                view.offer?.facts !== before &&
                view.offer?.replaces == true &&
                !view.busy
        }
        compose.waitForIdle()
        assertTrue(peer.changes.isEmpty())
        assertTrue(view.adding)
        assertEquals(InstallNext.INSTALL, view.installNext())
        assertEquals(
            "Whaleshark was set up on office before, but its program is gone.",
            view.whyNotInstalled("office"),
        )
    }

    @Test
    fun aServerOutOfReachIsUpdatedFromHereOnceThePersonSaysSo() {
        peer.old = true
        start(attach = true)
        assertNotNull(panel.current().offer?.confirmation)
        awaitState { panel.updates.stage.value == UpdateStage.Older(asks = true) }
        compose.runOnUiThread { panel.updates.update(now = true) }
        awaitState { panel.updates.stage.value is UpdateStage.Failed }
        assertEquals(listOf("handOver", "stage", "install"), peer.changes.toList())
    }

    @Test
    fun aHandedUpdateWaitsForConsentToStopAnotherSession() {
        fun working(seq: Int, vararg ids: String): JsonObject {
            val sessions =
                ids.joinToString(",") {
                    """{"kind":"session","id":"$it","seq":$seq,"data":{"project":"p","agent":"a",
                "title":"$it","state":"working","created":1,"lastActivity":1}}"""
                }
            return Json.parseToJsonElement(
                    """{"epoch":"test","seq":$seq,"reset":true,"entities":[$sessions]}"""
                )
                .jsonObject
        }
        var directory = working(1, "a")
        var otherWork = true
        peer = PanelPeer {
            if (it.method == "server.activity")
                Json.parseToJsonElement("""{"busy":$otherWork,"midStep":true}""").jsonObject
            else directory
        }
        peer.update = "abcdefabcdef person wait 2.0.0"
        start(attach = true)
        awaitState {
            panel.updates.stage.value == UpdateStage.Waiting(true, false, updateId = "abcdefabcdef")
        }
        directory = working(2, "a", "b")
        compose.runOnUiThread { panel.updates.updateNow(setOf("a")) }
        val refused = finished(Operation.HURRY_HANDED) as Outcome.Failure
        val waiting = UpdateStage.Waiting(true, false, updateId = "abcdefabcdef")
        awaitState { panel.updates.stage.value == waiting.copy(problem = refused.message) }
        fun asked() = peer.requests.count { it.method == "server.activity" }
        val before = asked()
        compose.runOnUiThread { panel.updates.updateNow(setOf("a", "b")) }
        awaitState {
            asked() > before &&
                setup.progress.value.result is Outcome.Failure &&
                panel.updates.stage.value ==
                    waiting.copy(
                        problem =
                            "Other work was running when you tried to update. Try again once it finishes."
                    )
        }
        otherWork = false
        compose.runOnUiThread { panel.updates.updateNow(setOf("a", "b")) }
        awaitState { setup.progress.value.result == Outcome.HandedOver }
    }

    @Test
    fun aComputerThatCannotUpdateAloneIsUpdatedFromHere() {
        peer.installs = true
        start(attach = true)
        awaitState { panel.updates.stage.value == UpdateStage.Older(asks = false) }
        compose.runOnUiThread { panel.updates.update() }
        awaitState { panel.updates.stage.value == UpdateStage.None }
        assertEquals(listOf("handOver", "stage", "install"), peer.changes.toList())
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
        awaitState { panel.current().refreshFailure != null }
        val fresh = review()
        peer.replies.add(plan)
        peer.replies.add(
            """{"from":"1.0.0","to":"0.9.0","restoredBackup":null,"keptDatabase":null}"""
        )
        send(ServerCommand.ROLLBACK, fresh)
        val result = finished(Operation.ROLLBACK)
        assertTrue((result as? Outcome.Failure)?.message, result is Outcome.RolledBack)
        assertNull(panel.current().progress.action)
    }
}
