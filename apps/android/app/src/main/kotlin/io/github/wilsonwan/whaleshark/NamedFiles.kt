package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateOf
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.FILE_NAMES
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/**
 * The files of one session's folder that texts name. Names wanted in the same moment are asked for
 * together. A name that meant no file is asked for again when a text wants it later.
 */
@Stable
internal class NamedFiles(private val machine: MachineSessions, private val session: String) {
    /** What the server said of a name: the [path] of its file, or null for none. */
    class Known(val path: String?, val at: TimeMark)

    private val names = HashMap<String, MutableState<Known?>>()
    private val asking = HashSet<String>()
    private var waiting = LinkedHashSet<String>()

    private fun state(name: String) = names.getOrPut(name) { mutableStateOf(null) }

    /** Null while the server was not asked, or cannot say. */
    fun of(name: String): Known? = state(name).value

    fun want(wanted: Collection<String>) {
        val first = waiting.isEmpty()
        wanted.filterTo(waiting) { name ->
            val known = state(name).value
            name !in asking &&
                (known == null || known.path == null && known.at.elapsedNow() > ASK_AGAIN)
        }
        if (first && waiting.isNotEmpty()) machine.scope.launch { ask() }
    }

    private suspend fun ask() {
        val connection = machine.link.state.filterIsInstance<Connected>().first()
        val asked = waiting
        waiting = LinkedHashSet()
        if (FILE_NAMES !in connection.features) return
        asking += asked
        try {
            for (some in asked.chunked(Limits.MAX_LOCATED_NAMES)) {
                val found = machine.actions.locateFiles(connection, session, some)
                if (found !is SessionResult.Success) return
                val now = machine.clock.markNow()
                for ((name, path) in some.zip(found.value)) state(name).value = Known(path, now)
            }
        } finally {
            asking -= asked
        }
    }
}

private val ASK_AGAIN = 10.seconds
