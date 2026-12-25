package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.openBuild
import io.github.wilsonwan.whaleshark.protocol.readBuild
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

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
            val transfer = transfer()
            client.readPart(
                source,
                transfer,
                readBuild(build, offset, length, transfer),
                "The build could not be read.",
            )
        }
}
