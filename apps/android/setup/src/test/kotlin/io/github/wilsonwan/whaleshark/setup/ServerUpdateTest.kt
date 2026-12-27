package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.SESSIONS_GO_ON
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

private const val OTHER = "abcdefabcdef"

class ServerUpdateTest : SetupFixture() {
    private val scripts = Scripts()
    @Volatile private var serverBusy = false
    @Volatile private var midStep = false
    private lateinit var connections: MachineConnections
    private lateinit var setup: MachineSetup
    private lateinit var update: ServerUpdate

    @Before
    fun prepare() {
        server.setup = scripts::respond
        connections = MachineConnections(phone.scope, phone.parts())
        val entry = phone.entry(server.address)
        connections.update(listOf(entry))
        machine = checkNotNull(connections.get(entry.id))
        setup = MachineSetup(machine, phone.scope, fixtureRelease)
        update = ServerUpdate(machine, setup, phone.scope)
    }

    @After fun end() = update.close()

    private fun computer(
        version: String = "1.0.0",
        state: String = "idle",
        allowed: Boolean? = null,
        major: Long = 1,
        features: List<String> = emptyList(),
        busy: Boolean = false,
    ): ScriptedServer {
        serverBusy = busy
        val setting = allowed?.let { ""","updateByItself":$it""" }.orEmpty()
        val entities =
            """{"epoch":"e","seq":1,"reset":true,"entities":[
            {"kind":"session","id":"s","seq":1,"data":{"project":"p","agent":"a",
            "title":"s","state":"$state","created":1,"lastActivity":1}},
            {"kind":"settings","id":"settings","seq":1,"data":{"defaultPermissionMode":"auto",
            "defaultProjectTrust":"trusted"$setting}}]}"""
        val peer = protocol(version, major, features)
        peer.answer = {
            Reply.Success(
                it.id,
                Json.parseToJsonElement(
                        if (it.method == "server.activity")
                            """{"busy":$serverBusy,"midStep":$midStep}"""
                        else entities
                    )
                    .jsonObject,
            )
        }
        scripts.probe = scripts.probe.replace(Regex("current=.*"), "current=$version")
        server.behaviour = peer.behind()
        return peer
    }

    private suspend fun open() {
        connections.appVisible()
        machine.state.first {
            it is MachineState.Connected || it is MachineState.Incompatible
        }
    }

    private suspend fun looked() {
        machine.directory.snapshot.first { it.cursor?.seq == 1L }
        setup.setupState.first { it is SetupState.Ready }
        update.stage.first { it != UpdateStage.None }
    }

    private suspend inline fun <reified T : UpdateStage> stage(
        crossinline fits: (T) -> Boolean = { true }
    ) = update.stage.first { it is T && fits(it) } as T

    private fun handed() = scripts.calls.filter { it.startsWith("handOver") }

    @Test
    fun aPressOnTheEarlierUpdateCannotChangeAReplacementAfterTheCheck() = loopback {
        computer(state = "working")
        open()
        looked()
        update.update()
        val shown = stage<UpdateStage.Waiting>()
        assertEquals(true, update.busy())
        scripts.told("$OTHER person wait 1.2.3")
        val check = setup.probe()
        assertTrue(check is Outcome.Checked)
        assertEquals(OTHER, (check as Outcome.Checked).facts.update?.id)
        stage<UpdateStage.Waiting> { it.updateId == OTHER }
        update.updateNow(setOf("s"), shown.updateId)
        update.cancel(shown.updateId)
        assertFalse("hurry" in scripts.calls || "cancel" in scripts.calls)
    }

    @Test
    fun finishRestartWhenOnlyTheInstalledServerIsCurrent() = loopback {
        computer()
        scripts.probe = facts(fixtureRelease.version)
        open()
        looked()
        update.update()
        assertEquals(listOf("stage", "install"), scripts.calls.filter { it != "probe" })
    }

    @Test
    fun aMissingStageIsDownloadedAgainBeforeInstalling() = loopback {
        computer(busy = true)
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        update.update()
        stage<UpdateStage.Waiting> { it.keepOpen }
        scripts.before = { command, _ ->
            if (command == "install")
                scripts.failure =
                    if (scripts.calls.count { it == "install" } <= 2) "install" to MISSING_STAGE
                    else null
        }
        serverBusy = false
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(
            listOf("stage", "install", "stage", "install", "stage", "install"),
            scripts.calls.filter { it in listOf("stage", "install") },
        )
    }

