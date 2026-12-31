package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.mutableStateMapOf
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.CUSTOM_LIMITS
import io.github.wilsonwan.whaleshark.protocol.CustomReading
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

internal class CustomLimitReads(private val clock: () -> Long) {
    internal data class Entry(
        val connection: Connected,
        val reading: CustomReading? = null,
        val error: String? = null,
        val pending: Boolean = true,
    )

    private val entries = mutableStateMapOf<MachineSessions, Entry>()
    private val jobs = mutableMapOf<MachineSessions, Job>()

    fun shown(source: UsageSource): Entry? {
        val previous = entries[source.sessions]
        val connection =
            source.connection
                ?: return previous
                    ?.takeIf { !it.reading?.accounts.isNullOrEmpty() }
                    ?.copy(pending = false)
        if (CUSTOM_LIMITS !in connection.features) return null
        return previous?.takeIf { it.connection === connection }
            ?: Entry(connection, previous?.reading)
    }

    fun forget(machine: MachineSessions) {
        jobs.remove(machine)?.cancel()
        entries.remove(machine)
    }

    fun keepOnly(live: Set<MachineSessions>) {
        for (machine in entries.keys - live) forget(machine)
    }

    fun observe(sources: List<UsageSource>, refresh: Boolean) {
        val active = sources.mapNotNull { source ->
            if (source.connection == null) return@mapNotNull null
            val entry = shown(source)
            if (entry == null) forget(source.sessions)
            entry?.let { source.sessions to it }
        }
        for (machine in jobs.keys - active.map { it.first }) jobs.remove(machine)?.cancel()
        for ((machine, initial) in active) {
            val connection = initial.connection
            if (!refresh && entries[machine]?.connection === connection && machine in jobs) continue
            jobs.remove(machine)?.cancel()
            entries[machine] = initial.copy(pending = true)
            jobs[machine] =
                machine.scope.launch {
                    var force = refresh
                    while (isActive && machine.connection === connection) {
                        val result = machine.actions.customLimits(connection, force)
                        if (!isActive || machine.connection !== connection) break
                        force = false
                        val entry =
                            when (result) {
                                is SessionResult.Success ->
                                    Entry(connection, result.value.source, pending = false)
                                is SessionResult.Failure ->
                                    Entry(
                                        connection,
                                        entries[machine]?.reading,
                                        result.message,
                                        false,
                                    )
                            }
                        entries[machine] = entry
                        delay(nextRead(entry.reading))
                    }
                }
        }
    }

    private fun nextRead(reading: CustomReading?): Long {
        if (reading?.state == LimitState.WAITING) return 10_000L
        val now = clock()
        val reset =
            reading
                ?.accounts
                ?.flatMap { it.windows }
                ?.mapNotNull { it.resetsAt }
                ?.filter { it > now }
                ?.minOrNull() ?: return 300_000L
        return minOf(300_000L, reset - now + 1000L)
    }
}
