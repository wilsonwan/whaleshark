package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.VerifiedAttach
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

private val soon = 3.seconds
private val away = 10.seconds

/**
 * Where the update of the server of one computer stands, for the row and the pages that need it.
 */
sealed interface UpdateStage {
    /** The server is as new as this app, or not known to be older. */
    data object None : UpdateStage

    /** With [asks], nobody can tell whether something runs there, so the person has to say. */
    data class Older(val asks: Boolean) : UpdateStage

    /** Goes on when the work there is done. With [keepOpen], only while the app is open. */
    data class Waiting(
        val busy: Boolean,
        val keepOpen: Boolean,
        val automatic: Boolean = false,
        val updateId: String? = null,
        val problem: String? = null,
        val canRetry: Boolean = false,
    ) : UpdateStage

    enum class Phase {
        PREPARING,
        INSTALLING,
        RESTARTING,
    }

    data class Updating(val keepOpen: Boolean, val phase: Phase = Phase.INSTALLING) : UpdateStage

    data class Failed(val problem: String, val asks: Boolean) : UpdateStage
}

/** Updates the server of one computer with one press, or by itself when that computer allows it. */
class ServerUpdate(
    private val machine: MachineConnection,
    private val setup: MachineSetup,
    owner: CoroutineScope,
) {
    private val carried = setup.carriedVersion

    private data class Failure(val message: String, val updateId: String?, val canRetry: Boolean)

    private val failure = MutableStateFlow<Failure?>(null)
    private var checkedIdle = false
    private val pressed = MutableStateFlow(false)
    /** The attempts whose server was looked at, and on which an update was begun by itself. */
    private var looked: VerifiedAttach? = null
    private var begun: VerifiedAttach? = null

    private val quiet = MutableStateFlow<Pair<VerifiedAttach, String>?>(null)

    val stage =
        combine(
                machine.attaches,
                setup.setupState,
                setup.progress,
                machine.directory.activity,
                combine(failure, pressed, quiet, ::Triple),
            ) { attempt, state, progress, activity, (failure, pressed, quiet) ->
                val ready = state as? SetupState.Ready
                val update = ready?.facts?.update
                val busy =
                    activity.busy ||
                        (update?.byPerson == false &&
                            (!activity.current ||
                                quiet?.first !== attempt ||
                                quiet?.second != update.id))
                stage(attempt?.state, ready, progress, busy, failure, pressed)
            }
            .stateIn(owner, SharingStarted.Eagerly, UpdateStage.None)

    private val signals =
        combine(
            machine.attaches,
            machine.appVisibility,
            setup.setupState,
            machine.directory.snapshot,
        ) { _, _, _, _ ->
            signs()
        }

    private val following: Job = owner.launch { follow() }

    fun close() = following.cancel()

    private fun stage(
        state: MachineState?,
        ready: SetupState.Ready?,
        progress: Progress,
        busy: Boolean,
        failure: Failure?,
        pressed: Boolean,
    ): UpdateStage {
        val carried = carried ?: return UpdateStage.None
        val older = state.updatesTo(carried, ready?.facts)
        val update = ready?.facts?.update
        val result = ready?.facts?.result
        val asks = state.tooOld()
        val problem = failure?.takeIf { it.updateId == update?.id }?.message
        val failed =
            (progress.result as? Outcome.Failure)?.takeIf { progress.action == Action.UPDATE }
        return when {
            progress.action == Action.UPDATE && progress.result == null ->
                when {
                    progress.canCancel ->
                        UpdateStage.Waiting(
                            busy,
                            keepOpen = true,
                            problem = progress.waitingProblem ?: problem,
                        )
                    progress.restarting -> UpdateStage.Updating(true, UpdateStage.Phase.RESTARTING)
                    progress.step == Step.INSTALL || progress.step == Step.CLEANUP ->
                        UpdateStage.Updating(true)
                    else -> UpdateStage.Updating(true, UpdateStage.Phase.PREPARING)
                }
            state is MachineState.Connected &&
                !older &&
                update?.state != RunningUpdate.State.WAIT -> UpdateStage.None
            update != null ->
                when (update.state) {
                    RunningUpdate.State.DOWNLOAD ->
                        UpdateStage.Updating(false, UpdateStage.Phase.PREPARING)
                    RunningUpdate.State.WAIT ->
                        UpdateStage.Waiting(
                            busy,
                            false,
                            automatic = !update.byPerson,
                            updateId = update.id,
                            problem = problem,
                            canRetry = problem != null && failure.canRetry,
                        )
                    RunningUpdate.State.INSTALL -> UpdateStage.Updating(false)
                    RunningUpdate.State.CHECK,
                    RunningUpdate.State.UNDO ->
                        UpdateStage.Updating(false, UpdateStage.Phase.RESTARTING)
                }
            !older -> UpdateStage.None
            pressed -> UpdateStage.Updating(false, UpdateStage.Phase.PREPARING)
            problem != null -> UpdateStage.Failed(problem, asks)
            failed != null -> UpdateStage.Failed(failed.message, asks)
            result?.outcome == UpdateResult.Outcome.FAILED &&
                result.version.compareTo(carried) == 0 -> UpdateStage.Failed(result.problem, asks)
            else -> UpdateStage.Older(asks)
        }
    }

    /** The one press. [now] does not wait until nothing runs there. */
    suspend fun update(now: Boolean = false) {
        if (pressed.value) return
        val updateId = facts()?.update?.id
        pressed.value = true
        failure.value = null
        try {
            val result = setup.handOver(person = true, now = now)
            report(if (result == Outcome.NotTaken) stay(now) else result, updateId, canRetry = true)
        } finally {
            pressed.value = false
        }
    }

    /** Does the update from here, for a computer that cannot do it alone. */
    private suspend fun stay(now: Boolean): Outcome {
        val offer = setup.setupState.value as? SetupState.Ready ?: return Outcome.NotTaken
        if (offer.needsConfirmation)
            return if (now) setup.update(now = true, confirmedAnyway = true, offer = offer)
            else Outcome.Failure(checkNotNull(offer.confirmation))
        return setup.update(now = offer.idle == Idle.IDLE && machine.serverIdle(), offer = offer)
    }

    suspend fun updateNow(
        interrupt: Set<String> = emptySet(),
        updateId: String? = (stage.value as? UpdateStage.Waiting)?.updateId,
    ) {
        val stopOtherWork = !checkedIdle && interrupt.isEmpty()
        checkedIdle = false
        report(
            if (updateId == null && staying()) setup.hurryWaiting(interrupt, stopOtherWork)
            else setup.hurryHanded(interrupt, updateId, stopOtherWork),
            updateId,
        )
    }

    suspend fun cancel(updateId: String? = (stage.value as? UpdateStage.Waiting)?.updateId) {
        report(
            if (updateId == null && staying()) setup.cancelUpdate()
            else setup.cancelHanded(updateId),
            updateId,
        )
    }

    /** Whether something runs there that an update stops, or null when nobody can tell. */
    suspend fun busy(): Boolean? {
        val activity = machine.directory.activity.value
        val busy =
            when {
                !activity.current -> null
                activity.busy -> true
                else -> machine.serverBusy()
            }
        checkedIdle = busy == false
        return busy
    }

    private fun staying() =
        setup.progress.value.let { it.action == Action.UPDATE && it.result == null }

    private fun report(result: Outcome, updateId: String?, canRetry: Boolean = false) {
        failure.value =
            (result as? Outcome.Failure)?.let { Failure(it.message, updateId, canRetry) }
    }

    private data class Signs(
        val attempt: VerifiedAttach?,
        val visible: Boolean,
        val update: RunningUpdate?,
        val allowed: Boolean,
    )

    private fun signs() =
        Signs(
            machine.currentAttach,
            machine.appVisibility.value.visible,
            facts()?.update,
            machine.directory.snapshot.value.entities.values.any {
                (it.data as? EntityData.Settings)?.updateByItself == true
            },
        )

    private fun facts() = (setup.setupState.value as? SetupState.Ready)?.facts

    private suspend fun follow() {
        while (true) {
            val seen = signs()
            val pause = step(seen)
            if (pause == null) signals.first { it != seen }
            else if (withTimeoutOrNull(pause) { signals.first { it != seen } } == null) setup.look()
        }
    }

    /** Does what is due now, and returns when to look again when nothing changes before. */
    private suspend fun step(seen: Signs): Duration? {
        val carried = carried ?: return null
        if (!seen.visible) return null
        val attempt =
            seen.attempt ?: return null.also { if (seen.update != null) machine.expectStart() }
        val running = attempt.state.running()
        if (attempt.state !is MachineState.Connected || running == null) {
            if (seen.update == null) return null
            if (!attempt.state.tooOld()) machine.expectStart()
            return away
        }
        val waiting = seen.update
        if (waiting?.state == RunningUpdate.State.WAIT && !waiting.byPerson)
            quiet.value = if (machine.serverIdle()) attempt to waiting.id else null
        if (running >= carried) {
            failure.value = null
            return soon.takeIf { seen.update != null }
        }
        if (looked !== attempt) {
            for (again in 1..3) {
                if (setup.look() is Outcome.Checked) break
                delay(soon)
            }
            looked = attempt
        }
        val facts = facts()
        val update = facts?.update
        val mayBegin =
            seen.allowed &&
                begun !== attempt &&
                sameChannel(running, carried) &&
                facts?.mayUpdateByItself(carried) != false
        if (update != null && !mayBegin) return soon
        if (mayBegin) {
            begun = attempt
            report(setup.handOver(person = false, now = false), update?.id, canRetry = true)
        }
        return null
    }
}