    @Test fun confirmingASessionExplainsWhyOtherWorkStillBlocksTheUpdate() = blockedUpdate(false)

    @Test fun anUpdateFromThePhoneAlsoExplainsWhyItStillWaits() = blockedUpdate(true)

    private fun blockedUpdate(keepOpen: Boolean) = loopback {
        computer(state = "working", busy = true)
        open()
        looked()
        if (keepOpen) scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        update.update()
        val waiting = stage<UpdateStage.Waiting> { it.busy && it.keepOpen == keepOpen }
        assertEquals(true, update.busy())
        update.updateNow(setOf("s"), waiting.updateId)
        stage<UpdateStage.Waiting> { it.problem != null }
        serverBusy = false
        assertEquals(true, update.busy())
        assertEquals(
            waiting.copy(
                problem =
                    "Other work was running when you tried to update. Try again once it finishes."
            ),
            update.stage.value,
        )
        assertFalse("hurry" in scripts.calls || "install" in scripts.calls)
        update.updateNow(setOf("s"), waiting.updateId)
        if (keepOpen) assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        else stage<UpdateStage.Updating>()
    }

    @Test
    fun aNewSessionOnRetryReplacesTheEarlierRefusal() = loopback {
        val peer = computer(state = "working", busy = true)
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        update.update()
        stage<UpdateStage.Waiting> { it.keepOpen }
        update.updateNow(setOf("s"))
        setup.progress.first { it.waiting && it.waitingProblem != null }
        stage<UpdateStage.Waiting> { it.problem != null }

        serverBusy = false
        assertEquals(true, update.busy())
        peer.links
            .receive()
            .send(Event("directory.changed", directory(2, "working", 1, id = "second")))
        machine.directory.snapshot.first { it.cursor?.seq == 2L }
        update.updateNow(setOf("s"))
        assertNull(setup.progress.value.waitingProblem)
        stage<UpdateStage.Waiting> {
            it.problem == "An agent is working on ${machine.name}. Update when it finishes."
        }
        assertFalse("install" in scripts.calls)
        update.cancel()
    }

    @Test
    fun aSecondConfirmationCannotHideTheCompletedCheck() = loopback {
        computer(state = "working", busy = true)
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        update.update()
        stage<UpdateStage.Waiting> { it.keepOpen }
        val pause = LaunchPause()
        scripts.before = { command, _ -> if (command == "probe") pause.pause() }
        update.updateNow(setOf("s"))
        pause.entered.await()
        update.updateNow(setOf("s"))
        stage<UpdateStage.Waiting> { it.problem == "Setup is already running on ${machine.name}." }
        pause.resume.complete(Unit)
        val refusal = setup.progress.first { it.waitingProblem != null }.waitingProblem
        stage<UpdateStage.Waiting> { it.problem == refusal }
        assertFalse("install" in scripts.calls)
        update.cancel()
    }

    @Test
    fun confirmingAnAgentDoesNotStopNewTerminalWork() = loopback {
        computer(state = "working")
        open()
        looked()
        update.update()
        stage<UpdateStage.Waiting>()
        assertEquals(true, update.busy())
        serverBusy = true
        update.updateNow(setOf("s"))
        assertFalse("hurry" in scripts.calls)
    }

    @Test
    fun terminalWorkAfterAnIdleCheckBlocksUpdateNow() = loopback {
        computer()
        open()
        looked()
        update.update()
        stage<UpdateStage.Waiting>()
        assertEquals(false, update.busy())
        serverBusy = true
        update.updateNow()
        assertFalse("hurry" in scripts.calls)
    }

    @Test fun updateNowCannotHurryAReplacement() = replacement(true)

    @Test fun cancelCannotStopAReplacement() = replacement(false)

    private fun replacement(hurry: Boolean) = loopback {
        computer(state = "working")
        open()
        looked()
        update.update()
        stage<UpdateStage.Waiting>()
        val pause = LaunchPause()
        scripts.before = { command, _ -> if (command == "probe") pause.pause() }
        val check = async { setup.look() }
        pause.entered.await()
        val press =
            async(start = CoroutineStart.UNDISPATCHED) {
                if (hurry) update.updateNow(setOf("s")) else update.cancel()
            }
        scripts.told("$OTHER person wait 1.2.3")
        pause.resume.complete(Unit)
        check.await()
        press.await()
        assertFalse("hurry" in scripts.calls || "cancel" in scripts.calls)
    }

