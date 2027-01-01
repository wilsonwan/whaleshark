package io.github.wilsonwan.whaleshark.protocol

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

const val CANCEL_UPLOAD = "cancel-upload"

const val MAX_WAITING_CALLS = 256

const val MAX_BYE_MESSAGE_LENGTH = 500

sealed interface ConnectionState {
    data object AwaitingHello : ConnectionState

    /** [features] are those both hellos announced. */
    data class Open(val serverHello: Hello, val features: List<String>) : ConnectionState

    data class Ended(val end: ConnectionEnd) : ConnectionState
}

sealed interface ConnectionEnd {
    data class Incompatible(val serverHello: Hello) : ConnectionEnd

    /** The server sent `bye`. [message] is cut to [MAX_BYE_MESSAGE_LENGTH] code points. */
    data class Bye(val reason: String, val message: String) : ConnectionEnd

    /** This side sent `bye` with `protocol_error`. */
    data class ProtocolError(val problem: String) : ConnectionEnd

    /** Nothing was sent. */
    data object NoPreamble : ConnectionEnd

    data object Closed : ConnectionEnd
}

sealed interface CallFailure {
    /** The server replied with an error, whose code may be one this version does not know. */
    data class Server(val error: ReplyError) : CallFailure

    data class Ended(val end: ConnectionEnd) : CallFailure

    /** [MAX_WAITING_CALLS] calls were already waiting. Nothing was sent. */
    data object TooManyWaiting : CallFailure

    /** The reply came but this version cannot read it. The connection stays open. */
    data class Unreadable(val method: String, val problem: String) : CallFailure
}

class CallException(val failure: CallFailure, val sent: Boolean = true) :
    Exception(failure.toString())

sealed interface KnownEvent {
    data class NotificationSent(val sent: SentNotification) : KnownEvent

    data class SetupChanged(val run: SetupRun) : KnownEvent

    data class ModelsChanged(val agent: String) : KnownEvent

    data class SetupStepped(val event: SetupStepEvent) : KnownEvent

    data class SetupOutput(val output: SetupOutputEvent) : KnownEvent

    data class GitHubSignIn(val event: SignInEvent) : KnownEvent

    data class TimelineChanged(val change: TimelineChange) : KnownEvent

    data class DirectoryChanged(val change: DirectoryChange) : KnownEvent

    data class ClonesChanged(val clones: List<Clone>) : KnownEvent

    data class TerminalsChanged(val change: TerminalChange) : KnownEvent

    data class DevicesChanged(val change: DeviceChange) : KnownEvent

    data class TerminalPageRequested(val page: TerminalPage) : KnownEvent

    data class TerminalRedrawn(val snapshot: TerminalOutput.Snapshot) : KnownEvent

    /** A known event named [name] could not be read at [path] and was left out. */
    data class LeftOut(val name: String, val path: String) : KnownEvent
}

/**
 * The name of the event that message listeners receive in place of a known event that could not be
 * read. Its data holds the event's `name` and the `path` of the field that failed, never content.
 */
const val LEFT_OUT_EVENT = "client.leftOut"

internal typealias OutsideLock = () -> Unit

private val eventReaders: Map<String, (Fields) -> KnownEvent> =
    dictationReaders +
        readAloudReaders +
        terminalReaders +
        deviceReaders +
        mapOf<String, (Fields) -> KnownEvent>(
            "notifications.sent" to
                { data ->
                    KnownEvent.NotificationSent(readSentNotification(data.json))
                },
            "agents.setupChanged" to { KnownEvent.SetupChanged(readSetupChange(it.json)) },
            "agents.modelsChanged" to { KnownEvent.ModelsChanged(readModelsChange(it.json)) },
            "agents.setupStep" to { KnownEvent.SetupStepped(readSetupStep(it.json)) },
            "agents.setupOutput" to { KnownEvent.SetupOutput(readSetupOutput(it.json)) },
            CLONES_CHANGED to { KnownEvent.ClonesChanged(readClonesEvent(it.json)) },
            SIGN_IN_CHANGED to { KnownEvent.GitHubSignIn(readSignInEvent(it.json)) },
            "timeline.changed" to
                { data ->
                    KnownEvent.TimelineChanged(readTimelineChange(data.json))
                },
            "directory.changed" to
                { data ->
                    KnownEvent.DirectoryChanged(readDirectoryChange(data))
                },
        )

/**
 * It holds no timer: a caller that wants a time limit closes the connection when it runs out.
 *
 * [write] is called in stream order while the connection's lock is held, so it must not block on
 * the peer or call back into the connection. [receive], [streamClosed] and [close] may run on
 * another thread than the calls; [receive] is called by one thread at a time.
 */
