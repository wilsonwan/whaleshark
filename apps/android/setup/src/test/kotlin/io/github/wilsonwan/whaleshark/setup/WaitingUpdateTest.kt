package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.protocol.SESSIONS_GO_ON
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class WaitingUpdateTest : SetupFixture() {
    private val scripts = Scripts()
    private val peer = protocol()
    private lateinit var setup: MachineSetup
    private lateinit var connections: MachineConnections
    private lateinit var link: ScriptedServer.Link
    @Volatile private var login: suspend (SignInHandler) -> Unit = {}
    @Volatile private var channel: suspend () -> Unit = {}
    @Volatile private var closing: suspend (Int) -> Unit = {}
    private val opened = AtomicInteger()
    @Volatile private var permission = true
    @Volatile private var verification: LaunchPause? = null

    @Before
    fun prepare() {
        server.setup = scripts::respond
        server.behaviour = peer.behind()
        val client = SshlibClient()
        val controlled = SshClient { address, type, trusts ->
            val opened = client.connect(address, type, trusts)
            if (opened !is SshConnectResult.Connected) return@SshClient opened
            val remote = opened.connection
            val number = this.opened.incrementAndGet()
            SshConnectResult.Connected(
                object : SshConnection by remote {
                    override suspend fun signIn(
                        user: String,
                        handler: SignInHandler,
                    ): SignInResult {
                        return try {
                            login(handler)
                            remote.signIn(user, handler)
                        } catch (e: Exception) {
                            SignInResult.Failed(e)
                        }
                    }

                    override suspend fun run(command: String): SshCommand? {
                        if (command == "sh -s") channel()
                        return remote.run(command)
                    }

                    override suspend fun close() {
                        closing(number)
                        remote.close()
                    }
                }
            )
        }
        connections = MachineConnections(phone.scope, phone.parts(client = controlled))
        val entry = phone.entry(server.address)
        connections.update(listOf(entry))
        machine = checkNotNull(connections.get(entry.id))
        setup =
            MachineSetup(machine, phone.scope, fixtureRelease) {
                if (setup.progress.value.step == Step.INSTALL) verification?.pause()
                permission
            }
    }

    private suspend fun liveWithServerWork() {
        val original = peer.answer
        peer.answer = {
            if (it.method == "server.activity" && setup.progress.value.canCancel)
                Reply.Success(it.id, buildJsonObject { put("busy", true) })
            else original(it)
        }
        live()
    }

    private suspend fun live() {
        connections.appVisible()
        link = peer.links.receive()
        machine.state.first { it is MachineState.Connected }
        assertTrue(setup.probe() is Outcome.Checked)
    }

    private suspend fun change(seq: Long, state: String, id: String = "s") {
        val event = Event("directory.changed", directory(seq, state, seq - 1, id = id))
        try {
            coroutineScope {
                launch(start = CoroutineStart.UNDISPATCHED) { machine.events.first { it == event } }
                link.send(event)
                machine.directory.snapshot.first { it.cursor?.seq == seq }
            }
        } catch (timeout: TimeoutCancellationException) {
            throw AssertionError(
                "Timed out waiting for directory sequence $seq in state $state",
                timeout,
            )
        }
    }

    @Test
    fun updateNowWakesTheSameStageOnASeparateBackgroundConnection() = loopback {
        liveWithServerWork()
        val opened = server.sessionsOpened.get()
        assertEquals(Outcome.Waiting, setup.update(false))
        assertEquals(opened + 1, server.sessionsOpened.get())
        assertTrue(setup.progress.value.canCancel)
        setup.update(true, true, setup.ready()).refusal()
        assertEquals(Outcome.Waiting, setup.update(true))
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(listOf("probe", "probe", "stage", "probe", "install", "probe"), scripts.calls)
        assertTrue(server.sessionsOpened.get() >= opened + 3)
        assertFalse(setup.progress.value.canCancel)
        assertEquals("There is no waiting update.", setup.cancelUpdate().refusal().message)
    }

    @Test
    fun theNewServerIsReadWhileTheOldLinkStillCloses() = loopback {
        live()
        val firstOpened = 1
        val closes = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        closing = { number ->
            if (number == firstOpened) {
                closes.complete(Unit)
                release.await()
            }
        }
        scripts.before = { command, _ -> if (command == "install") login = { closes.await() } }
        try {
            assertEquals(Outcome.Installed("1.2.3"), setup.update(true))
            assertNull(setup.progress.value.refreshFailure)
        } finally {
            release.complete(Unit)
        }
        machine.state.first { it !is MachineState.Connected }
        machine.state.first { it is MachineState.Connected }
    }

    @Test
    fun busyAndDisconnectedLinksCannotWakeOrSpendTheStage() = loopback {
        liveWithServerWork()
        change(2, "working")
        assertEquals(
            "An agent is working on Workbench. Update when it finishes.",
            setup.update(true).refusal().message,
        )
        assertFalse("stage" in scripts.calls)
        assertEquals(Outcome.Waiting, setup.update(false))
        change(3, "needs-you")
        setup.update(true).refusal()
        assertTrue(setup.progress.value.canCancel)
        change(4, "idle")
        machine.close()
        machine.state.first { it == MachineState.Idle }
        assertEquals(
            "The app cannot tell whether Workbench is idle.",
            setup.update(true).refusal().message,
        )
        assertEquals(Outcome.Cancelled, setup.cancelUpdate())
        assertEquals(1, scripts.calls.count { it == "stage" })
        assertFalse("install" in scripts.calls)
    }

    @Test
    fun aResumableTurnHoldsAnUpdateAndARollbackUntilItEnds() = loopback {
        peer.greeting = protocol(features = listOf(SESSIONS_GO_ON)).greeting
        live()
        change(2, "working")
        setup.setupState.first { it is SetupState.Ready && it.idle == Idle.BUSY }
        assertEquals(Idle.BUSY, setup.ready().idle)
        assertEquals(Idle.BUSY, setup.ready().idleToRollBack)
        assertTrue(setup.rollbackPreview() is Outcome.Reviewed)
        assertEquals(
            "An agent is working on Workbench. Update when it finishes.",
            setup.rollback(setup.ready()).refusal().message,
        )
        assertEquals(Outcome.Waiting, setup.update(false))
        change(3, "needs-you")
        assertFalse("install" in scripts.calls)
        val original = peer.answer
        peer.answer = {
            if (it.method == "server.activity") original(it)
            else Reply.Success(it.id, directory(4, "idle"))
        }
        change(4, "idle")
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
    }

    @Test
    fun theFirstIdleServerReplyEndsTheWait() = loopback {
        live()
        val checks = IdleChecks(machine)
        val target = setup.ready().target
        runTest {
            var busy = true
            val waiting = async { checks.await(target, MutableStateFlow(null)) { !busy } }
            delay(61.seconds)
            assertFalse(waiting.isCompleted)
            busy = false
            delay(1.seconds)
            testScheduler.runCurrent()
            assertTrue(waiting.isCompleted)
            assertTrue(checks.current(checkNotNull(waiting.await())))
        }
    }

    @Test
    fun aBriefAbsenceAndBriefWorkEachInvalidateAnIdleReading() = loopback {
        live()
        val target = setup.ready().target
        val checks = IdleChecks(machine)
        val first = checkNotNull(checks.read(target, true))
        connections.appHidden()
        assertNull(checks.read(target, true))
        connections.appVisible()
        assertFalse(checks.current(first))
        val next = checkNotNull(checks.read(target, true))
        change(2, "working")
        change(3, "idle")
        assertFalse(checks.current(next))
        assertNotNull(checks.read(target, true))
    }

    @Test
    fun theTenSecondBudgetIncludesAnEarlierSubscription() = loopback {
        live()
        val checks = IdleChecks(machine)
        val stamp = checkNotNull(checks.read(setup.ready().target, false))
        val requested = CompletableDeferred<Unit>()
        peer.answer = {
            requested.complete(Unit)
            null
        }
        val earlier = async { machine.directory.subscribe() }
        requested.await()
        runTest {
            val pending = async { checks.refresh(stamp) }
            delay(9999.milliseconds)
            assertFalse(pending.isCompleted)
            delay(1.milliseconds)
            testScheduler.runCurrent()
            assertTrue(pending.isCompleted)
            assertNull(pending.await())
        }
        assertEquals(2, peer.requests.size)
        link.send(Reply.Success(peer.requests.last().id, directory(1)))
        earlier.await()
    }

    @Test
    fun cancelWinsDuringLoginTheWakeProbeAndTheFinalDirectoryCall() = loopback {
        liveWithServerWork()
        for (where in listOf("login", "probe", "directory")) {
            val staged = setup.update(false)
            assertEquals("stage for $where", Outcome.Waiting, staged)
            val entered = CompletableDeferred<Unit>()
            val release = CompletableDeferred<Unit>()
            val previous = peer.answer
            when (where) {
                "login" -> login = {
                        entered.complete(Unit)
                        awaitCancellation()
                    }
                "probe" -> scripts.before = { _, _ ->
                        entered.complete(Unit)
                        runBlocking { withTimeout(WAIT_SECONDS.seconds) { release.await() } }
                    }
                else -> peer.answer = {
                        if (it.method != "directory.subscribe") previous(it)
                        else {
                            entered.complete(Unit)
                            null
                        }
                    }
            }
            assertEquals("wake for $where", Outcome.Waiting, setup.update(true))
            entered.await()
            try {
                assertEquals("cancel during $where", Outcome.Cancelled, setup.cancelUpdate())
                val progress = setup.progress.value
                assertEquals("result after $where", Outcome.Cancelled, progress.result)
                assertFalse(progress.canCancel)
                assertFalse(progress.waiting)
            } finally {
                release.complete(Unit)
                login = {}
                scripts.before = { _, _ -> }
                if (where == "directory") {
                    link.send(Reply.Success(peer.requests.last().id, directory(1)))
                }
                peer.answer = previous
            }
            assertFalse("install" in scripts.calls)
        }
    }

    @Test
    fun activityAfterTheFreshReplyRestartsTheWaitAndClosesTheBlock() = loopback {
        liveWithServerWork()
        setup.update(false)
        val ready = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        channel = {
            if (setup.progress.value.step == Step.INSTALL) {
                ready.complete(Unit)
                resume.await()
            }
        }
        setup.update(true)
        ready.await()
        change(2, "needs-you")
        change(3, "idle")
        resume.complete(Unit)
        setup.progress.first { it.waiting && it.step == null }
        assertFalse("install" in scripts.calls)
        assertEquals(Outcome.Cancelled, setup.cancelUpdate())
    }

    @Test
    fun cancellationEndsAtTheFirstInstallByte() = loopback {
        liveWithServerWork()
        setup.update(false)
        val launched = CompletableDeferred<RemoteCommand>()
        scripts.before = { name, remote ->
            if (name == "install") {
                launched.complete(remote)
                remote.awaitExit()
            }
        }
        setup.update(true)
        val command = launched.await()
        try {
            setup.cancelUpdate().refusal()
            assertFalse(setup.progress.value.canCancel)
        } finally {
            command.exit(0)
        }
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(1, scripts.calls.count { it == "install" })
    }

    @Test
    fun backgroundSignInKeepsTheStageForOnePersonAttemptEvenIfItHasVanished() = loopback {
        liveWithServerWork()
        setup.update(false)
        login = { it.password() }
        setup.update(true)
        val stopped = setup.finished(Action.UPDATE).refusal()
        assertEquals(NeedsPersonReason.SignInNeeded, stopped.reason)
        assertEquals("Workbench needs you to sign in to finish the update.", stopped.message)
        phone.prompts.askedNothing()
        login = {}
        scripts.failure = "install" to 4
        assertEquals(4, setup.update(true).refusal().step?.exit)
        assertEquals(1, scripts.calls.count { it == "stage" })
        setup.update(true).refusal()
        assertEquals(2, scripts.calls.count { it == "stage" })
    }

    @Test
    fun changingCpuVersionOrPermissionRefusesTheWaitingInstall() = loopback {
        liveWithServerWork()
        for (after in listOf(facts().replace("x86_64", "arm64"), FACTS, facts("1.1.0"), facts())) {
            scripts.probe = facts()
            setup.probe()
            assertEquals(Outcome.Waiting, setup.update(false))
            scripts.probe = after
            permission = after != facts()
            setup.update(true)
            setup.finished(Action.UPDATE).refusal()
            assertFalse("install" in scripts.calls)
        }
    }

    @Test
    fun aTurnThatEndsDuringStagingDoesNotWasteTheDownload() = loopback {
        live()
        val original = peer.answer
        scripts.before = { command, _ ->
            if (command == "stage") {
                runBlocking {
                    withTimeout(WAIT_SECONDS.seconds) {
                        change(2, "working")
                        change(3, "idle")
                    }
                }
                peer.answer = {
                    if (it.method == "server.activity") original(it)
                    else Reply.Success(it.id, directory(3, "idle"))
                }
            }
        }
        assertTrue(setup.update(true) is Outcome.Installed)
        assertEquals(1, scripts.calls.count { it == "stage" })
    }

    @Test
    fun aTurnThatStartsDuringStagingKeepsTheDownloadAndWaits() = loopback {
        live()
        scripts.before = { command, _ ->
            if (command == "stage")
                runBlocking { withTimeout(WAIT_SECONDS.seconds) { change(2, "working") } }
        }
        assertEquals(Outcome.Waiting, setup.update(true))
        assertFalse("install" in scripts.calls)
        val original = peer.answer
        peer.answer = {
            if (it.method == "server.activity") original(it)
            else Reply.Success(it.id, directory(3, "idle"))
        }
        change(3, "idle")
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(1, scripts.calls.count { it == "stage" })
    }

    @Test
    fun replacingAPinDuringStagingStopsTheNextCommand() = loopback {
        live()
        scripts.before = { command, _ ->
            if (command == "stage")
                phone.knownHosts.trust(machine.entry.id, server.address, hostKeyOf(ed25519Pair()))
        }
        val failure = setup.update(true).refusal()
        assertTrue(failure.reason is NeedsPersonReason.HostKeyChanged)
        assertFalse("install" in scripts.calls)
    }

    @Test
    fun aRefusedSignInIsForgottenOnceOneWorks() = loopback {
        val password = UUID.randomUUID().toString()
        val protected =
            TestSshServer(auth = ServerAuth(password = password), setup = scripts::respond)
        protected.use {
            phone.pin(it)
            it.behaviour = peer.behind()
            val owner = MachineConnection(phone.entry(it.address), phone.parts(), phone.scope)
            val engine = MachineSetup(owner, phone.scope, fixtureRelease)
            phone.prompts.onQuestion = { "wrong" }
            assertNotNull(engine.probe(true).refusal().reason)
            phone.prompts.onQuestion = { password }
            owner.connect()
            owner.state.first { it is MachineState.Connected }
            assertNull(engine.progress.first { it.result == null }.action)
            phone.prompts.questions.clear()
            engine.cancel()
        }
    }

    @Test
    fun onePersonSignInServesEveryLookAndTheInstall() = loopback {
        val password = UUID.randomUUID().toString()
        val protected =
            TestSshServer(auth = ServerAuth(password = password), setup = scripts::respond)
        protected.use {
            phone.pin(it)
            val owner = MachineConnection(phone.entry(it.address), phone.parts(), phone.scope)
            val engine = MachineSetup(owner, phone.scope, fixtureRelease)
            scripts.probe = facts("none")
            phone.prompts.onQuestion = { password }
            assertTrue(engine.probe(true) is Outcome.Checked)
            assertEquals(Outcome.Installed("1.2.3"), engine.install())
            assertEquals(1, phone.prompts.questions.size)
            phone.prompts.questions.clear()
            assertEquals(listOf("probe", "probe", "stage", "stopped", "probe"), scripts.calls)
            assertNull(engine.progress.value.refreshFailure)
            engine.cancel()
            phone.scope.cancel()
        }
    }

    @Test
    fun busyAtTheLastCheckRefusesRollbackAndConsumesThePlan() = loopback {
        live()
        setup.rollbackPreview()
        channel = {
            if (setup.progress.value.step == Step.ROLLBACK) change(2, "working")
        }
        val result = setup.rollback(setup.ready()).refusal()
        assertTrue(result.message.contains("working"))
        assertFalse("rollback" in scripts.calls)
        assertNull(setup.ready().plan)
    }

    @Test
    fun aLaterSubscriptionSupersedesTheFullReplyBeforeLaunch() = loopback {
        live()
        channel = {
            if (setup.progress.value.step == Step.INSTALL) machine.directory.subscribe(null)
        }
        setup.update(true).refusal()
        assertFalse("install" in scripts.calls)
        assertEquals(3, peer.requests.count { it.method == "directory.subscribe" })
    }

    @Test
    fun aReconnectAndAJumpEachInvalidateAnIdleReading() = loopback {
        live()
        val checks = IdleChecks(machine)
        val target = setup.ready().target
        val first = checkNotNull(checks.read(target, true))
        machine.retryAfterChange(machine.currentAttach!!)
        machine.state.first { it is MachineState.Connected && it.connectionNumber == 1L }
        assertFalse(checks.current(first))
        machine.directory.subscribe(null)
        val next = checkNotNull(checks.read(target, true))
        peer.answer = { Reply.Success(it.id, directory(4)) }
        machine.directory.subscribe(null)
        assertFalse(checks.current(next))
        assertNotNull(checks.read(target, true))
    }

    @Test
    fun aFailedFullCheckNeedsANewBaselineBeforeAnotherWait() = loopback {
        liveWithServerWork()
        assertEquals(Outcome.Waiting, setup.update(false))
        val original = peer.answer
        val recovered = CompletableDeferred<Unit>()
        peer.answer = { request ->
            if (request.method != "directory.subscribe") original(request)
            else {
                peer.answer = {
                    if (it.method == "directory.subscribe") recovered.complete(Unit)
                    original(it)
                }
                Reply.Failure(request.id, ReplyError("internal", "no directory"))
            }
        }
        setup.update(true)
        recovered.await()
        machine.directory.activity.first { it.current && !it.pending }
        assertFalse("install" in scripts.calls)
        assertTrue(setup.progress.value.canCancel)
        assertEquals(Outcome.Waiting, setup.update(true))
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(1, scripts.calls.count { it == "stage" })
    }

    @Test
    fun aSecondSessionBeforeConfirmationNeedsAnotherWarning() = loopback {
        live()
        change(2, "working")
        assertEquals(Outcome.Waiting, setup.update(false))
        change(3, "working", "second")
        assertTrue(setup.hurryWaiting(interrupt = setOf("s")) is Outcome.Failure)
        assertTrue(setup.progress.value.waiting)
        assertEquals(Outcome.Cancelled, setup.cancelUpdate())
        assertFalse("install" in scripts.calls)
    }

    @Test
    fun aSecondSessionDuringVerificationRestartsTheWait() = loopback {
        live()
        change(2, "working")
        val original = peer.answer
        peer.answer = {
            if (it.method == "server.activity") original(it)
            else Reply.Success(it.id, directory(2, "working"))
        }
        verifyWaiting({ setup.hurryWaiting(interrupt = setOf("s")) }) {
            change(3, "working", "second")
        }
    }

    private fun duringVerification(interrupt: suspend () -> Unit) = loopback {
        liveWithServerWork()
        verifyWaiting({ setup.update(true) }, interrupt)
    }

    private suspend fun verifyWaiting(wake: suspend () -> Outcome, interrupt: suspend () -> Unit) {
        assertEquals(Outcome.Waiting, setup.update(false))
        val pause = LaunchPause()
        verification = pause
        assertEquals(Outcome.Waiting, wake())
        pause.entered.await()
        try {
            interrupt()
        } finally {
            pause.resume.complete(Unit)
        }
        val after = setup.progress.first { it.result != null || it.waiting && it.step == null }
        assertFalse("install" in scripts.calls)
        assertTrue(after.canCancel)
        assertEquals(Outcome.Cancelled, setup.cancelUpdate())
    }

    @Test
    fun workDuringVerificationRestartsTheWait() = duringVerification {
        change(2, "working")
        machine.directory.activity.first { it.busy }
    }

    @Test
    fun hidingDuringVerificationRestartsTheWait() = duringVerification {
        connections.appHidden()
    }

    @Test
    fun disconnectDuringVerificationRestartsTheWait() = duringVerification {
        machine.close()
        machine.state.first { it == MachineState.Idle }
    }

    @Test
    fun anotherSubscriptionDuringVerificationRestartsTheWait() = duringVerification {
        machine.directory.subscribe(null)
    }

    @Test
    fun anIdleEntityOlderThanWorkSeenAcrossAGapCannotAuthoriseAnInstall() = loopback {
        live()
        val recovered = CompletableDeferred<Unit>()
        peer.answer = {
            recovered.complete(Unit)
            Reply.Success(it.id, directory(3, entitySeq = 1))
        }
        link.send(Event("directory.changed", directory(3, "working", 2)))
        recovered.await()
        machine.directory.activity.first { !it.pending }
        setup.update(true)
        assertFalse("install" in scripts.calls)
        assertNull(machine.directory.refresh())
    }

    @Test
    fun aSupersededReplyWithNewerWorkStillPreventsInstallation() = loopback {
        live()
        val first = CompletableDeferred<Long>()
        peer.answer = {
            if (first.complete(it.id)) null else Reply.Success(it.id, directory(1))
        }
        val earlier = async { machine.directory.subscribe(null) }
        val id = first.await()
        machine.directory.subscribe(null)
        link.send(Reply.Success(id, directory(2, "working")))
        earlier.await()
        setup.update(true)
        assertFalse("install" in scripts.calls)
        assertNull(machine.directory.refresh())
    }

    @Test
    fun aWakeFromACancelledWaitCannotSpendAReplacementStage() = loopback {
        liveWithServerWork()
        assertEquals(Outcome.Waiting, setup.update(false))
        val previous = setup.ready()
        assertEquals(Outcome.Cancelled, setup.cancelUpdate())
        scripts.probe = facts("1.1.0")
        setup.probe()
        assertEquals(Outcome.Waiting, setup.update(false))
        assertTrue(setup.cancelUpdate(previous) is Outcome.Failure)
        assertTrue(setup.update(true, offer = previous) is Outcome.Failure)
        assertTrue(setup.progress.value.canCancel)
        assertFalse("install" in scripts.calls)
        assertEquals(Outcome.Waiting, setup.update(true, offer = setup.ready()))
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
    }

    @Test
    fun aSecondWakeIsRefusedDuringSignIn() = loopback {
        liveWithServerWork()
        setup.update(false)
        val signingIn = CompletableDeferred<Unit>()
        val resume = CompletableDeferred<Unit>()
        login = {
            signingIn.complete(Unit)
            resume.await()
        }
        assertEquals(Outcome.Waiting, setup.update(true))
        signingIn.await()
        try {
            assertTrue(setup.update(true) is Outcome.Failure)
        } finally {
            resume.complete(Unit)
        }
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(1, scripts.calls.count { it == "install" })
    }

    @Test
    fun aQueuedAutomaticProbeKeepsTheSignInResult() = loopback {
        liveWithServerWork()
        setup.update(false)
        val probe = async(start = CoroutineStart.UNDISPATCHED) { setup.probe() }
        login = {
            login = {}
            it.password()
        }
        setup.update(true)
        assertTrue(probe.await() is Outcome.Checked)
        val progress = setup.progress.value
        assertEquals(Action.UPDATE, progress.action)
        assertEquals(NeedsPersonReason.SignInNeeded, progress.result!!.refusal().reason)
        assertEquals(
            "Workbench needs you to sign in to finish the update.",
            progress.result.refusal().message,
        )
        assertTrue(setup.probe() is Outcome.Checked)
        assertEquals(progress.result, setup.progress.value.result)
        assertTrue(setup.update(true) is Outcome.Installed)
        assertEquals(1, scripts.calls.count { it == "stage" })
    }

    @Test
    fun aFailedProbeAfterSignInWasNeededDiscardsTheStage() = loopback {
        liveWithServerWork()
        setup.update(false)
        login = { it.password() }
        setup.update(true)
        assertEquals(NeedsPersonReason.SignInNeeded, setup.finished(Action.UPDATE).refusal().reason)
        login = {}
        scripts.failure = "probe" to 4
        assertEquals(4, setup.probe().refusal().step?.exit)
        scripts.failure = null
        assertTrue(setup.probe() is Outcome.Checked)
        assertTrue(setup.update(true) is Outcome.Installed)
        assertEquals(2, scripts.calls.count { it == "stage" })
    }
}
