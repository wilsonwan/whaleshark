package io.github.wilsonwan.whaleshark.protocol

import java.io.IOException
import java.nio.ByteBuffer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Says that the server opens TCP connections to its own computer for a client. */
const val PORT_STREAMS = "portForwardStreams"
const val PORT_FAMILY = "portForwardFamily"

internal const val STREAM_CONTROL_KIND = 0x03
internal const val STREAM_DATA_KIND = 0x04

private const val NUMBER_LENGTH = 4
private const val OPENED = "ok"
private const val SHARED_BYTES =
    ProtocolLimits.MAX_STREAM_OUTPUT -
        ProtocolLimits.MAX_FORWARD_STREAMS * ProtocolLimits.RESERVED_STREAM_BYTES

/** The server's [code] for a port or a computer it did not connect to. */
class PortRefusedException(val code: String) : IOException("The port was refused: $code") {
    companion object {
        const val CONNECT_FAILED = "connect_failed"
        const val TIMED_OUT = "timed_out"
        const val FORWARDING_DISABLED = "forwarding_disabled"
        const val LIMIT_REACHED = "limit_reached"
        const val SESSION_ARCHIVED = "session_archived"
    }
}

/** The other side, or the connection, ended a stream before its end. */
class PortClosedException(val connectionEnded: Boolean = false) :
    IOException("The connection to the port was cut")

/** A TCP connection on the server's computer. One coroutine reads and one writes at a time. */
interface PortStream {
    /** The next bytes, or null at the end. More come only after the bytes before were taken. */
    suspend fun read(): ByteArray?

    /** Waits for the server to have room. */
    suspend fun write(bytes: ByteArray)

    /** Says that nothing more is written. Reading goes on. */
    suspend fun end()

    /** Lets go of the connection at once, unless both sides ended it. */
    fun close()
}

internal sealed interface StreamFrame {
    val stream: Long

    class Data(override val stream: Long, val bytes: ByteArray) : StreamFrame

    class Result(override val stream: Long, val code: String) : StreamFrame

    class Credit(override val stream: Long, val bytes: Int) : StreamFrame

    class End(override val stream: Long) : StreamFrame

    /** [told] is false for a control that this version cannot read, which also ends the stream. */
    class Reset(override val stream: Long, val told: Boolean = true) : StreamFrame
}

/** Null when the frame names no stream. */
internal fun readStreamFrame(kind: Int, body: ByteArray): StreamFrame? {
    if (kind == STREAM_DATA_KIND) {
        if (body.size !in NUMBER_LENGTH + 1..ProtocolLimits.MAX_STREAM_DATA_BODY) return null
        val stream = ByteBuffer.wrap(body).int.toUInt().toLong()
        return if (stream == 0L) null
        else StreamFrame.Data(stream, body.copyOfRange(NUMBER_LENGTH, body.size))
    }
    if (body.size > ProtocolLimits.MAX_STREAM_CONTROL_BODY) return null
    val fields =
        try {
            Fields(
                Json.parseToJsonElement(body.decodeToString(throwOnInvalidSequence = true))
                    as? JsonObject ?: return null,
                "stream",
            )
        } catch (_: SerializationException) {
            return null
        } catch (_: CharacterCodingException) {
            return null
        }
    val stream =
        try {
            fields.count("stream").takeIf { it in 1..MAX_TRANSFER } ?: return null
        } catch (_: JsonReadException) {
            return null
        }
    return try {
        when (fields.string("type")) {
            "result" -> StreamFrame.Result(stream, fields.string("code"))
            "credit" -> {
                val bytes = fields.count("bytes")
                if (bytes in 1..ProtocolLimits.COMPUTER_STREAM_WINDOW)
                    StreamFrame.Credit(stream, bytes.toInt())
                else StreamFrame.Reset(stream, told = false)
            }
            "end" -> StreamFrame.End(stream)
            "reset" -> StreamFrame.Reset(stream)
            else -> StreamFrame.Reset(stream, told = false)
        }
    } catch (_: JsonReadException) {
        StreamFrame.Reset(stream, told = false)
    }
}

/**
 * The streams of one connection. [send] queues a frame at once. [sendData] returns when its frame
 * was written, so that the other messages of the connection find their turn between two.
 */
