package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.ClientConnection
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Message
import io.github.wilsonwan.whaleshark.protocol.PageRead
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.Request
import io.github.wilsonwan.whaleshark.protocol.VisualCheck
import io.github.wilsonwan.whaleshark.protocol.VisualChecks
import io.github.wilsonwan.whaleshark.protocol.VisualSeen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withTimeoutOrNull

/** Thrown by a [VisualDrawing] that cannot draw now. */
class CannotDrawException : Exception()

/** Draws a visual where nobody sees it. */
fun interface VisualDrawing {
    val supportsMcpApps: Boolean
        get() = false

    /** Calls [read] for the page only when it can draw, and throws [CannotDrawException] if not. */
    suspend fun draw(wanted: VisualCheck, read: suspend () -> PageRead): VisualSeen
}

/** Answers the server's checks of visuals on one connection. */
internal class VisualChecking(
    private val client: ClientConnection,
    private val drawing: VisualDrawing,
    private val read: suspend (VisualCheck) -> PageRead,
) {
    private val messages = Channel<Message>(Channel.UNLIMITED)

    init {
        client.addRequestListener { if (it.method == VisualChecks.METHOD) messages.trySend(it) }
        client.addEventMessageListener {
            if (VisualChecks.cancelled(it) != null) messages.trySend(it)
        }
    }

    suspend fun answer() = supervisorScope {
        val running = mutableMapOf<Long, Job>()
        var last = -1L
        for (message in messages) {
            running.values.removeAll { !it.isActive }
            if (message is Event) running.remove(VisualChecks.cancelled(message))?.cancel()
            if (message !is Request || message.id <= last) continue
            val id = message.id
            last = id
            val wanted = VisualChecks.read(message)
            if (wanted == null) client.reply(VisualChecks.failure(id, ErrorCodes.INVALID_PARAMS))
            else if (running.size >= ProtocolLimits.MAX_VISUAL_CHECKS)
                client.reply(VisualChecks.failure(id, ErrorCodes.LIMIT_REACHED))
            else running[id] = launch { client.reply(check(id, wanted)) }
        }
    }

    private suspend fun check(id: Long, wanted: VisualCheck): Reply =
        try {
            withTimeoutOrNull(ProtocolLimits.VISUAL_CHECK_DEADLINE_MS) {
                VisualChecks.reply(id, drawing.draw(wanted) { read(wanted) })
            } ?: VisualChecks.failure(id, ErrorCodes.TIMED_OUT)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            VisualChecks.failure(id)
        }
}
