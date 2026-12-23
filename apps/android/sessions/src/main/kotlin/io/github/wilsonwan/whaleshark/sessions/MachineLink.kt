package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.Upload
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.connection.serverText
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ForgeWrites
import io.github.wilsonwan.whaleshark.protocol.PortStream
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.SessionMethod
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

interface MachineLink {
    val state: StateFlow<MachineState>
    val directory: DirectoryStore
    val events: Flow<Event>
    val terminalOutput: Flow<TerminalOutput>
        get() = emptyFlow()

    suspend fun upload(connection: MachineState.Connected, upload: Upload): JsonObject

    /** Throws as [MachineConnection.openPort] does. */
    suspend fun openPort(
        connection: MachineState.Connected,
        session: String,
        port: Int,
    ): PortStream = throw NotConnectedException()

    suspend fun call(method: String, params: JsonObject): JsonObject

    suspend fun callOn(
        connection: MachineState.Connected,
        method: String,
        params: JsonObject,
    ): JsonObject {
        if (state.value !== connection) throw NotConnectedException()
        return call(method, params)
    }
}

class ConnectionLink(private val machine: MachineConnection) : MachineLink {
    override val state = machine.state
    override val directory = machine.directory
    override val events = machine.events
    override val terminalOutput = machine.terminalOutput

    override suspend fun upload(connection: MachineState.Connected, upload: Upload) =
        machine.upload(connection, upload)

    override suspend fun openPort(
        connection: MachineState.Connected,
        session: String,
        port: Int,
    ) = machine.openPort(connection, session, port)

    override suspend fun call(method: String, params: JsonObject) = machine.call(method, params)

    override suspend fun callOn(
        connection: MachineState.Connected,
        method: String,
        params: JsonObject,
    ) = machine.call(method, params, connection)
}

sealed interface SessionResult<out T> {
    data class Success<T>(val value: T) : SessionResult<T>

    data class Failure(
        val message: String,
        val code: String? = null,
        val replyLost: Boolean = false,
    ) : SessionResult<Nothing>
}

internal class SessionClient(val link: MachineLink, private val machine: () -> String) {
    val online
        get() = link.state.value as? MachineState.Connected

    fun disconnected() = SessionResult.Failure(cutMessage("Not connected to ${machine()}."))

    private fun unreadable() =
        SessionResult.Failure(
            cutMessage("The reply could not be read. Check before you try again."),
            replyLost = true,
        )

    private fun lost() =
        SessionResult.Failure(cutMessage("Lost the connection to ${machine()}."), replyLost = true)

    suspend fun <T> call(
        call: SessionCall<T>,
        waitForSlotOn: MachineState.Connected? = null,
        writeOn: MachineState.Connected? = null,
    ): SessionResult<T> =
        request(call.method, call.params) {
            when {
                writeOn != null -> link.callOn(writeOn, call.method.name, call.params)
                waitForSlotOn != null -> callWhenFree(call, waitForSlotOn)
                else -> link.call(call.method.name, call.params)
            }
        }

    suspend fun upload(connection: MachineState.Connected, upload: Upload) =
        request(SessionMethods.upload) { link.upload(connection, upload) }

    private suspend inline fun <T> request(
        method: SessionMethod<T>,
        params: JsonObject? = null,
        run: () -> JsonObject?,
    ): SessionResult<T> {
        if (online == null) return disconnected()
        return try {
            SessionResult.Success(method.result(run() ?: return disconnected()))
        } catch (_: NotConnectedException) {
            disconnected()
        } catch (_: ConnectionEndedException) {
            lost()
        } catch (e: CallException) {
            when (val failure = e.failure) {
                is CallFailure.Ended -> if (e.sent) lost() else disconnected()
                CallFailure.TooManyWaiting ->
                    SessionResult.Failure("Too many calls are waiting. Try again.")
                is CallFailure.Unreadable -> unreadable()
                is CallFailure.Server -> {
                    val error = failure.error
                    val message =
                        when {
                            method == SessionMethods.upload &&
                                error.code == ErrorCodes.TOO_MANY_UPLOADS ->
                                "Too many uploads at once. Try again when one finishes."
                            method == SessionMethods.upload &&
                                error.code == ErrorCodes.STORAGE_FULL ->
                                "The server has no room for this attachment."
                            method == SessionMethods.setTitleKey -> "Could not change the key."
                            method == SessionMethods.checkTitleApi &&
                                params?.get("key")?.jsonPrimitive?.contentOrNull?.let {
                                    it in error.message
                                } == true -> "Could not check the model API."
                            method in ForgeWrites.methods -> forgeMessage(error.message)
                            method != SessionMethods.answer ->
                                cutMessage(serverText(error.message)).replace('\n', ' ')
                            error.code == ErrorCodes.REQUEST_CLOSED ->
                                "This request was already answered or has ended."
                            else -> "The answer could not be sent."
                        }
                    SessionResult.Failure(message, error.code)
                }
            }
        }
    }

    private suspend fun callWhenFree(
        call: SessionCall<*>,
        source: MachineState.Connected,
    ): JsonObject? {
        while (online === source) {
            try {
                return link.call(call.method.name, call.params)
            } catch (e: CallException) {
                if (e.failure != CallFailure.TooManyWaiting) throw e
                delay(1000)
            }
        }
        return null
    }
}

internal fun forgeMessage(text: String) = buildString {
    var offset = 0
    var count = 0
    while (offset < text.length && count < 4000) {
        val cp = text.codePointAt(offset)
        offset += Character.charCount(cp)
        count++
        if (Character.isISOControl(cp) || cp in 0xd800..0xdfff) append('?') else appendCodePoint(cp)
    }
    if (offset < text.length) {
        delete(offsetByCodePoints(length, -1), length)
        append("…")
    }
}
