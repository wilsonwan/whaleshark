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

/**
 * The files named in one answer. Names wanted in the same moment are asked for together. A name
 * that meant no file is asked for again when a text wants it later.
 */
@Stable
internal class NamedFiles(private val machine: MachineSessions, private val session: String) {
    /** What the server said of a name: the [path] of its file, or null for none. */
    class Known(val path: String?, val at: TimeMark)

    private val names = HashMap<String, MutableState<Known?>>()

    private fun state(name: String) = names.getOrPut(name) { mutableStateOf(null) }

    /** Null while the server was not asked, or cannot say. */
    fun of(name: String): Known? = state(name).value

    suspend fun locate(wanted: Collection<String>) {
        val asked =
            wanted.filterTo(LinkedHashSet()) { name ->
                val known = state(name).value
                known == null || known.path == null && known.at.elapsedNow() > ASK_AGAIN
            }
        if (asked.isEmpty()) return
        val connection = machine.link.state.filterIsInstance<Connected>().first()
        if (FILE_NAMES !in connection.features) return
        for (some in asked.chunked(Limits.MAX_LOCATED_NAMES)) {
            val found = machine.actions.locateFiles(connection, session, some)
            if (found !is SessionResult.Success) return
            val now = machine.clock.markNow()
            for ((name, path) in some.zip(found.value)) state(name).value = Known(path, now)
        }
    }
}

private val ASK_AGAIN = 10.seconds