    @Test
    fun onePressIsEnoughAndTheNewServerEndsIt() = loopback {
        computer()
        open()
        looked()
        assertEquals(UpdateStage.Older(asks = false), update.stage.value)
        scripts.taken = "install"
        update.update()
        assertEquals(listOf("handOver person no none"), handed())
        assertEquals(
            UpdateStage.Updating(keepOpen = false),
            stage<UpdateStage.Updating> { it.phase == UpdateStage.Phase.INSTALLING },
        )
        computer("1.2.3")
        scripts.told(result = "done 1.2.3 ")
        machine.retryAfterChange(machine.currentAttach)
        update.stage.first { it == UpdateStage.None }
        assertFalse("stage" in scripts.calls)
    }

    @Test
    fun downloadWaitInstallAndRestartHaveDistinctStages() = loopback {
        computer(state = "working")
        scripts.told(update = "$OTHER person download 1.2.3")
        open()
        stage<UpdateStage.Updating> { it.phase == UpdateStage.Phase.PREPARING }
        scripts.state("wait")
        setup.look()
        stage<UpdateStage.Waiting>()
        scripts.state("install")
        setup.look()
        stage<UpdateStage.Updating> { it.phase == UpdateStage.Phase.INSTALLING }
        scripts.state("check")
        setup.look()
        stage<UpdateStage.Updating> { it.phase == UpdateStage.Phase.RESTARTING }
    }

    @Test
    fun aBusyComputerWaitsUntilUpdateNow() = loopback {
        computer(state = "working")
        open()
        looked()
        update.update()
        val waiting = stage<UpdateStage.Waiting>()
        assertEquals(
            UpdateStage.Waiting(true, false, updateId = checkNotNull(waiting.updateId)),
            waiting,
        )
        update.updateNow(interrupt = setOf("s"))
        assertEquals("hurry", scripts.calls.last { it != "probe" })
        stage<UpdateStage.Updating>()
    }

    @Test
    fun aResumableTurnStillHoldsTheUpdate() = loopback {
        computer(state = "working", features = listOf(SESSIONS_GO_ON))
        open()
        looked()
        update.update()
        val waiting = stage<UpdateStage.Waiting>()
        assertEquals(
            UpdateStage.Waiting(true, false, updateId = checkNotNull(waiting.updateId)),
            waiting,
        )
        assertEquals(true, update.busy())
    }

    @Test
    fun aCommandInATerminalStillCountsWhereSessionsGoOn() = loopback {
        computer(state = "working", features = listOf(SESSIONS_GO_ON), busy = true)
        open()
        looked()
        assertEquals(true, update.busy())
    }

    @Test
    fun cancelLeavesTheServerAsItWas() = loopback {
        computer(state = "working")
        open()
        looked()
        update.update()
        stage<UpdateStage.Waiting>()
        update.cancel()
        assertEquals("cancel", scripts.calls.last { it != "probe" })
        assertEquals(UpdateStage.Older(asks = false), stage<UpdateStage.Older>())
    }

    @Test
    fun aCancelThatComesTooLateShowsTheUpdateThatGoesOn() = loopback {
        computer(state = "working")
        open()
        looked()
        update.update()
        stage<UpdateStage.Waiting>()
        scripts.failure = "cancel" to UPDATE_TOO_LATE
        scripts.before = { command, _ -> if (command == "cancel") scripts.state("install") }
        update.cancel()
        stage<UpdateStage.Updating>()
    }

    @Test
    fun anUpdateThatAnotherAppBeganCanBeCancelledHere() = loopback {
        computer(state = "working")
        scripts.told(update = "$OTHER person wait 1.2.3")
        open()
        stage<UpdateStage.Waiting>()
        update.cancel()
        assertEquals("cancel", scripts.calls.last { it != "probe" })
        assertTrue(handed().isEmpty())
    }

    @Test
    fun automaticUpdateWaitsForTheTerminalBeforeCountingQuietTime() = loopback {
        computer(allowed = true, busy = true)
        open()
        stage<UpdateStage.Waiting> { it.automatic && it.busy }
        serverBusy = false
        stage<UpdateStage.Waiting> { it.automatic && !it.busy }
        serverBusy = true
        stage<UpdateStage.Waiting> { it.automatic && it.busy }
    }

