package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.AppVisibility
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.VerifiedAttach
import io.github.wilsonwan.whaleshark.connection.VerifiedTarget
import io.github.wilsonwan.whaleshark.connection.sessionsGoOn
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.DirectoryActivity
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** Whether the sessions there hold an update up. */
internal fun DirectoryActivity.holds(state: MachineState?) = current && busy && !state.sessionsGoOn

internal data class IdleReading(
    val attempt: VerifiedAttach,
    /** Null when the sessions there do not matter. */
    val revision: Long?,
    val foreground: AppVisibility?,
)

/**
 * With [forUpdate], sessions that go on by themselves after an update do not count. A rollback puts
 * an older server there, which may not let them.
 */
internal class IdleChecks(
    private val machine: MachineConnection,
    private val forUpdate: Boolean,
) {
    private val directory = machine.directory

    private val sessionsMatter
        get() = !(forUpdate && machine.currentAttach?.state.sessionsGoOn)

    fun status(target: VerifiedTarget): Idle {
        val attempt = machine.currentAttach
        val activity = directory.activity.value
        return when {
            attempt?.state !is MachineState.Connected ||
                !target.sameTarget(attempt.target) ||
                !activity.current -> Idle.UNKNOWN
            activity.busy && sessionsMatter -> Idle.BUSY
            else -> Idle.IDLE
        }
    }

    fun read(target: VerifiedTarget, waiting: Boolean): IdleReading? {
        val attempt = machine.currentAttach ?: return null
        val foreground = if (waiting) machine.appVisibility.value else null
        if (foreground?.visible == false) return null
        val revision = directory.activity.value.revision.takeIf { sessionsMatter }
        if (status(target) != Idle.IDLE) return null
        return IdleReading(attempt, revision, foreground)
    }

    fun current(reading: IdleReading, subscription: Long? = null): Boolean {
        val activity = directory.activity.value
        return activity.current &&
            (reading.revision == null ||
                (!activity.busy && reading.revision == activity.revision)) &&
            (subscription == null ||
                (!activity.pending && subscription == activity.subscription)) &&
            (reading.foreground == null || reading.foreground === machine.appVisibility.value) &&
            reading.attempt === machine.currentAttach
    }

    private suspend fun fullReply(): Long? =
        try {
            withTimeoutOrNull(10.seconds) { directory.refresh() }
        } catch (_: CallException) {
            null
        }

    suspend fun refresh(reading: IdleReading): Long? {
        if (!current(reading)) return null
        return fullReply()?.takeIf { current(reading, it) }
    }

    suspend fun await(target: VerifiedTarget, wake: MutableStateFlow<IdleReading?>): IdleReading? {
        val signals =
            combine(
                machine.attaches,
                machine.appVisibility,
                directory.activity,
                wake,
            ) { _, _, _, _ ->
                Unit
            }
        fun changedTarget() = machine.currentAttach?.let { !target.sameTarget(it.target) } == true
        fun needsBaseline(): Boolean {
            val activity = directory.activity.value
            return !activity.current &&
                !activity.pending &&
                machine.appVisibility.value.visible &&
                machine.currentAttach?.state is MachineState.Connected
        }
        while (true) {
            signals.first { changedTarget() || needsBaseline() || read(target, true) != null }
            if (changedTarget()) return null
            if (needsBaseline()) {
                if (fullReply() == null) {
                    withTimeoutOrNull(60.seconds) {
                        signals.first { changedTarget() || !needsBaseline() }
                    }
                }
                continue
            }
            val start = read(target, true) ?: continue
            val requested = wake.value
            if (requested == start) return start
            if (requested != null) wake.compareAndSet(requested, null)
            val interrupted =
                withTimeoutOrNull(60.seconds) {
                    signals.first { !current(start) || wake.value != null }
                }
            if (interrupted == null && current(start)) return start
        }
    }
}
