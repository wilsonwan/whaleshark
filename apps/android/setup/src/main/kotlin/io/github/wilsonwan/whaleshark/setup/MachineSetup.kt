package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.AttachResult
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.SetupResult
import io.github.wilsonwan.whaleshark.connection.VerifiedAttach
import io.github.wilsonwan.whaleshark.connection.VerifiedTarget
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private const val CHANGED = "The installed server changed. Check again."
private const val LOST = "The computer changed. Check again."
private const val REVIEW = "Check the rollback plan again."

private val handedActions = setOf(Action.HAND_OVER, Action.CANCEL_HANDED, Action.HURRY_HANDED)

private fun Outcome.Failure?.refusedSignIn() =
    when (this?.reason) {
        NeedsPersonReason.SignInNeeded,
        NeedsPersonReason.AuthRejected,
        NeedsPersonReason.KeyNotKnown,
        NeedsPersonReason.KeyUnreadable -> true
        else -> false
    }

private class Stop(val failure: Outcome.Failure, val restart: Boolean = false) : Exception()

private fun refuse(message: String): Nothing = throw Stop(Outcome.Failure(message))

internal class Reading(val target: VerifiedTarget, val facts: Probe)

internal class Plan(val attempt: VerifiedAttach, val preview: Preview)

internal class WaitId

private class Wait(val stage: Stage) {
    val id = WaitId()
    val wake = MutableStateFlow<IdleReading?>(null)
}

