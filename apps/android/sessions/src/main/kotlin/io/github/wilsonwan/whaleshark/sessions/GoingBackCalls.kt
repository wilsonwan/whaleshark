package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.GOING_BACK
import io.github.wilsonwan.whaleshark.protocol.GoingBack
import io.github.wilsonwan.whaleshark.protocol.LostFilesAnswer
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

class GoingBackCalls
internal constructor(private val client: SessionClient, private val worker: CoroutineDispatcher) {
    private suspend fun <T> on(source: Connected, call: () -> SessionCall<T>) =
        withContext(worker) {
            if (client.online !== source || GOING_BACK !in source.features) client.disconnected()
            else client.call(call(), writeOn = source)
        }

    suspend fun points(source: Connected, session: String) =
        on(source) { GoingBack.points(session) }

    suspend fun goBack(source: Connected, session: String, item: String, answer: LostFilesAnswer?) =
        on(source) { GoingBack.goBack(session, item, answer) }

    suspend fun undo(source: Connected, session: String, answer: LostFilesAnswer?) =
        on(source) { GoingBack.undo(session, answer) }

    suspend fun copy(source: Connected, session: String, item: String) =
        on(source) { GoingBack.copy(session, item) }
}
