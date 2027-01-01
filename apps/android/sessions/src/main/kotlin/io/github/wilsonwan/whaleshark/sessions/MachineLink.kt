package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.Upload
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.connection.serverText
import io.github.wilsonwan.whaleshark.protocol.AppErrors
import io.github.wilsonwan.whaleshark.protocol.AppOperation
import io.github.wilsonwan.whaleshark.protocol.AppRecord
import io.github.wilsonwan.whaleshark.protocol.AppWork
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ForgeWrites
import io.github.wilsonwan.whaleshark.protocol.GitWrites
import io.github.wilsonwan.whaleshark.protocol.PortStream
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.SessionMethod
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import io.github.wilsonwan.whaleshark.protocol.Traced
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

interface MachineLink {
    val state: StateFlow<MachineState>
    val directory: DirectoryStore
    val events: Flow<Event>
    /** What attached terminals print and attached devices show. */
    val terminalOutput: Flow<TerminalOutput>
        get() = emptyFlow()

    /** Sends [data] on an open transfer of [connection], or nothing when that is over. */
    fun sendData(connection: MachineState.Connected, transfer: Long, data: ByteArray) = Unit

    /** Null when nothing is measured. */
    val record: AppRecord?
        get() = null

    suspend fun upload(connection: MachineState.Connected, upload: Upload): JsonObject

    /** Throws as [MachineConnection.openPort] does. */
    suspend fun openPort(
        connection: MachineState.Connected,
        session: String,
        port: Int,
        family: Int?,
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
    override val record = machine.record

    override fun sendData(
        connection: MachineState.Connected,
        transfer: Long,
        data: ByteArray,
    ) = machine.sendData(connection, transfer, data)

    override suspend fun upload(connection: MachineState.Connected, upload: Upload) =
        machine.upload(connection, upload)

    override suspend fun openPort(
        connection: MachineState.Connected,
        session: String,
        port: Int,
        family: Int?,
    ) = machine.openPort(connection, session, port, family)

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

const val PAUSED_REFUSAL = "This project is paused. Resume it to go on."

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

    /** Null when the server takes no such measures. */
    fun measure(operation: AppOperation, session: String): AppWork? =
        if (AppRecord.FEATURE in online?.features.orEmpty())
            link.record?.start(operation, session = session)
        else null

    /** Is a part of [work] and ends it when it fails. The caller ends it after a success. */
    suspend fun <T> call(
        call: SessionCall<T>,
        waitForSlotOn: MachineState.Connected? = null,
        writeOn: MachineState.Connected? = null,
        work: AppWork? = null,
    ): SessionResult<T> =
        request(call.method, call.params) {
            partOf(work) {
                when {
                    writeOn != null -> link.callOn(writeOn, call.method.name, call.params)
                    waitForSlotOn != null -> callWhenFree(call, waitForSlotOn)
                    else -> link.call(call.method.name, call.params)
                }
            }
        }

    private suspend fun <T> partOf(work: AppWork?, run: suspend () -> T): T {
        if (work == null) return run()
        try {
            return withContext(Traced(work.id)) { run() }
        } catch (e: CancellationException) {
            work.cancel()
            throw e
        } catch (e: NotConnectedException) {
            work.end(AppErrors.CONNECTION_LOST)
            throw e
        } catch (e: ConnectionEndedException) {
            work.end(AppErrors.CONNECTION_LOST)
            throw e
        } catch (e: CallException) {
            work.end(
                when (val failure = e.failure) {
                    is CallFailure.Server -> failure.error.code
                    is CallFailure.Ended -> AppErrors.CONNECTION_LOST
                    CallFailure.TooManyWaiting,
                    is CallFailure.Unreadable -> AppErrors.APP_FAILED
                }
            )
            throw e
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
                            (method == SessionMethods.setProjectSecret ||
                                method == SessionMethods.setAgentSecret) &&
                                params?.get("value")?.jsonPrimitive?.contentOrNull?.let {
                                    it in error.message
                                } == true -> "The secret could not be saved."
                            method == SessionMethods.setTitleKey -> "Could not change the key."
                            method == SessionMethods.checkTitleApi &&
                                params?.get("key")?.jsonPrimitive?.contentOrNull?.let {
                                    it in error.message
                                } == true -> "Could not check the model API."
                            method == GitWrites.switchBranch &&
                                error.code == ErrorCodes.GIT_FAILED ->
                                serverText(error.message, ProtocolLimits.MAX_FRAME_LENGTH)
                            method in ForgeWrites.methods -> forgeMessage(error.message)
                            error.code == ErrorCodes.PROJECT_PAUSED -> PAUSED_REFUSAL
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
