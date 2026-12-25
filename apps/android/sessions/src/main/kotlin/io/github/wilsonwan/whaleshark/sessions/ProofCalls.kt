package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.readProofVideo
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

class ProofCalls
internal constructor(
    private val client: SessionClient,
    private val worker: CoroutineDispatcher,
    private val transfer: () -> Long,
) {
    /** Gives fewer than [length] bytes only at the end of the file. */
    suspend fun video(
        source: Connected,
        session: String,
        item: String,
        offset: Long,
        length: Int,
    ): SessionResult<ByteArray> =
        withContext(worker) {
            val transfer = transfer()
            client.readPart(
                source,
                transfer,
                readProofVideo(session, item, offset, length, transfer),
                "The video could not be read.",
            )
        }
}
