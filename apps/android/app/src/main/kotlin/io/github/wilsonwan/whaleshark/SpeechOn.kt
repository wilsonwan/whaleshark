package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DictationEvent
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.readDictationEvent
import io.github.wilsonwan.whaleshark.sessions.DictationCalls
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Dictation on one connection, and the changes the person makes to it. */
@Stable
internal class SpeechOn(
    val sessions: MachineSessions,
    val connection: Connected,
    private val scope: CoroutineScope,
) {
    var state by mutableStateOf<DictationState?>(null)
        private set

    /** Why the last change, or reading the state, failed. */
    var failure by mutableStateOf<String?>(null)
        private set

    val calls
        get() = sessions.actions.dictation

    /** Whether the server takes the choice of what dictates from an app. */
    val engines
        get() = "dictation-engines" in connection.features

    suspend fun follow() {
        when (val reply = calls.subscribe(connection)) {
            is SessionResult.Success -> state = state ?: reply.value
            is SessionResult.Failure -> failure = reply.message.dictationMessage()
        }
    }

    suspend fun listen(changed: () -> Unit = {}) =
        sessions.link.events.collect { raw ->
            (readDictationEvent(raw) as? DictationEvent.Changed)?.let {
                state = it.state
                changed()
            }
        }

    fun change(call: suspend DictationCalls.(Connected) -> SessionResult<Unit>) {
        failure = null
        scope.launch {
            val reply = calls.call(connection)
            if (reply is SessionResult.Failure) failure = reply.message.dictationMessage()
        }
    }
}

/** Null while the machine is not connected. */
@Composable
internal fun rememberSpeech(machine: Machine): SpeechOn? {
    val sessions = machine.sessions ?: return null
    val connection = machine.state() as? Connected ?: return null
    val scope = rememberCoroutineScope()
    val speech = remember(sessions, connection) { SpeechOn(sessions, connection, scope) }
    LaunchedEffect(speech) { speech.listen() }
    LaunchedEffect(speech) { speech.follow() }
    return speech
}
