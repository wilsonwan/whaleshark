package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import io.github.wilsonwan.whaleshark.protocol.openBuild
import io.github.wilsonwan.whaleshark.protocol.readBuild
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private val behindReply = 5.seconds

class BuildCalls
internal constructor(
    private val client: SessionClient,
    private val worker: CoroutineDispatcher,
    private val transfer: () -> Long,
) {
    /** Without [device] the server chooses one. Gives the id of the device. */
    suspend fun open(source: Connected, build: String, device: String?) =
        withContext(worker) { client.call(openBuild(build, device), writeOn = source) }

    /** Gives fewer than [length] bytes only at the end of the file. */
    suspend fun read(
        source: Connected,
        build: String,
        offset: Long,
        length: Int,
    ): SessionResult<ByteArray> =
        withContext(worker) {
            coroutineScope {
                val transfer = transfer()
                val arrived = CompletableDeferred<ByteArray>()
                val listening =
                    launch(start = CoroutineStart.UNDISPATCHED) {
                        client.link.terminalOutput.collect { output ->
                            if (output is TerminalOutput.Bytes && output.transfer == transfer)
                                arrived.complete(output.bytes)
                        }
                    }
                try {
                    val call = readBuild(build, offset, length, transfer)
                    when (val reply = client.call(call, writeOn = source)) {
                        is Failure -> reply
                        is Success ->
                            withTimeoutOrNull(behindReply) { arrived.await() }?.let(::Success)
                                ?: Failure("The build could not be read.", replyLost = true)
                    }
                } finally {
                    listening.cancel()
                }
            }
        }
}