class ClientConnection(
    private val write: (ByteArray) -> Unit,
    appVersion: String,
    features: List<String> = emptyList(),
    /** Hears the frames of its streams once both hellos announced [PORT_STREAMS]. */
    private val ports: PortStreams? = null,
) {
    private val lock = Any()
    private val hello =
        Hello(PROTOCOL_MAJOR.toLong(), features.toList(), AppInfo(ANDROID_APP_NAME, appVersion))
    private var decoder: FrameDecoder? = FrameDecoder()

    private class Pending(
        val method: String,
        val secret: Boolean,
        val continuation: CancellableContinuation<JsonObject>,
    )

    private val waiting = HashMap<Long, Pending>()
    private val listeners = mutableListOf<(KnownEvent) -> Unit>()
    private val eventMessageListeners = mutableListOf<(Event) -> Unit>()
    private val outputListeners = mutableListOf<(TerminalOutput) -> Unit>()
    private val requestListeners = mutableListOf<(Request) -> Unit>()
    private val mutableState = MutableStateFlow<ConnectionState>(ConnectionState.AwaitingHello)
    private var opened = false
    private var nextId = 0L

    val state: StateFlow<ConnectionState> = mutableState.asStateFlow()

    fun open() {
        synchronized(lock) {
            check(!opened) { "The connection is already open" }
            opened = true
            write(PREAMBLE)
            write(encodeMessage(hello))
        }
    }

    /** Called inside [receive] for each known event, in stream order. */
    fun addEventListener(listener: (KnownEvent) -> Unit) {
        synchronized(lock) { listeners.add(listener) }
    }

    /**
     * Called inside [receive] for every `event` message, known or not, in stream order and after
     * the listeners of known events have seen it. An invalid known event ends the connection and is
     * not delivered.
     */
    fun addEventMessageListener(listener: (Event) -> Unit) {
        synchronized(lock) { eventMessageListeners.add(listener) }
    }

    /**
     * Called inside [receive] for every request of the server, in stream order. The method, its
     * params and the order of the ids are not checked. Without a listener nothing answers.
     */
    fun addRequestListener(listener: (Request) -> Unit) {
        synchronized(lock) { requestListeners.add(listener) }
    }

    /**
     * Called inside [receive] for the output of attached terminals and devices, in stream order
     * with the events and the replies. Without a listener the data frames are skipped; with one, a
     * data frame that is not valid ends the connection.
     */
    fun addOutputListener(listener: (TerminalOutput) -> Unit) {
        synchronized(lock) {
            outputListeners.add(listener)
            decoder?.readsData = true
        }
    }

    /** Answers a request of the server. Nothing is sent once the connection has ended. */
    fun reply(reply: Reply) {
        synchronized(lock) {
            if (mutableState.value is ConnectionState.Open) write(encodeMessage(reply))
        }
    }

    /**
     * Sends [data] on a transfer that a method opened, after what was sent before. Nothing is sent
     * once the connection has ended.
     */
    fun sendData(transfer: Long, data: ByteArray) {
        synchronized(lock) {
            if (mutableState.value is ConnectionState.Open) write(encodeDataFrame(transfer, data))
        }
    }

    fun cancelUpload(transfer: Int) {
        synchronized(lock) {
            val open = mutableState.value as? ConnectionState.Open ?: return
            if (CANCEL_UPLOAD !in open.features) return
            val params = JsonObject(mapOf("transfer" to JsonPrimitive(transfer)))
            write(encodeMessage(Request(nextId++, "attachments.cancelUpload", params)))
        }
    }

    /**
     * Sends a request with the next id, from 0, and returns the reply's `result`. Throws a
     * [CallException] with the reply's error, when the connection ends first, or at once when
     * [MAX_WAITING_CALLS] calls already wait. Cancelling drops the waiting call; its reply is
     * ignored. The request carries the trace of a [Traced] in the caller's context.
     */
    suspend fun call(
        method: String,
        params: JsonObject = JsonObject(emptyMap()),
        enqueue: (ByteArray) -> Unit = write,
    ): JsonObject = suspendCancellableCoroutine { continuation ->
        val sent =
            synchronized(lock) {
                check(opened) { "Open the connection before calling" }
                val end = (mutableState.value as? ConnectionState.Ended)?.end
                when {
                    end != null -> CallFailure.Ended(end)
                    waiting.size >= MAX_WAITING_CALLS -> CallFailure.TooManyWaiting
                    else -> {
                        val id = nextId++
                        val trace = continuation.context[Traced]?.trace
                        val request = Request(id, method, params, trace)
                        enqueue(encodeMessage(request))
                        waiting[id] = Pending(method, request.secret, continuation)
                        id
                    }
                }
            }
        when (sent) {
            is CallFailure -> continuation.resumeWithException(CallException(sent, sent = false))
            is Long ->
                continuation.invokeOnCancellation {
                    synchronized(lock) { waiting.remove(sent) }
                }
        }
    }

    suspend fun ping() {
        call("ping")
    }

    suspend fun subscribeDirectory(cursor: Cursor?): DirectorySubscribeResult =
        readResult(
            "directory.subscribe",
            call("directory.subscribe", directorySubscribeParams(cursor)),
        ) {
            readDirectorySubscribeResult(it)
        }

    private fun <T> readResult(method: String, result: JsonObject, read: (Fields) -> T): T =
        try {
            read(Fields(result, "result"))
        } catch (e: JsonReadException) {
            throw CallException(CallFailure.Unreadable(method, e.message.orEmpty()))
        }

    fun receive(bytes: ByteArray) {
        synchronized(lock) { decoder?.push(bytes) }
        while (true) {
            val effect = synchronized(lock) { if (ended()) null else readNext() } ?: return
            effect()
        }
    }

    /** Every waiting call fails. */
    fun streamClosed() = finish(ConnectionEnd.Closed)

    /** Every waiting call fails. */
    fun close() = finish(ConnectionEnd.Closed)

    internal fun protocolError(problem: String): ConnectionEnd {
        synchronized(lock) { protocolErrorLocked(problem) }()
        return (mutableState.value as ConnectionState.Ended).end
    }

    internal val heldBytes: Long
        get() = synchronized(lock) { decoder?.let { it.unreadBytes + it.allocatedBytes } ?: 0 }

    private fun ended() = mutableState.value is ConnectionState.Ended

    private fun readNext(): OutsideLock? {
        while (true) {
            return when (val result = decoder?.next()) {
                null -> null
                is DecodeResult.Failure ->
                    when (val error = result.error) {
                        StreamError.NoPreamble -> end(ConnectionEnd.NoPreamble)
                        is StreamError.FrameLength ->
                            protocolErrorLocked(
                                if (error.length == 0L) "a frame has a length of 0"
                                else
                                    "a frame of ${error.length} bytes is over the limit of ${error.limit} bytes"
                            )
                    }
                is DecodeResult.Data -> {
                    val output =
                        readOutputBytes(result.body)
                            ?: return protocolErrorLocked("a data frame is invalid")
                    terminalOutput(output)
                }
                is DecodeResult.Stream -> {
                    val frame =
                        readStreamFrame(result.kind, result.body)
                            ?: return protocolErrorLocked("a stream frame is invalid");
                    { ports?.receive(frame) }
                }
                is DecodeResult.Message ->
                    when (val parsed = parseMessage(result.body)) {
                        is ParsedMessage.UnknownType -> continue
                        is ParsedMessage.Invalid -> protocolErrorLocked(parsed.problem)
                        is ParsedMessage.Known -> handle(parsed.message) ?: continue
                    }
            }
        }
    }

    private fun terminalOutput(output: TerminalOutput): OutsideLock {
        val listeners = outputListeners.toList()
        return { listeners.forEach { it(output) } }
    }

    private fun handle(message: Message): OutsideLock? {
        val state = mutableState.value
        if (message is Bye) {
            val serverHello = (state as? ConnectionState.Open)?.serverHello
            return end(
                if (message.reason == ByeReasons.INCOMPATIBLE && serverHello != null) {
                    ConnectionEnd.Incompatible(serverHello)
                } else {
                    ConnectionEnd.Bye(
                        message.reason,
                        cutToCodePoints(message.message, MAX_BYE_MESSAGE_LENGTH),
                    )
                }
            )
        }
        if (state !is ConnectionState.Open) {
            if (message !is Hello) {
                return protocolErrorLocked(
                    "a ${typeName(message)} message came before the server's hello"
                )
            }
            if (!compatible(message)) {
                write(
                    encodeMessage(
                        Bye(
                            ByeReasons.INCOMPATIBLE,
                            "This client speaks protocol $PROTOCOL_MAJOR, and the server speaks protocol ${message.protocol}",
                        )
                    )
                )
                return end(ConnectionEnd.Incompatible(message))
            }
            decoder?.limit = ProtocolLimits.MAX_FRAME_LENGTH
            val features = featuresInUse(hello.features, message.features)
            decoder?.readsStreams = ports != null && PORT_STREAMS in features
            mutableState.value = ConnectionState.Open(message, features)
            return null
        }
        return when (message) {
            is Hello -> protocolErrorLocked("the server sent a second hello")
            is Request -> {
                val listeners = requestListeners.toList()
                return { listeners.forEach { it(message) } }
            }
            is Reply -> {
                val pending = waiting.remove(message.id) ?: return null
                val continuation = pending.continuation
                when (message) {
                    is Reply.Success -> {
                        val unreadable =
                            try {
                                SessionMethods.readers[pending.method]?.result(message.result)
                                null
                            } catch (e: JsonReadException) {
                                CallFailure.Unreadable(pending.method, e.message.orEmpty())
                            }
                        if (unreadable != null)
                            { ->
                                continuation.resumeWithException(CallException(unreadable))
                            }
                        else
                            { ->
                                continuation.resume(message.result)
                            }
                    }
                    is Reply.Failure -> { ->
                        continuation.resumeWithException(
                            CallException(
                                CallFailure.Server(
                                    when {
                                        pending.secret -> message.error.forSecret(pending.method)
                                        pending.method in McpMethods.withSecret ->
                                            message.error.copy(
                                                message = "The computer did not take it."
                                            )
                                        else -> message.error
                                    }
                                )
                            )
                        )
                    }
                }
            }
            is Event -> {
                val known =
                    eventReaders[message.name]?.let { read ->
                        try {
                            read(Fields(message.data, "data"))
                        } catch (e: JsonReadException) {
                            return leftOut(message.name, e.path)
                        }
                    }
                val listeners = listeners.toList()
                val messageListeners = eventMessageListeners.toList()
                val redraw =
                    (known as? KnownEvent.TerminalRedrawn)?.let { terminalOutput(it.snapshot) }
                return {
                    redraw?.invoke()
                    if (known != null) listeners.forEach { it(known) }
                    messageListeners.forEach { it(message) }
                }
            }
            is Bye -> null
        }
    }

    private fun leftOut(name: String, path: String): OutsideLock {
        val listeners = listeners.toList()
        val messageListeners = eventMessageListeners.toList()
        val marker =
            Event(
                LEFT_OUT_EVENT,
                JsonObject(mapOf("name" to JsonPrimitive(name), "path" to JsonPrimitive(path))),
            )
        val redraw =
            if (name == TERMINAL_RESYNC) terminalOutput(TerminalOutput.Unreadable) else null
        return {
            redraw?.invoke()
            listeners.forEach { it(KnownEvent.LeftOut(name, path)) }
            messageListeners.forEach { it(marker) }
        }
    }

    private fun protocolErrorLocked(problem: String): OutsideLock {
        if (!ended()) {
            write(
                encodeMessage(
                    Bye(ByeReasons.PROTOCOL_ERROR, "The client could not read the server: $problem")
                )
            )
        }
        return end(ConnectionEnd.ProtocolError(problem))
    }

    private fun finish(end: ConnectionEnd) {
        synchronized(lock) { end(end) }()
    }

    private fun end(end: ConnectionEnd): OutsideLock {
        if (ended()) return {}
        mutableState.value = ConnectionState.Ended(end)
        decoder = null
        val failed = waiting.values.toList()
        waiting.clear()
        return {
            ports?.close()
            failed.forEach {
                it.continuation.resumeWithException(CallException(CallFailure.Ended(end)))
            }
        }
    }
}

private fun typeName(message: Message) =
    when (message) {
        is Hello -> "hello"
        is Request -> "request"
        is Reply -> "reply"
        is Event -> "event"
        is Bye -> "bye"
    }

private fun cutToCodePoints(text: String, max: Int): String =
    if (text.codePointCount(0, text.length) <= max) text
    else text.substring(0, text.offsetByCodePoints(0, max))

private fun ReplyError.forSecret(method: String): ReplyError {
    val safe =
        when (code) {
            ErrorCodes.REQUEST_CLOSED,
            ErrorCodes.NOT_FOUND,
            ErrorCodes.INVALID_PARAMS -> code
            else -> ErrorCodes.INTERNAL
        }
    return ReplyError(
        safe,
        when (method) {
            "agents.acp" -> "Could not add the agent. Check the command and variables."
            "projects.setSecret" -> "Could not update the saved secret."
            "sessions.sendWithSecrets" -> "Could not send the protected message."
            else -> "The answer could not be sent."
        },
    )
}
