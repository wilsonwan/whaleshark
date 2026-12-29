package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.OutsideUsage
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.USAGE_CHOICE
import io.github.wilsonwan.whaleshark.protocol.readSetupChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** How long the first numbers wait for the question that stands above them. */
private val LONGEST_WAIT = 500.milliseconds

/**
 * What a computer could read of its agents outside Whaleshark, and the answers whether it may. An
 * older server has neither.
 */
internal class OutsideSources(private val machine: MachineSessions) {
    /** What is known to be saved while the directory still has the answers from [before]. */
    private class Given(val before: Map<String, Boolean>?, val answers: Map<String, Boolean>)

    private var kept by mutableStateOf<List<OutsideUsage>?>(null)
    private var given by mutableStateOf<Given?>(null)
    private var asked: Connected? = null
    private var about: Any? = null
    private var reading: Job? = null

    /** What it said last, or null before that and for a server that does not say it. */
    val listed
        get() = kept?.takeIf { machine.connection?.let(::offers) != false }

    private fun offers(connection: Connected) = USAGE_CHOICE in connection.features

    /** Each answer by its agent, or null while they are not known. */
    val answers
        get() = over(machine.serverSettings.current?.usageSources)

    /** The [stored] answers, with those that were just saved and are not among them yet. */
    fun over(stored: Map<String, Boolean>?): Map<String, Boolean>? {
        val saved = given?.takeIf { it.before === stored } ?: return stored
        return saved.answers
    }

    /** Asks again on a new [connection], when what it is [about] changed, and with [fresh]. */
    fun read(connection: Connected, about: Any? = null, fresh: Boolean = false) {
        if (!offers(connection)) return
        val known = this.about
        if (about != null) this.about = about
        if (!fresh && asked === connection && (about == null || known == null || about == known))
            return
        asked = connection
        reading?.cancel()
        reading =
            machine.scope.launch {
                val result = machine.actions.usageSources(connection)
                if (result is SessionResult.Success && machine.connection === connection)
                    kept = result.value
            }
    }

    fun stopReading() {
        if (reading?.isActive != true) return
        reading?.cancel()
        reading = null
        asked = null
    }

    fun forgetServer() {
        stopReading()
        kept = null
        asked = null
        about = null
        given = null
    }

    /** Waits a moment for the answer of [connection], if it is on its way. */
    suspend fun settle(connection: Connected) {
        if (asked === connection) withTimeoutOrNull(LONGEST_WAIT) { reading?.join() }
    }

    /** Saves [answers] and leaves those for other agents alone. */
    fun answer(answers: Map<String, Boolean>, saved: () -> Unit = {}) {
        val before = this.answers ?: return
        val stored = machine.serverSettings.current?.usageSources
        machine.serverSettings.save(
            SettingsChange(
                usageSources = before + answers,
                changed = mapOf("usageSources" to answers.keys.toList()),
            )
        ) {
            given = Given(stored, before + answers)
            saved()
        }
    }
}

/** The answers of this computer as they are now. */
@Composable
internal fun MachineSessions.outsideAnswers(): Map<String, Boolean>? {
    val stored by
        remember(this) {
                link.directory.snapshot
                    .map { it.settings()?.usageSources }
                    .distinctUntilChanged { before, now -> before === now }
            }
            .collectAsState(serverSettings.current?.usageSources)
    return outside.over(stored)
}

/** Keeps [OutsideSources.listed] up to date with the agents of the computer. */
@Composable
internal fun ReadOutside(sessions: MachineSessions, connection: Connected?) {
    if (connection == null || USAGE_CHOICE !in connection.features) return
    val agents = sessions.agents.listed(connection)
    val off = sessions.agentPreferences.current.orEmpty().filterValues { it.off }.keys
    LifecycleResumeEffect(sessions, connection, agents, off) {
        val about = agents?.let { all ->
            all.map { Triple(it.id, it.displayName, it.state) } to off
        }
        sessions.outside.read(connection, about)
        onPauseOrDispose {}
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(sessions, connection, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            sessions.link.events
                .filter { it.name == "agents.setupChanged" && !readSetupChange(it.data).running }
                .collect { sessions.outside.read(connection, fresh = true) }
        }
    }
}