class PortStreams(
    private val send: (ByteArray) -> Unit,
    private val sendData: suspend (ByteArray) -> Unit,
) {
    private val lock = Any()
    private val streams = mutableMapOf<Long, Stream>()
    private var last = 0L
    private var closed = false

    /** Another value each time a stream that waits to write may go on. */
    private val room = MutableStateFlow(0L)

    /**
     * Connects to [port] on the server's own computer, for [session]. Throws a
     * [PortRefusedException] when the server does not, and a [PortClosedException] when the
     * connection to the server ends first.
     */
    suspend fun open(session: String, port: Int, family: Int? = null): PortStream {
        require(port in 1..65535)
        require(family == null || family == 4 || family == 6)
        return open("open", isWide = false) {
            put("session", entityId(session))
            put("port", port)
            if (family != null) put("family", family)
        }
    }

    /**
     * Leads to the SSH server of [computer], for which this connection has to be one to its hub
     * that announced [Hub.REACH]. Throws as [open] does.
     */
    suspend fun openComputer(computer: String): PortStream =
        open("open-computer", isWide = true) { put("computer", computer) }

    private suspend fun open(
        type: String,
        isWide: Boolean,
        to: JsonObjectBuilder.() -> Unit,
    ): PortStream {
        val stream =
            synchronized(lock) {
                if (closed) throw PortClosedException(closed)
                if (!isWide && ports().size >= ProtocolLimits.MAX_FORWARD_STREAMS)
                    throw PortRefusedException(PortRefusedException.LIMIT_REACHED)
                Stream(++last, isWide).also {
                    streams[it.id] = it
                    control(type, it.id, to)
                }
            }
        try {
            val code = stream.opened.await()
            if (code != OPENED) throw PortRefusedException(code)
            return stream
        } catch (e: Throwable) {
            stream.close()
            throw e
        }
    }

    private fun ports() = streams.values.filterNot { it.isWide }

    private fun control(
        type: String,
        stream: Long,
        fields: JsonObjectBuilder.() -> Unit = {},
    ) {
        val body = buildJsonObject {
            put("type", type)
            put("stream", stream)
            fields()
        }
        send(encodeFrame(STREAM_CONTROL_KIND, body.toString().encodeToByteArray()))
    }

    internal fun receive(frame: StreamFrame) {
        synchronized(lock) {
            val stream = streams[frame.stream] ?: return
            if (!stream.take(frame)) stream.stop(tell = (frame as? StreamFrame.Reset)?.told != true)
        }
    }

    fun close() {
        synchronized(lock) {
            closed = true
            streams.values.toList().forEach { it.stop(tell = false) }
        }
    }

    /** What the stream may send now. The server cuts a stream that sends more. */
    private fun sendable(stream: Stream): Int {
        val frame = ProtocolLimits.MAX_STREAM_DATA_BODY - NUMBER_LENGTH
        val left = stream.window - stream.sent
        if (stream.isWide) return minOf(left, frame)
        val reserved = ProtocolLimits.RESERVED_STREAM_BYTES
        val shared = SHARED_BYTES - ports().sumOf { maxOf(0, it.sent - reserved) }
        return minOf(left, shared + maxOf(0, reserved - stream.sent), frame)
    }

    /** One that [isWide] leads to a computer. */
    private inner class Stream(val id: Long, val isWide: Boolean) : PortStream {
        val window =
            if (isWide) ProtocolLimits.COMPUTER_STREAM_WINDOW else ProtocolLimits.STREAM_WINDOW
        val opened = CompletableDeferred<String>()
        var sent = 0
        private var held = 0
        private var taken = 0
        private var ended = false
        private var endReceived = false
        private var stopped = false
        private val incoming = Channel<ByteArray>(Channel.UNLIMITED)

        private val isOpen
            get() = opened.isCompleted

        /** False when the stream cannot go on. */
        fun take(frame: StreamFrame): Boolean {
            when (frame) {
                is StreamFrame.Reset -> return false
                is StreamFrame.Result -> {
                    if (isOpen) return false
                    opened.complete(frame.code)
                    if (frame.code != OPENED) stop(tell = false)
                }
                is StreamFrame.Credit -> {
                    if (!isOpen || frame.bytes > sent) return false
                    sent -= frame.bytes
                    room.update { it + 1 }
                    finish()
                }
                is StreamFrame.End -> {
                    if (!isOpen || endReceived) return false
                    endReceived = true
                    incoming.close()
                    finish()
                }
                is StreamFrame.Data -> {
                    held += frame.bytes.size
                    if (!isOpen || endReceived || held > window) return false
                    incoming.trySend(frame.bytes)
                }
            }
            return true
        }

        fun stop(tell: Boolean) {
            if (stopped) return
            stopped = true
            streams.remove(id)
            if (tell && !closed) control("reset", id)
            opened.completeExceptionally(PortClosedException(closed))
            incoming.close(PortClosedException(closed))
            room.update { it + 1 }
        }

        private fun finish() {
            if (!ended || !endReceived || sent > 0 || held > 0) return
            stopped = true
            streams.remove(id)
        }

        override suspend fun read(): ByteArray? {
            synchronized(lock) {
                if (taken > 0 && !stopped && (taken == held || taken >= window / 4)) {
                    val bytes = taken
                    control("credit", id) { put("bytes", bytes) }
                    held -= taken
                    taken = 0
                    finish()
                }
            }
            val next = incoming.receiveCatching()
            next.exceptionOrNull()?.let { throw it }
            return next.getOrNull()?.also { synchronized(lock) { taken += it.size } }
        }

        override suspend fun write(bytes: ByteArray) {
            var at = 0
            while (at < bytes.size) {
                val seen = room.value
                val size =
                    synchronized(lock) {
                        if (stopped || ended) throw PortClosedException(closed)
                        minOf(sendable(this), bytes.size - at).coerceAtLeast(0).also { sent += it }
                    }
                if (size == 0) {
                    room.first { it != seen }
                    continue
                }
                val body = ByteBuffer.allocate(NUMBER_LENGTH + size).putInt(id.toInt())
                sendData(encodeFrame(STREAM_DATA_KIND, body.put(bytes, at, size).array()))
                at += size
            }
        }

        override suspend fun end() {
            synchronized(lock) {
                if (stopped || ended) return
                ended = true
                control("end", id)
                finish()
            }
        }

        override fun close() = synchronized(lock) { stop(tell = true) }
    }
}
