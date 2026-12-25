package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private val behindReply = 5.seconds

/** Gives the bytes of [transfer] that come with the reply to [call], or fails with [missing]. */
internal suspend fun SessionClient.readPart(
    source: Connected,
    transfer: Long,
    call: SessionCall<Unit>,
    missing: String,
): SessionResult<ByteArray> = coroutineScope {
    val arrived = CompletableDeferred<ByteArray>()
    val listening =
        launch(start = CoroutineStart.UNDISPATCHED) {
            link.terminalOutput.collect { output ->
                if (output is TerminalOutput.Bytes && output.transfer == transfer)
                    arrived.complete(output.bytes)
            }
        }
    try {
        when (val reply = call(call, writeOn = source)) {
            is Failure -> reply
            is Success ->
                withTimeoutOrNull(behindReply) { arrived.await() }?.let(::Success)
                    ?: Failure(missing, replyLost = true)
        }
    } finally {
        listening.cancel()
    }
}