    @Test
    fun updatesByItselfWhereTheServerSaysSo() = loopback {
        computer(allowed = true)
        open()
        assertTrue(stage<UpdateStage.Waiting>().automatic)
        assertEquals(listOf("handOver itself no none"), handed())
        assertNull(setup.progress.value.result as? Outcome.Failure)
    }

    private fun neverByItself(
        version: String = "1.0.0",
        allowed: Boolean? = true,
        result: String? = null,
    ) = loopback {
        computer(version, allowed = allowed)
        scripts.told(result = result ?: "none")
        open()
        looked()
        while ("probe" !in scripts.calls) delay(10)
        setup.setupState.first { it is SetupState.Ready }
        delay(300)
        assertTrue(handed().isEmpty())
        if (result != null) assertEquals(1, scripts.calls.count { it == "probe" })
        update.update()
        assertEquals(listOf("handOver person no none"), handed())
    }

    @Test fun aServerThatDoesNotTellTheSettingWaitsForAPress() = neverByItself(allowed = null)

    @Test fun aServerWithTheSettingOffWaitsForAPress() = neverByItself(allowed = false)

    @Test fun anotherChannelWaitsForAPress() = neverByItself(version = "1.0.0-nightly.20260101.1")

    @Test fun aVersionThatFailedWaitsForAPress() = neverByItself(result = "failed 1.2.3 It broke.")

    @Test fun aVersionAPersonLeftWaitsForAPress() = neverByItself(result = "undone 1.2.3 ")

    @Test fun anOlderAppRespectsANewerCancellation() = neverByItself(result = "cancelled 2.0.0 ")

    @Test fun aCancelledVersionWaitsForAPress() = neverByItself(result = "cancelled 1.2.3 ")

    @Test
    fun anOlderFailureDoesNotHoldBackALaterVersion() = loopback {
        computer(allowed = true)
        scripts.told(result = "failed 1.1.0 It broke.")
        open()
        assertTrue(stage<UpdateStage.Waiting>().automatic)
        assertEquals(listOf("handOver itself no none"), handed())
    }

    @Test
    fun aCurrentAppCanCancelANewerWaitingUpdate() = loopback {
        computer("1.2.3", allowed = true)
        scripts.told("$OTHER itself wait 2.0.0")
        open()
        assertTrue(setup.probe() is Outcome.Checked)
        val waiting = stage<UpdateStage.Waiting> { it.automatic && !it.busy }
        assertEquals(OTHER, waiting.updateId)
        update.cancel(waiting.updateId)
        assertTrue("cancel" in scripts.calls)
        stage<UpdateStage.None>()
        assertTrue(handed().isEmpty())
    }

    @Test
    fun anOlderAppLeavesANewerServerAlone() = loopback {
        computer("1.3.0", allowed = true)
        open()
        machine.directory.snapshot.first { it.cursor?.seq == 1L }
        update.update()
        assertTrue(handed().isEmpty())
        assertEquals(UpdateStage.None, update.stage.value)
    }

    @Test
    fun aNewerServerThatWaitsForARestartIsNotCalledOlder() = loopback {
        computer("1.0.0")
        scripts.probe = scripts.probe.replace(Regex("current=.*"), "current=1.3.0")
        open()
        val ready = setup.setupState.first { it is SetupState.Ready } as SetupState.Ready
        assertEquals(Status.NEWER, ready.status)
        assertNull(ready.message)
        assertEquals(UpdateStage.None, update.stage.first { it == UpdateStage.None })
    }

    @Test
    fun aServerTooOldForTheAppIsNeverCalledNewer() = loopback {
        computer("1.3.0", major = 0)
        open()
        val ready = setup.setupState.first { it is SetupState.Ready } as SetupState.Ready
        assertEquals(
            "This app has no newer server for ${machine.name}. Update this app.",
            ready.message,
        )
        assertEquals(UpdateStage.None, update.stage.first { it == UpdateStage.None })
    }

