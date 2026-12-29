package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.AgentLimits
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionUsage
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.math.BigInteger
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.flow

/** The shortest time from one read of what a project used to the next. */
private val readEvery = 10.seconds

/** What a [mission], or only one [thread] of it, used as last read. */
@Stable
internal class ReadUsage(
    private val machine: MachineSessions,
    private val mission: String,
    private val thread: String?,
) {
    var report by mutableStateOf<MissionUsage?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    private var reads = false

    suspend fun read() {
        val connection = machine.connection ?: return
        if (reads || !machine.missions.usage) return
        reads = true
        try {
            val call = Missions.usage(mission, thread = thread)
            when (val result = machine.actions.missions(connection, call)) {
                is SessionResult.Success -> {
                    report = result.value
                    failure = null
                }
                is SessionResult.Failure ->
                    if (machine.connection === connection) failure = result.displayMessage()
            }
        } finally {
            reads = false
        }
    }

    /** Reads now, and later each time that a session of the project has ended a turn. */
    suspend fun follow() {
        var last = machine.clock.markNow()
        read()
        endedTurns().conflate().collect {
            delay(readEvery - last.elapsedNow())
            last = machine.clock.markNow()
            read()
        }
    }

    private fun endedTurns() = flow {
        var before = emptySet<String>()
        machine.link.directory.snapshot.collect { directory ->
            val working = directory.workingIn(mission)
            if (!working.containsAll(before)) emit(Unit)
            before = working
        }
    }
}

private fun DirectorySnapshot.workingIn(mission: String) =
    entities.values
        .filter { entity ->
            (entity.data as? EntityData.Session)?.let {
                it.mission?.id == mission && it.state == SessionState.WORKING
            } == true
        }
        .mapTo(HashSet()) { it.id }

/** What the projects of one computer used, as far as somebody looked at it. */
internal class ProjectUsage(private val machine: MachineSessions) {
    private val read = mutableMapOf<Pair<String, String?>, ReadUsage>()

    /** The limits of each agent, as last read for the ring under a message box. */
    val limits = mutableStateMapOf<String, AgentLimits>()

    fun of(mission: String, thread: String? = null) =
        read.getOrPut(mission to thread) { ReadUsage(machine, mission, thread) }
}

/** The part of a [total] in whole percent, or null for nothing of it. */
internal fun BigInteger.percentOf(total: BigInteger): String? {
    if (signum() == 0 || total.signum() == 0) return null
    val whole = (this * BigInteger.valueOf(200) + total) / (total * BigInteger.valueOf(2))
    return if (whole.signum() == 0) "< 1%" else "$whole%"
}

internal fun BigInteger.withShareOf(total: BigInteger) =
    listOfNotNull(compact(this), percentOf(total)).joinToString(" · ")
