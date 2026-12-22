package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.CallException
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** An attempt may wait for the person, and the ring does not turn all that time. */
private val longest = 30.seconds
private val untilAttempt = 2.seconds

/** Reconnects what is not connected and reads the sessions of all connections again. */
@Stable
internal class HomeRefresh(private val scope: CoroutineScope) {
    var going by mutableStateOf(false)
        private set

    fun start(machines: List<Machine>, connect: (Machine) -> Unit) {
        if (going) return
        going = true
        scope.launch {
            try {
                withTimeoutOrNull(longest) {
                    coroutineScope { for (machine in machines) launch { machine.read(connect) } }
                }
            } finally {
                going = false
            }
        }
    }
}

private suspend fun Machine.read(connect: (Machine) -> Unit) {
    val link = sessions?.link
    if (link == null || link.state.value !is MachineState.Connected) {
        connect(this)
        val state = link?.state ?: return
        withTimeoutOrNull(untilAttempt) {
            state.first { it is MachineState.Connecting || it is MachineState.Connected }
        }
        state.first { it !is MachineState.Connecting }
    } else
        try {
            link.directory.refresh()
        } catch (_: CallException) {}
}
