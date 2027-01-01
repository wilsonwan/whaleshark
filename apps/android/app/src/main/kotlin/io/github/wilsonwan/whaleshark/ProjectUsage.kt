package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.AgentLimits
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionUsage
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.math.BigInteger
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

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

    private var asked = 0
    private var lastRead: TimeMark? = null

    suspend fun read() {
        val connection = machine.connection ?: return
        if (!machine.missions.usage) return
        val request = ++asked
        lastRead = machine.clock.markNow()
        failure = null
        val call = Missions.usage(mission, thread = thread)
        val result = machine.actions.missions(connection, call)
        if (request != asked || machine.connection !== connection) return
        when (result) {
            is SessionResult.Success -> report = result.value
            is SessionResult.Failure -> failure = result.displayMessage()
        }
    }

    /** Reads on opening, then once for turns that end within ten seconds of a reading. */
    suspend fun follow(): Unit = coroutineScope {
        val directory = machine.link.directory.snapshot
        var prices = directory.value.settings()
        var before = directory.value.workingIn(mission)
        var scheduledAfter = -1
        launch(start = CoroutineStart.UNDISPATCHED) { read() }
        directory.collect { snapshot ->
            val settings = snapshot.settings()
            if (
                prices?.priceOverrides != settings?.priceOverrides ||
                    prices?.modelAliases != settings?.modelAliases
            ) {
                prices = settings
                launch { read() }
            }
            val working = snapshot.workingIn(mission)
            val ended = !working.containsAll(before)
            before = working
            if (ended && scheduledAfter != asked) {
                val request = asked
                scheduledAfter = request
                launch {
                    lastRead?.let { delay(readEvery - it.elapsedNow()) }
                    if (request == asked) read()
                }
            }
        }
    }
}

private fun DirectorySnapshot.workingIn(mission: String) =
    entities.values
        .filter { entity ->
            (entity.data as? EntityData.Session)?.let {
                it.mission?.id == mission && it.running
            } == true
        }
        .mapTo(HashSet()) { it.id }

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
