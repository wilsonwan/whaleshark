package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.connection.serverText
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal const val AWAY = "It is not connected now. Connect to it, then try again."
private const val LOST = "The connection ended. Look at the list again."
internal const val UNREADABLE = "The answer could not be read. Update Whaleshark there."

/** A part of a server that gives its state once and then tells every change of it. */
internal class ServerPart<S>(
    val feature: String,
    val event: String,
    val subscribe: () -> SessionCall<S>,
    /** Null for an event that cannot be read. */
    val changed: (Event) -> S?,
)

/**
 * Follows the [part] of one computer over each connection anew, and calls [look] when it changed.
 */
internal class ToldByServer<S>(
    private val scope: CoroutineScope,
    var own: OwnComputer,
    private val part: ServerPart<S>,
    private val look: () -> Unit,
) {
    var connected: MachineState.Connected? = null
        private set

    /** Null until the server told of it on this connection. */
    var state: S? = null
        private set

    /** Whether it is connected to a server that does not have this part. */
    val old
        get() = connected != null && !has(part.feature)

    private var jobs = emptyList<Job>()

    fun has(feature: String) = connected?.features.orEmpty().contains(feature)

    fun start() {
        jobs =
            listOf(
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    own.server.events.collect(::receive)
                },
                scope.launch(start = CoroutineStart.UNDISPATCHED) {
                    own.server.state.collect(::follow)
                },
            )
    }

    fun close() = jobs.forEach { it.cancel() }

    private fun follow(now: MachineState) {
        val next = now as? MachineState.Connected
        if (next === connected) return
        connected = next
        state = null
        if (next != null && !old) scope.launch { subscribe(next) }
        look()
    }

    private suspend fun subscribe(on: MachineState.Connected) {
        val first = (answer(part.subscribe()) as? SessionResult.Success)?.value
        if (connected !== on || state != null) return
        state = first
        look()
    }

    private fun receive(event: Event) {
        if (event.name != part.event || connected == null) return
        state = part.changed(event) ?: return
        look()
    }

    suspend fun <T> request(call: SessionCall<T>): T {
        val on = connected ?: throw NotConnectedException()
        return call.method.result(own.server.callOn(on, call.method.name, call.params))
    }

    /** The answer to [call], or why there is none in words for a person. */
    suspend fun <T> answer(call: SessionCall<T>): SessionResult<T> =
        try {
            SessionResult.Success(request(call))
        } catch (_: NotConnectedException) {
            SessionResult.Failure(AWAY)
        } catch (_: ConnectionEndedException) {
            SessionResult.Failure(LOST, replyLost = true)
        } catch (e: CallException) {
            when (val failure = e.failure) {
                is CallFailure.Server ->
                    SessionResult.Failure(
                        cutMessage(serverText(failure.error.message)),
                        failure.error.code,
                    )
                is CallFailure.Ended -> SessionResult.Failure(LOST, replyLost = true)
                else -> SessionResult.Failure(UNREADABLE)
            }
        }
}

/** Keeps one follower for each connection in [now], as long as it is the same connection. */
internal fun <S> MutableMap<String, ToldByServer<S>>.follow(
    now: List<OwnComputer>,
    open: (OwnComputer) -> ToldByServer<S>,
) {
    val byId = now.associateBy { it.connection }
    for ((id, one) in toMap()) {
        val next = byId[id]
        if (next?.server !== one.own.server) {
            one.close()
            remove(id)
        } else one.own = next
    }
    for ((id, own) in byId) if (id !in this) put(id, open(own).also { it.start() })
}
