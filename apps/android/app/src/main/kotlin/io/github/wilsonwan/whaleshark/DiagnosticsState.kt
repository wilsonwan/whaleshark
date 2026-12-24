package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateMapOf
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.time.ZoneId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** How a computer stands to the question, before it is asked. */
internal enum class Standing {
    ASK,
    OFF,
    AWAY,
    TOO_OLD,
}

internal data class DiagnosticsSource(
    val id: String,
    val name: String,
    val sessions: MachineSessions?,
    val connection: Connected?,
    val standing: Standing,
)

@Composable
internal fun Machine.diagnosticsSource(): DiagnosticsSource {
    val state = state()
    val connection = state as? Connected
    val off = directory().settings()?.keepRecord == false
    val standing =
        when {
            state is MachineState.NotInstalled && state.reason != NotInstalledReason.Missing ->
                Standing.TOO_OLD
            connection == null -> Standing.AWAY
            off -> Standing.OFF
            DIAGNOSTICS_FEATURE !in connection.features -> Standing.TOO_OLD
            else -> Standing.ASK
        }
    return DiagnosticsSource(entry.id, name, sessions, connection, standing)
}

/**
 * What is known of a computer. [report] may be of another time than the one chosen, which is then
 * on its way, and [stale] says so.
 */
internal class DiagnosticsReading(
    val source: DiagnosticsSource,
    val report: DiagnosticsReport?,
    val failure: String?,
    val stale: Boolean,
)

/** The session of a turn. */
internal sealed interface TurnSession {
    data class Found(val title: String) : TurnSession

    data object Deleted : TurnSession
}

/** Asks each computer by itself, so that what has arrived shows while a slow one still reads. */
internal class DiagnosticsState(
    private val scope: CoroutineScope,
    private val zone: () -> ZoneId = ZoneId::systemDefault,
) {
    private data class Question(val range: ReportRange, val connection: Connected)

    private class Answer(val question: Question, val result: SessionResult<DiagnosticsReport>)

    private val answers = mutableStateMapOf<String, Answer>()
    private val reads = mutableStateMapOf<String, Job>()
    private val asked = mutableMapOf<String, Question>()
    private val found = mutableStateMapOf<String, TurnSession>()

    val loading
        get() = reads.isNotEmpty()

    /**
     * Asks those of [sources] that were not asked for [range] on their connection, or all of them
     * with [refresh]. The last answers stay until new ones arrive.
     */
    fun observe(sources: List<DiagnosticsSource>, range: ReportRange, refresh: Boolean = false) {
        for (source in sources) if (source.standing == Standing.OFF) answers.remove(source.id)
        val asking = sources.filter { it.standing == Standing.ASK }
        for (id in asked.keys - asking.map { it.id }.toSet()) stop(id)
        for (source in asking) {
            val question = Question(range, checkNotNull(source.connection))
            if (!refresh && asked[source.id] == question) continue
            stop(source.id)
            asked[source.id] = question
            read(source.id, checkNotNull(source.sessions), question)
        }
    }

    /** Makes the next [observe] ask again, as when the person comes back to the page. */
    fun leave() = asked.clear()

    private fun stop(id: String) {
        asked.remove(id)
        reads.remove(id)?.cancel()
    }

    private fun read(id: String, sessions: MachineSessions, question: Question) {
        val job =
            scope.launch(start = CoroutineStart.LAZY) {
                val (range, connection) = question
                val result = sessions.actions.diagnostics(connection, range, zone().id)
                if (asked[id] != question) return@launch
                reads.remove(id)
                answers[id] = Answer(question, result)
                if (result is SessionResult.Success)
                    look(id, sessions, connection, result.value.turns.map { it.session })
            }
        reads[id] = job
        job.start()
    }

    private fun key(machine: String, session: String) = "$machine/$session"

    /** Asks for the sessions that the list on the phone has not, such as archived ones. */
    private suspend fun look(
        id: String,
        sessions: MachineSessions,
        connection: Connected,
        turns: List<String>,
    ) {
        val listed = sessions.link.directory.snapshot.value
        val wanted = turns.distinct().filter { listed.session(it) == null }
        if (wanted.isEmpty()) return
        val reply = sessions.actions.get(connection, wanted) as? SessionResult.Success ?: return
        for (session in reply.value.sessions) (session.data as? EntityData.Session)?.let {
            found[key(id, session.id)] = TurnSession.Found(it.shownTitle(session.id))
        }
        for (gone in reply.value.missing) found[key(id, gone)] = TurnSession.Deleted
    }

    /** Null until it is known. */
    fun session(machine: String, session: String) = found[key(machine, session)]

    fun reading(source: DiagnosticsSource, range: ReportRange): DiagnosticsReading {
        val answer = answers[source.id].takeIf { source.standing == Standing.ASK }
        val current = answer?.question == source.connection?.let { Question(range, it) }
        val failure = answer?.result as? SessionResult.Failure
        return DiagnosticsReading(
            source,
            (answer?.result as? SessionResult.Success)?.value,
            failure?.takeIf { current && it.code != "not_found" }?.message,
            stale = source.standing == Standing.ASK && !current,
        )
    }
}

internal fun EntityData.Session.shownTitle(id: String) = SessionRow(id, this, "").title