    @Test
    fun twoAppsShareOneUpdateAndTheNewerVersionWins() = loopback {
        computer()
        scripts.told(update = "$OTHER person wait 1.2.3")
        open()
        stage<UpdateStage.Waiting>()
        update.update()
        assertTrue(handed().isEmpty())
        scripts.told(update = "$OTHER itself wait 1.1.0")
        update.update()
        assertEquals(listOf("handOver person no $OTHER"), handed())
    }

    @Test
    fun aNewerAppTakesTheNextStepAtOnceWhereNobodyPressed() = loopback {
        computer(allowed = true)
        scripts.told(update = "$OTHER itself wait 1.1.0")
        open()
        while (handed().isEmpty()) delay(10)
        assertEquals(listOf("handOver itself no $OTHER"), handed())
    }

    @Test
    fun anAutomaticHandoverLeavesAManualUpdateStartedAfterTheFirstLook() = loopback {
        computer(allowed = true)
        scripts.before = { command, _ ->
            if (command == "probe" && scripts.calls.count { it == "probe" } == 2)
                scripts.told("$OTHER person wait 1.1.0")
        }
        open()
        stage<UpdateStage.Waiting>()
        assertTrue(setup.probe() is Outcome.Checked)
        val waiting = checkNotNull(setup.ready().facts.update)
        assertEquals(OTHER, waiting.id)
        assertEquals("1.1.0", waiting.version.text)
        assertTrue(waiting.byPerson)
        assertTrue(handed().isEmpty())
    }

    @Test
    fun anUpdateThatAPersonPressedIsNotReplacedByItself() = loopback {
        computer(allowed = true)
        scripts.told(update = "$OTHER person wait 1.1.0")
        open()
        stage<UpdateStage.Waiting>()
        delay(300)
        assertTrue(handed().isEmpty())
    }

    @Test
    fun aFailureWhileTheAppWasClosedIsShownWithItsReason() = loopback {
        computer(allowed = true)
        scripts.told(result = "failed 1.2.3 The new server did not start.")
        open()
        assertEquals(
            UpdateStage.Failed("The new server did not start.", asks = false),
            stage<UpdateStage.Failed>(),
        )
        assertTrue(handed().isEmpty())
        update.update()
        stage<UpdateStage.Waiting>()
    }

    @Test
    fun aComputerThatCannotDoItAloneIsUpdatedFromHere() = loopback {
        computer()
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        val during = async {
            stage<UpdateStage.Updating> { it.keepOpen && it.phase == UpdateStage.Phase.PREPARING }
            stage<UpdateStage.Updating> { it.keepOpen && it.phase == UpdateStage.Phase.INSTALLING }
            stage<UpdateStage.Updating> { it.keepOpen && it.phase == UpdateStage.Phase.RESTARTING }
        }
        update.update()
        during.await()
        assertEquals(
            listOf("stage", "install"),
            scripts.calls.filter { it in listOf("stage", "install") },
        )
    }

    @Test
    fun aStepInProgressHoldsTheInstallUntilTheNextIdleReply() = loopback {
        computer()
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        midStep = true
        update.update()
        stage<UpdateStage.Waiting> { it.keepOpen }
        assertEquals(true, update.busy())
        assertFalse("install" in scripts.calls)
        midStep = false
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
    }

    @Test
    fun aServerInstallHoldsTheStagedUpdate() = loopback {
        computer(busy = true)
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        update.update()
        assertTrue("stage" in scripts.calls)
        assertFalse("install" in scripts.calls)
        stage<UpdateStage.Waiting> { it.keepOpen }
        update.cancel()
    }

    @Test
    fun workStartingDuringStagingAlsoHoldsTheInstallUntilUpdateNow() = loopback {
        computer()
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        scripts.before = { command, _ -> if (command == "stage") serverBusy = true }
        update.update()
        assertFalse("install" in scripts.calls)
        stage<UpdateStage.Waiting> { it.keepOpen }
        update.updateNow()
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(1, scripts.calls.count { it == "stage" })
    }

    @Test
    fun aComputerThatCannotDoItAloneWaitsWithTheAppOpen() = loopback {
        computer(state = "working")
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        update.update()
        assertEquals(UpdateStage.Waiting(true, keepOpen = true), stage<UpdateStage.Waiting>())
        update.cancel()
        stage<UpdateStage.Older>()
        assertFalse("cancel" in scripts.calls)
    }