private fun ServerVersion.nightly() = "-nightly." in text

internal fun sameChannel(one: ServerVersion, other: ServerVersion) =
    one.nightly() == other.nightly()

internal suspend fun MachineConnection.serverIdle() = updateBlocker(false) == null

internal suspend fun MachineConnection.updateBlocker(confirmingAgents: Boolean): String? =
    when (
        withTimeoutOrNull(10.seconds) {
            serverBusy(unsupported = false, confirmingAgents = confirmingAgents)
        }
    ) {
        false -> null
        true -> "Other work was running when you tried to update. Try again once it finishes."
        null -> "The app cannot tell whether $name is idle."
    }

private suspend fun MachineConnection.serverBusy(
    unsupported: Boolean? = null,
    confirmingAgents: Boolean = false,
): Boolean? =
    try {
        val activity = call("server.activity", JsonObject(emptyMap()))
        val busy = activity["busy"] as? JsonPrimitive
        if (!confirmingAgents && (activity["midStep"] as? JsonPrimitive)?.booleanOrNull == true)
            true
        else busy?.takeUnless { it.isString }?.booleanOrNull
    } catch (error: CallException) {
        if ((error.failure as? CallFailure.Server)?.error?.code == ErrorCodes.UNKNOWN_METHOD)
            unsupported
        else null
    } catch (_: NotConnectedException) {
        null
    } catch (_: ConnectionEndedException) {
        null
    }
