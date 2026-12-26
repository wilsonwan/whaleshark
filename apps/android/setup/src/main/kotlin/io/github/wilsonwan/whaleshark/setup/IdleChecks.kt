package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.AppVisibility
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.VerifiedAttach
import io.github.wilsonwan.whaleshark.connection.VerifiedTarget
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.DirectoryActivity
import io.github.wilsonwan.whaleshark.protocol.EntityData
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

internal data class IdleReading(
    val attempt: VerifiedAttach,
    val revision: Long,
    val foreground: AppVisibility?,
    val interrupt: Set<String>,
    val hurried: Boolean = false,
)

internal class IdleChecks(private val machine: MachineConnection) {
    private val directory = machine.directory

    fun status(target: VerifiedTarget): Idle {
        val attempt = machine.currentAttach
        val activity = directory.activity.value
        return when {
            attempt?.state !is MachineState.Connected ||
                !target.sameTarget(attempt.target) ||
                !activity.current -> Idle.UNKNOWN
            activity.busy -> Idle.BUSY
            else -> Idle.IDLE
        }
    }

    fun read(
        target: VerifiedTarget,
        waiting: Boolean,
        interrupt: Set<String> = emptySet(),
    ): IdleReading? {
        val attempt = machine.currentAttach ?: return null
        val foreground = if (waiting) machine.appVisibility.value else null
        if (foreground?.visible == false) return null
        val revision = directory.activity.value.revision
        if (status(target) == Idle.UNKNOWN) return null
        return IdleReading(attempt, revision, foreground, interrupt).takeIf { current(it) }
    }

    private fun sessionsAllowed(reading: IdleReading, activity: DirectoryActivity): Boolean {
        if (reading.interrupt.isEmpty())
            return !activity.busy && reading.revision == activity.revision
        return directory.snapshot.value.entities.values.none {
            (it.data as? EntityData.Session)?.losesWorkOnRestart == true &&
                it.id !in reading.interrupt
        }
    }

    fun current(reading: IdleReading, subscription: Long? = null): Boolean {
        val activity = directory.activity.value
        return activity.current &&
            sessionsAllowed(reading, activity) &&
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

    suspend fun await(
        target: VerifiedTarget,
        wake: MutableStateFlow<IdleReading?>,
        serverIdle: suspend () -> Boolean = machine::serverIdle,
    ): IdleReading? {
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
            signals.first {
                changedTarget() ||
                    wake.value != null ||
                    needsBaseline() ||
                    read(target, true) != null
            }
            if (changedTarget()) return null
            wake.value?.let { requested ->
                if (current(requested)) return requested.copy(hurried = true)
                wake.compareAndSet(requested, null)
            }
            if (needsBaseline()) {
                if (fullReply() == null) {
                    withTimeoutOrNull(60.seconds) {
                        signals.first { changedTarget() || !needsBaseline() }
                    }
                }
                continue
            }
            val start = read(target, true) ?: continue
            while (current(start) && wake.value == null) {
                val idle = serverIdle()
                if (!current(start) || wake.value != null) break
                if (idle) return start
                withTimeoutOrNull(2.seconds) {
                    signals.first { !current(start) || wake.value != null }
                }
            }
        }
    }
}