class MachineSetup
internal constructor(
    private val machine: MachineConnection,
    owner: CoroutineScope,
    private val release: ServerRelease?,
    private val gone: suspend (url: String) -> Boolean = { false },
    private val permitted: (VerifiedTarget) -> Boolean = { true },
) {
    /**
     * [gone] says whether the server archive at a URL is no longer published, after a download of
     * it failed.
     */
    constructor(
        machine: MachineConnection,
        owner: CoroutineScope,
        gone: suspend (url: String) -> Boolean = { false },
        permitted: (VerifiedTarget) -> Boolean = { true },
    ) : this(machine, owner, CarriedServerRelease.release, gone, permitted)

    private val scope =
        CoroutineScope(owner.coroutineContext + SupervisorJob(owner.coroutineContext[Job]))
    private val name
        get() = machine.name

    private val carried = release?.let { ServerVersion.parse(it.version) }
    private val idle = IdleChecks(machine)
    private val lock = Any()
    private var reading: Reading? = null
    private var updateAttempt: VerifiedAttach? = null
    private var plan: Plan? = null
    private var reusable: Stage? = null
    private var active: Run? = null
    private var pending: CompletableDeferred<Outcome>? = null
    private val state = MutableStateFlow<SetupState>(SetupState.Unknown)
    private val running = MutableStateFlow(Progress())
    val setupState = state.asStateFlow()
    val progress = running.asStateFlow()

    init {
        scope.launch {
            machine.attaches.collect { attempt ->
                synchronized(lock) {
                    publish()
                    if (attempt?.state is MachineState.Connected) forgetRefusedSignIn()
                    if (
                        attempt != null &&
                            attempt === machine.currentAttach &&
                            (attempt.state is MachineState.NotInstalled ||
                                attempt.state is MachineState.Incompatible ||
                                attempt.state.failedStart() && active == null ||
                                attempt.state is MachineState.Connected &&
                                    reading?.facts?.let { it.current == null } == true)
                    )
                        requestProbe()
                }
            }
        }
        scope.launch {
            machine.appVisibility.collect { visibility ->
                synchronized(lock) {
                    if (
                        visibility.visible &&
                            machine.currentAttach?.state is MachineState.Incompatible &&
                            state.value == SetupState.Unknown &&
                            running.value.result is Outcome.Failure
                    )
                        requestProbe()
                }
            }
        }
        scope.launch { machine.directory.activity.collect { synchronized(lock) { publish() } } }
    }

    /** A sign-in worked since, so one that failed before says nothing any more. */
    private fun forgetRefusedSignIn() {
        if (active != null) return
        running.update { last ->
            when {
                last.action in setOf(Action.PROBE, Action.INSTALL) &&
                    (last.result as? Outcome.Failure).refusedSignIn() ->
                    Progress(changedHostKeys = last.changedHostKeys)
                last.refreshFailure.refusedSignIn() -> last.copy(refreshFailure = null)
                else -> last
            }
        }
    }

    fun cancel() =
        synchronized(lock) {
            scope.cancel()
            reading = null
            plan = null
            reusable = null
            pending?.complete(Outcome.Cancelled)
            pending = null
            active = null
            state.value = SetupState.Unknown
            running.value = Progress()
        }

    private fun publish() {
        val attempt = machine.currentAttach
        if (plan?.attempt !== attempt) plan = null
        val observed = reading ?: return
        if (attempt != null && !observed.target.sameTarget(attempt.target)) {
            reading = null
            reusable = null
            plan = null
            state.value = SetupState.Unknown
            return
        }
        val facts = observed.facts
        val status = facts.status(attempt?.state, carried)
        val activity = idle.status(observed.target)
        val exception = carried != null && status == Status.OLDER && attempt?.state.tooOld()
        state.value =
            SetupState.Ready(
                reading = observed,
                attempt = attempt,
                reviewed = plan,
                waitingUpdate = active?.wait?.id,
                carried = release?.version,
                status = status,
                message = facts.message(status, name, attempt?.state, carried),
                idle = activity,
                idleToRollBack = activity,
                confirmation = if (exception) confirmation(name) else null,
            )
    }

    private fun busy() = Outcome.Failure("Setup is already running on $name.")

    private fun requestProbe(): CompletableDeferred<Outcome> {
        if (active == null) return start(Action.PROBE, false, refreshing = reusable != null)
        return pending ?: CompletableDeferred<Outcome>().also { pending = it }
    }

    suspend fun probe(person: Boolean = false): Outcome = submit(Action.PROBE, person)

    suspend fun install(offer: SetupState.Ready? = null): Outcome =
        submit(Action.INSTALL, shown = offer)

    /** Pass the displayed [offer] when confirming an update that bypasses the idle check. */
    suspend fun update(
        now: Boolean,
        confirmedAnyway: Boolean = false,
        offer: SetupState.Ready? = null,
    ): Outcome = submit(Action.UPDATE, now = now, confirmed = confirmedAnyway, shown = offer)

    internal fun hurryWaiting(interrupt: Set<String>, stopOtherWork: Boolean = false): Outcome =
        synchronized(lock) {
            val wait = active?.wait ?: return Outcome.Failure("There is no waiting update.")
            wake(wait, interrupt, stopOtherWork)
        }

    private fun wake(wait: Wait, interrupt: Set<String>, stopOtherWork: Boolean): Outcome {
        if (!running.value.waiting || wait.wake.value != null) return busy()
        running.update { it.copy(waitingProblem = null) }
        wait.wake.value =
            idle
                .read(wait.stage.target, waiting = true, interrupt = interrupt)
                ?.copy(stopOtherWork = stopOtherWork) ?: return idleFailure(wait.stage.target)
        return Outcome.Waiting
    }

    suspend fun cancelUpdate(offer: SetupState.Ready? = null): Outcome {
        val job =
            synchronized(lock) {
                val run = active
                if (run?.wait == null) return Outcome.Failure("There is no waiting update.")
                if (offer != null && offer.waitingUpdate !== run.wait?.id)
                    return Outcome.Failure(CHANGED)
                run.wait = null
                run.job.cancel()
                run.job
            }
        job.join()
        return Outcome.Cancelled
    }

    /** Stops an install that has not changed the computer yet, and leaves a later one alone. */
    suspend fun cancelInstall(): Outcome {
        val job =
            synchronized(lock) {
                val run = active
                if (run?.action != Action.INSTALL || !running.value.canCancel)
                    return Outcome.Failure("There is no install to cancel.")
                run.job.cancel()
                run.job
            }
        job.join()
        return Outcome.Cancelled
    }

    suspend fun rollbackPreview(): Outcome = submit(Action.PREVIEW)

    /** Pass the exact [offer] whose plan the person reviewed. */
    suspend fun rollback(offer: SetupState.Ready? = null): Outcome =
        submit(Action.ROLLBACK, shown = offer)

    suspend fun enableLinger(): Outcome = submit(Action.LINGER)

    /**
     * Leaves the update to the computer, or joins the one that is there. With [now] it does not
     * wait until nothing runs. One that no [person] asked for prompts for nothing, reports nothing,
     * and ends as [Outcome.Cancelled] where an update must not begin by itself.
     */
    internal suspend fun handOver(person: Boolean, now: Boolean): Outcome =
        submit(Action.HAND_OVER, now = now, quiet = !person)

    internal suspend fun cancelHanded(id: String?): Outcome =
        submit(Action.CANCEL_HANDED, updateId = id)

    internal suspend fun hurryHanded(
        interrupt: Set<String>,
        id: String?,
        stopOtherWork: Boolean,
    ): Outcome =
        submit(Action.HURRY_HANDED, now = stopOtherWork, interrupt = interrupt, updateId = id)

    internal suspend fun look(): Outcome = submit(Action.LOOK, quiet = true)

    internal val carriedVersion
        get() = carried

    private suspend fun submit(
        action: Action,
        person: Boolean = true,
        now: Boolean = true,
        confirmed: Boolean = false,
        shown: SetupState.Ready? = null,
        quiet: Boolean = false,
        interrupt: Set<String> = emptySet(),
        updateId: String? = null,
    ): Outcome {
        if ((action == Action.HURRY_HANDED || action == Action.CANCEL_HANDED) && updateId == null)
            return Outcome.Failure(CHANGED)
        while (!quiet) {
            val before =
                synchronized(lock) {
                    active?.takeIf {
                        it.quiet || action in handedActions && it.action == Action.PROBE
                    }
                } ?: break
            before.job.join()
        }
        val result =
            synchronized(lock) {
                if (!scope.isActive) return Outcome.Cancelled
                if (updateId != null && updateId != reading?.facts?.update?.id)
                    return Outcome.Failure(CHANGED)
                if (!person) return@synchronized requestProbe()
                val wait = active?.wait
                if (shown != null && shown.waitingUpdate !== wait?.id)
                    return Outcome.Failure(CHANGED)
                if (action == Action.UPDATE && now && !confirmed && wait != null)
                    return wake(wait, interrupt = emptySet(), stopOtherWork = true)
                if (active != null) return busy()
                publish()
                val offer = state.value as? SetupState.Ready
                if (action == Action.ROLLBACK && (plan == null || shown?.reviewed !== plan))
                    return Outcome.Failure(REVIEW)
                if (shown?.status == Status.REPAIR && shown.attempt !== offer?.attempt)
                    return Outcome.Failure(CHANGED)
                if (shown != null && shown.reading !== offer?.reading)
                    return Outcome.Failure(CHANGED)
                if (
                    confirmed &&
                        (!now ||
                            offer?.needsConfirmation != true ||
                            shown == null ||
                            shown.attempt !== offer.attempt)
                )
                    return Outcome.Failure(CHANGED)
                start(action, !quiet, now, confirmed, offer, quiet = quiet, interrupt = interrupt)
            }
        return result.await()
    }

    private fun start(
        action: Action,
        person: Boolean,
        now: Boolean = true,
        confirmed: Boolean = false,
        offer: SetupState.Ready? = null,
        answer: CompletableDeferred<Outcome> = CompletableDeferred(),
        refreshing: Boolean = false,
        quiet: Boolean = false,
        interrupt: Set<String> = emptySet(),
    ): CompletableDeferred<Outcome> {
        val run = Run(action, person, now, confirmed, offer, refreshing || quiet, quiet, interrupt)
        active = run
        if (confirmed) reading = reading?.let { Reading(it.target, it.facts) }
        if (action != Action.PROBE && action != Action.LINGER && !quiet) {
            plan = null
            publish()
        }
        if (!refreshing && !quiet)
            running.value = Progress(action, canCancel = action == Action.INSTALL)
        run.job =
            scope.launch(start = CoroutineStart.LAZY) {
                var result: Outcome = Outcome.Cancelled
                try {
                    result = run.execute(answer)
                } catch (stop: Stop) {
                    result = stop.failure
                } finally {
                    synchronized(lock) {
                        run.finish(if (run.job.isActive) result else Outcome.Cancelled, answer)
                    }
                }
            }
        run.job.invokeOnCompletion { answer.complete(Outcome.Cancelled) }
        run.job.start()
        return answer
    }

    private fun idleFailure(target: VerifiedTarget) =
        Outcome.Failure(
            if (idle.status(target) == Idle.BUSY)
                "An agent is working on $name. Update when it finishes."
            else "The app cannot tell whether $name is idle."
        )

    private inner class Run(
        val action: Action,
        val person: Boolean,
        val now: Boolean,
        val confirmed: Boolean,
        val offer: SetupState.Ready?,
        val refreshing: Boolean,
        /** True when nothing of it is shown but what it finds. */
        val quiet: Boolean,
        private val interrupt: Set<String>,
    ) {
        lateinit var job: Job
        var wait: Wait? = null
        private var launched: VerifiedAttach? = null
        private var changed = false
        private var rejection: Stop? = null

        private fun launch(attempt: VerifiedAttach?) {
            launched = attempt
            changed = true
            if (attempt != null && attempt.state !is MachineState.NotInstalled)
                machine.expectStart()
        }

        private fun guard(check: () -> Unit): () -> Unit = {
            try {
                check()
            } catch (stop: Stop) {
                rejection = stop
                throw stop
            }
        }

        fun finish(result: Outcome, answer: CompletableDeferred<Outcome>) {
            if (active !== this) return
            active = null
            if (!scope.isActive) {
                pending?.complete(Outcome.Cancelled)
                pending = null
                answer.complete(Outcome.Cancelled)
                return
            }
            if (state.value == SetupState.Probing) {
                state.value = SetupState.Unknown
                plan = null
            }
            if (result is Outcome.Failure) {
                if (result.reason != NeedsPersonReason.SignInNeeded) reusable = null
                if (
                    result.reason is NeedsPersonReason.HostKeyChanged ||
                        result.reason is NeedsPersonReason.HostKeyUnknown ||
                        result.step?.targetLost == true
                ) {
                    reading = null
                    plan = null
                    state.value = SetupState.Unknown
                }
            }
            publish()
            if (!quiet)
                running.update {
                    if (refreshing) it.copy(refreshFailure = result as? Outcome.Failure)
                    else it.copy(waiting = false, canCancel = false, result = result)
                }
            pending?.let {
                pending = null
                start(
                    Action.PROBE,
                    false,
                    answer = it,
                    refreshing = refreshing || action != Action.PROBE,
                )
            }
            answer.complete(result)
        }

        private fun checkTarget(target: VerifiedTarget) {
            if (!job.isActive || !permitted(target)) refuse(LOST)
            val attempt = machine.currentAttach
            if (attempt != null && !target.sameTarget(attempt.target)) refuse(LOST)
            if (attempt == null && machine.isUnverified) refuse(LOST)
            if (offer?.status == Status.REPAIR && machine.state.value is MachineState.NeedsPerson)
                refuse(LOST)
        }

        private suspend fun <T> open(
            ask: Boolean,
            required: VerifiedTarget?,
            block: suspend SetupRunner.() -> T,
        ): T {
            val result =
                machine.withSetup(ask, required) { connection ->
                    running.update { progress ->
                        progress.copy(
                            changedHostKeys =
                                (progress.changedHostKeys + connection.changedHostKeys).distinct()
                        )
                    }
                    SetupRunner(connection, name, release, gone) { step ->
                            if (job.isActive && !refreshing) running.update { it.copy(step = step) }
                        }
                        .block()
                }
            when (result) {
                is SetupResult.Completed -> return result.value
                is SetupResult.TargetLost ->
                    throw Stop(Outcome.Failure(LOST, reason = result.reason))
                SetupResult.Busy -> throw Stop(busy())
                is SetupResult.Failed -> {
                    val failure = result.failure
                    val reason = (failure as? AttachResult.NeedsPerson)?.reason
                    val message =
                        result.unreachableMessage
                            ?: (failure as? AttachResult.Failed)?.message
                            ?: if (reason == NeedsPersonReason.SignInNeeded)
                                "$name asks you to sign in again."
                            else "Could not sign in to $name."
                    throw Stop(Outcome.Failure(message, reason = reason))
                }
            }
        }

        private fun <T> RunResult<T>.value(): T =
            when (this) {
                is RunResult.Success -> value
                is RunResult.Failure -> throw Stop(Outcome.Failure(message, this))
                is RunResult.Refused -> throw (rejection ?: Stop(Outcome.Failure(CHANGED)))
            }

        private suspend fun SetupRunner.inspect(check: () -> Unit = {}): Probe {
            val facts =
                probe(
                        guard {
                            checkTarget(target)
                            check()
                        }
                    )
                    .value()
            synchronized(lock) {
                checkTarget(target)
                if (reading?.facts?.current?.text != facts.current?.text) plan = null
                if (reusable?.let { it.cpu != facts.cpu || !target.sameTarget(it.target) } == true)
                    reusable = null
                val attempt = updateAttempt
                if (facts.update != null) {
                    updateAttempt = machine.currentAttach?.takeIf { it.state.tooOld() }
                } else if (attempt != null) {
                    updateAttempt = null
                    if (
                        facts.result?.outcome == UpdateResult.Outcome.DONE &&
                            carried?.compareTo(facts.result.version) == 0 &&
                            facts.current?.compareTo(facts.result.version) == 0
                    )
                        machine.retryAfterChange(attempt)
                }
                reading = Reading(target, facts)
                publish()
            }
            return facts
        }

        private suspend fun probeOnly(ask: Boolean, target: VerifiedTarget?): Outcome.Checked {
            synchronized(lock) {
                reading = null
                state.value = SetupState.Probing
            }
            return open(ask, target) { Outcome.Checked(inspect()) }
        }

        private suspend fun refresh(target: VerifiedTarget): Probe? {
            val result =
                try {
                    probeOnly(false, target)
                } catch (stop: Stop) {
                    running.update { it.copy(refreshFailure = stop.failure) }
                    stop.failure
                }
            synchronized(lock) {
                if (result is Outcome.Failure && result.reason != NeedsPersonReason.SignInNeeded)
                    reusable = null
                pending?.complete(result)
                pending = null
            }
            return (result as? Outcome.Checked)?.facts
        }

        suspend fun execute(answer: CompletableDeferred<Outcome>): Outcome {
            if (action == Action.PROBE) return probeOnly(person, machine.currentAttach?.target)
            if (action == Action.LOOK)
                return open(false, machine.currentAttach?.target) { Outcome.Checked(inspect()) }
            if (action == Action.HAND_OVER) return handOver()
            if (action == Action.CANCEL_HANDED || action == Action.HURRY_HANDED)
                return changeHanded()
            if (action == Action.LINGER) {
                val target =
                    open(true, offer?.target ?: machine.currentAttach?.target) {
                        enableLinger { checkTarget(target) }.value()
                        target
                    }
                refresh(target)
                return Outcome.Enabled
            }
            val installing = action == Action.UPDATE || action == Action.INSTALL
            if (installing && release == null) refuse(NO_RELEASE)
            val shown = offer ?: refuse(CHANGED)
            val target = shown.target
            val result =
                try {
                    if (installing) {
                        var restaging = false
                        while (true) {
                            try {
                                prepare(shown, restaging)?.let { waitForIdle(it, answer) }
                                break
                            } catch (stop: Stop) {
                                if (
                                    action != Action.UPDATE ||
                                        confirmed ||
                                        !changed ||
                                        stop.failure.step?.exit != MISSING_STAGE
                                )
                                    throw stop
                                machine.forgetStart()
                                changed = false
                                restaging = true
                            }
                        }
                        Outcome.Installed(null)
                    } else rollback(shown)
                } catch (stop: Stop) {
                    if (changed) machine.forgetStart()
                    if (changed || (installing && stop.failure.step != null)) {
                        if (changed && action == Action.ROLLBACK)
                            launched?.let(machine::retryAfterChange)
                        refresh(target)
                    }
                    throw stop
                }
            if (!changed) return result
            if (action == Action.UPDATE) running.update { it.copy(restarting = true) }
            machine.expectStart()
            machine.retryAfterChange(launched)
            val facts = refresh(target)
            return if (installing)
                Outcome.Installed(
                    facts
                        ?.current
                        ?.takeIf {
                            it.compareTo(checkNotNull(carried)) == 0
                        }
                        ?.text
                )
            else result
        }

        private suspend fun handOver(): Outcome {
            val carried = carried ?: refuse(NO_RELEASE)
            val asked = machine.currentAttach?.target ?: reading?.target
            return open(person, asked) {
                val check = guard { checkTarget(target) }
                var facts = inspect()
                repeat(2) {
                    val there = facts.update
                    if (there != null && there.version >= carried) {
                        if (now && person) hurryUpdate(there.id, check).value()
                        return@open Outcome.HandedOver
                    }
                    val attempt = machine.currentAttach
                    val state = attempt?.state
                    val status = facts.status(state, carried)
                    if (status == Status.CURRENT) return@open Outcome.HandedOver
                    if (status != Status.OLDER)
                        refuse(facts.message(status, name, state, carried) ?: CHANGED)
                    if (!person && !facts.mayUpdateByItself(carried)) return@open Outcome.Cancelled
                    if (facts.current?.text == carried.text) return@open Outcome.NotTaken
                    val cpu = facts.cpu ?: refuse(CHANGED)
                    val answer = handOver(cpu, person, now, there?.id, check).value()
                    if (answer == UpdateAnswer.NOT_TAKEN) return@open Outcome.NotTaken
                    if (answer == UpdateAnswer.DONE && state.tooOld()) updateAttempt = attempt
                    facts = inspect()
                    if (answer == UpdateAnswer.DONE) return@open Outcome.HandedOver
                }
                refuse(CHANGED)
            }
        }

        private suspend fun changeHanded(): Outcome {
            val seen = reading ?: refuse(CHANGED)
            val id = seen.facts.update?.id ?: refuse(CHANGED)
            return open(true, seen.target) {
                val answer =
                    if (action == Action.HURRY_HANDED) {
                        val stamp =
                            idle.read(target, waiting = false, interrupt = interrupt)
                                ?: throw Stop(idleFailure(target))
                        val subscription = fresh(stamp)
                        if (!now) machine.updateBlocker(interrupt.isNotEmpty())?.let { refuse(it) }
                        val check = guard {
                            checkTarget(target)
                            if (!idle.current(stamp, subscription)) throw Stop(idleFailure(target))
                        }
                        hurryUpdate(id, check).value()
                    } else cancelUpdate(id, guard { checkTarget(target) }).value()
                inspect()
                if (action == Action.CANCEL_HANDED && answer == UpdateAnswer.DONE) Outcome.Cancelled
                else Outcome.HandedOver
            }
        }

        private fun validate(shown: SetupState.Ready, facts: Probe, waking: Boolean = false) {
            checkTarget(shown.target)
            val attempt = machine.currentAttach
            val link =
                if (shown.status == Status.REPAIR && machine.state.value is MachineState.Connecting)
                    shown.attempt?.state
                else attempt?.state
            val status = facts.status(link, carried)
            if (confirmed && attempt !== shown.attempt) refuse(CHANGED)
            if (
                status != shown.status ||
                    facts.cpu != shown.facts.cpu ||
                    facts.incomplete != shown.facts.incomplete ||
                    action == Action.INSTALL && facts.update != null ||
                    facts.current?.text != shown.facts.current?.text ||
                    action == Action.INSTALL && facts.service != shown.facts.service ||
                    link.tooOld() != confirmed
            )
                refuse(CHANGED)
            if (waking && link.running()?.let { it >= checkNotNull(carried) } == true)
                refuse(CHANGED)
        }

        private suspend fun prepare(shown: SetupState.Ready, restaging: Boolean = false): Stage? {
            val immediate = now && !restaging
            val installing = action == Action.INSTALL
            if (installing && !shown.canInstall || !installing && !shown.canUpdate)
                refuse(shown.message ?: CHANGED)
            if (confirmed != shown.needsConfirmation) refuse(shown.confirmation ?: CHANGED)
            val saved =
                synchronized(lock) {
                        reusable.also { reusable = null }
                    }
                    ?.takeIf {
                        !installing && immediate && !confirmed && it.target.sameTarget(shown.target)
                    }
            val target = shown.target
            validate(shown, shown.facts)
            val connected =
                shown.attempt?.state is MachineState.Connected ||
                    machine.currentAttach?.state is MachineState.Connected
            val initial =
                if (immediate && !confirmed && (!installing || connected))
                    idle.read(target, false) ?: throw Stop(idleFailure(target))
                else null
            return open(!restaging, target) {
                val facts = inspect { validate(shown, shown.facts) }
                validate(shown, facts, restaging || saved != null)
                val cpu = facts.cpu ?: refuse(CHANGED)
                if (saved != null && (saved.cpu != cpu || saved.release !== release))
                    refuse(CHANGED)
                var liveBeforeStage = connected
                val stage =
                    saved
                        ?: stage(
                                cpu,
                                guard {
                                    validate(shown, facts)
                                    if (machine.currentAttach?.state is MachineState.Connected)
                                        liveBeforeStage = true
                                    if (initial != null && !idle.current(initial))
                                        throw Stop(idleFailure(target))
                                },
                            )
                            .value()
                if (!immediate || (!installing && !confirmed && idle.status(target) == Idle.BUSY))
                    return@open stage
                val latest = if (shown.status == Status.REPAIR) inspect() else facts
                validate(shown, latest, saved != null)
                val needsIdle =
                    !confirmed &&
                        (!installing ||
                            liveBeforeStage ||
                            machine.currentAttach?.state is MachineState.Connected)
                val stamp =
                    when {
                        !needsIdle -> null
                        installing && initial != null -> initial
                        else ->
                            idle.read(target, false)?.takeIf {
                                initial == null || initial.attempt === it.attempt
                            } ?: throw Stop(idleFailure(target))
                    }
                val installed =
                    installChecked(stage, stamp, ifStopped = installing && !needsIdle) {
                        validate(shown, latest, saved != null)
                    }
                if (installed) null else stage
            }
        }

        private suspend fun fresh(stamp: IdleReading): Long =
            idle.refresh(stamp)
                ?: throw Stop(
                    idleFailure(stamp.attempt.target),
                    restart = stamp.foreground != null,
                )

        private suspend fun SetupRunner.installChecked(
            stage: Stage,
            stamp: IdleReading?,
            ifStopped: Boolean,
            verify: () -> Unit,
        ): Boolean {
            val subscription = stamp?.let { fresh(it) }
            if (action == Action.UPDATE && stamp != null && !stamp.stopOtherWork) {
                machine.updateBlocker(stamp.interrupt.isNotEmpty())?.let {
                    if (stamp.foreground != null) throw Stop(Outcome.Failure(it), restart = true)
                    return false
                }
            }
            install(
                    stage,
                    ifStopped,
                    guard {
                        synchronized(lock) {
                            verify()
                            val attempt = machine.currentAttach
                            val state = attempt?.state
                            if (
                                ifStopped &&
                                    (state is MachineState.Connected ||
                                        state is MachineState.Incompatible ||
                                        state.tooOld())
                            )
                                refuse(CHANGED)
                            if (stamp?.foreground != null && wait == null) refuse(CHANGED)
                            if (stamp != null && !idle.current(stamp, subscription))
                                throw Stop(idleFailure(target), restart = stamp.foreground != null)
                            launch(attempt)
                            wait = null
                            running.update { it.copy(waiting = false, canCancel = false) }
                        }
                    },
                )
                .value()
            return true
        }

        private suspend fun waitForIdle(stage: Stage, answer: CompletableDeferred<Outcome>) {
            val waiting = Wait(stage)
            synchronized(lock) {
                wait = waiting
                publish()
                running.update { it.copy(step = null, waiting = true, canCancel = true) }
                answer.complete(Outcome.Waiting)
            }
            val shown = checkNotNull(offer)
            while (true) {
                val start = idle.await(stage.target, waiting.wake) ?: refuse(LOST)
                val requested =
                    synchronized(lock) {
                        if (wait !== waiting) refuse(CHANGED)
                        running.update { it.copy(waiting = false, waitingProblem = null) }
                        waiting.wake.getAndUpdate { null } === start
                    }
                try {
                    val installed =
                        open(false, stage.target) {
                            if (!idle.current(start))
                                throw Stop(idleFailure(target), restart = true)
                            val facts = inspect()
                            if (!idle.current(start))
                                throw Stop(idleFailure(target), restart = true)
                            validate(shown, facts, waking = true)
                            installChecked(stage, start, ifStopped = false) {
                                validate(shown, facts, waking = true)
                            }
                        }
                    if (installed) return
                } catch (stop: Stop) {
                    if (stop.failure.reason == NeedsPersonReason.SignInNeeded) {
                        synchronized(lock) { if (job.isActive) reusable = stage }
                        throw Stop(
                            Outcome.Failure(
                                "$name needs you to sign in to finish the update.",
                                reason = stop.failure.reason,
                            )
                        )
                    }
                    if (!stop.restart || changed) throw stop
                    if (requested) running.update { it.copy(waitingProblem = stop.failure.message) }
                }
                running.update { it.copy(step = null, waiting = true) }
            }
        }

        private suspend fun rollback(shown: SetupState.Ready): Outcome {
            if (shown.facts.update != null) refuse("Cancel the update before rolling back.")
            val attempt = shown.attempt ?: refuse(REVIEW)
            fun live() {
                checkTarget(shown.target)
                if (attempt.state !is MachineState.Connected || machine.currentAttach !== attempt)
                    refuse(REVIEW)
            }
            live()
            val stamp =
                if (action == Action.ROLLBACK)
                    idle.read(shown.target, false) ?: throw Stop(idleFailure(shown.target))
                else null
            return open(true, shown.target) {
                val preview = rollbackPreview(::live).value()
                live()
                if (stamp == null) {
                    synchronized(lock) {
                        live()
                        plan = Plan(attempt, preview)
                        publish()
                    }
                    return@open Outcome.Reviewed(preview)
                }
                if (preview != shown.plan) refuse(REVIEW)
                val subscription = fresh(stamp)
                if (!machine.serverIdle()) {
                    synchronized(lock) {
                        live()
                        plan = shown.reviewed
                    }
                    refuse("Other work may still be running. Try again when it finishes.")
                }
                val result =
                    rollback(
                        guard {
                            live()
                            if (!idle.current(stamp, subscription)) throw Stop(idleFailure(target))
                            launch(attempt)
                        }
                    )
                val change = result.value()
                if (
                    change.from != preview.from ||
                        change.to != preview.to ||
                        change.restoredBackup != preview.restoresBackupFrom
                )
                    Outcome.UnexpectedRollback(preview, change)
                else Outcome.RolledBack(change)
            }
        }
    }
}
