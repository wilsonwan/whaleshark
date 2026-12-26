package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.FolderCommand
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.TerminalSize
import io.github.wilsonwan.whaleshark.protocol.attachTerminal
import io.github.wilsonwan.whaleshark.protocol.closeTerminal
import io.github.wilsonwan.whaleshark.protocol.createTerminal
import io.github.wilsonwan.whaleshark.protocol.detachTerminal
import io.github.wilsonwan.whaleshark.protocol.listTerminals
import io.github.wilsonwan.whaleshark.protocol.readTerminalText
import io.github.wilsonwan.whaleshark.protocol.resizeTerminal
import io.github.wilsonwan.whaleshark.protocol.typeInTerminal
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

class TerminalCalls
internal constructor(private val client: SessionClient, private val worker: CoroutineDispatcher) {
    private val transfers = AtomicLong(ProtocolLimits.MAX_UPLOAD_TRANSFER.toLong())

    /** A number for [attach] that neither an upload nor another terminal has. */
    fun transfer() = transfers.incrementAndGet()

    private suspend fun <T> on(source: Connected, call: SessionCall<T>) =
        withContext(worker) { client.call(call, writeOn = source) }

    /** From then on [MachineLink.events] tells what changes, until the connection ends. */
    suspend fun list(source: Connected, session: String) =
        on(source, listTerminals(FileTarget.Session(session)))

    suspend fun create(
        source: Connected,
        session: String,
        size: TerminalSize,
        command: FolderCommand? = null,
    ) = on(source, createTerminal(FileTarget.Session(session), size, command))

    /** The snapshot and what is printed after it come over [MachineLink.terminalOutput]. */
    suspend fun attach(source: Connected, id: String, transfer: Long) =
        on(source, attachTerminal(id, transfer))

    suspend fun detach(source: Connected, transfer: Long) = on(source, detachTerminal(transfer))

    suspend fun type(source: Connected, id: String, text: String) =
        on(source, typeInTerminal(id, text))

    suspend fun read(source: Connected, session: String, id: String) =
        on(source, readTerminalText(FileTarget.Session(session), id))

    suspend fun resize(source: Connected, id: String, size: TerminalSize) =
        on(source, resizeTerminal(id, size))

    suspend fun close(source: Connected, id: String) = on(source, closeTerminal(id))
}