    @Test
    fun updateNowInstallsWhileTheSessionStillWorksWithTheAppOpen() = loopback {
        computer(state = "working")
        open()
        looked()
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        update.update()
        assertEquals(UpdateStage.Waiting(true, keepOpen = true), stage<UpdateStage.Waiting>())
        assertEquals(true, update.busy())
        update.updateNow(interrupt = setOf("s"))
        assertTrue(setup.finished(Action.UPDATE) is Outcome.Installed)
        assertEquals(
            listOf("stage", "install"),
            scripts.calls.filter { it in listOf("stage", "install") },
        )
    }

    private fun refuseHandOver(): String {
        val reason = "The program folder cannot be used."
        scripts.failure = "handOver" to UPDATE_NOT_TAKEN
        scripts.before = { command, remote ->
            if (command.startsWith("handOver") && scripts.failure != null) {
                remote.stderr.write((MARKER + reason + "\n").encodeToByteArray())
                remote.stderr.flush()
            }
        }
        return reason
    }

    @Test
    fun aRefusedReplacementKeepsTheWaitingUpdateAndCanBeRetried() = loopback {
        computer(allowed = true)
        scripts.told(update = "$OTHER itself wait 1.1.0")
        val reason = refuseHandOver()
        open()
        val waiting = stage<UpdateStage.Waiting> { it.problem != null }
        assertEquals(OTHER, waiting.updateId)
        assertTrue(waiting.canRetry)
        assertTrue(waiting.problem.orEmpty().contains(reason))
        scripts.failure = null
        update.update()
        val next = stage<UpdateStage.Waiting> { it.updateId != OTHER }
        assertNull(next.problem)
        assertFalse(next.canRetry)
        assertEquals(listOf("handOver itself no $OTHER", "handOver person no $OTHER"), handed())
    }

    @Test
    fun aRefusedAutomaticUpdateExplainsWhyAndCanBeRetried() = loopback {
        computer(allowed = true)
        val reason = refuseHandOver()
        open()
        assertTrue(stage<UpdateStage.Failed>().problem.contains(reason))
        scripts.failure = null
        update.update()
        assertFalse(stage<UpdateStage.Waiting>().automatic)
        assertEquals(listOf("handOver itself no none", "handOver person no none"), handed())
    }

    @Test
    fun aRefusedHandOverSaysWhy() = loopback {
        computer()
        open()
        looked()
        scripts.failure = "handOver" to 1
        update.update()
        assertTrue(stage<UpdateStage.Failed>().problem.isNotEmpty())
    }

    @Test
    fun reconnectsAfterAnotherDeviceUpdatesAnIncompatibleServer() = loopback {
        computer(major = 0)
        scripts.told("$OTHER person install 1.2.3")
        open()
        stage<UpdateStage.Updating>()
        computer("1.2.3")
        scripts.told(result = "done 1.2.3 ")
        setup.setupState.first { it is SetupState.Ready && it.facts.update == null }
        machine.state.first { it is MachineState.Connected }
        stage<UpdateStage.None>()
        assertTrue(handed().isEmpty())
    }

    @Test
    fun returningAfterAnIncompatibleServerUpdatesReconnects() = loopback {
        computer(major = 0)
        open()
        setup.finished(Action.PROBE)
        scripts.taken = "install"
        update.update(now = true)
        assertEquals(listOf("handOver person yes none"), handed())
        connections.appHidden()
        computer("1.2.3")
        scripts.told(result = "done 1.2.3 ")
        connections.appVisible()
        machine.state.first { it is MachineState.Connected }
        stage<UpdateStage.None>()
    }

    @Test
    fun returningAfterAPausedIncompatibleServerFailedToProbeChecksAgain() = loopback {
        computer(major = 0)
        scripts.failure = "probe" to 1
        open()
        assertTrue(setup.finished(Action.PROBE) is Outcome.Failure)
        val attempt = checkNotNull(machine.currentAttach)
        connections.appHidden()
        machine.close()
        scripts.failure = null
        connections.appVisible()
        setup.setupState.first { it is SetupState.Ready }
        assertSame(attempt, machine.currentAttach)
    }

    @Test
    fun aServerThatCannotTellWhetherItWorksAsks() = loopback {
        computer(major = 0)
        open()
        assertEquals(UpdateStage.Older(asks = true), stage<UpdateStage.Older>())
        update.update(now = true)
        assertEquals(listOf("handOver person yes none"), handed())
    }
}
