package io.github.wilsonwan.whaleshark.protocol

private val preambleBytes = "WHALESHARK\n".encodeToByteArray()

/** The 11 bytes each side sends first: `WHALESHARK` and a line feed. A new array on every read. */
val PREAMBLE: ByteArray
    get() = preambleBytes.copyOf()

/** The frame kind of a message: one JSON object as UTF-8 text. */
const val MESSAGE_KIND = 0x01

/** The frame kind of raw bytes: the number of their transfer in 4 bytes, then the bytes. */
const val DATA_KIND = 0x02

private const val HEADER_LENGTH = 4

internal const val BODY_BLOCK_LENGTH = 64 * 1024

sealed interface StreamError {
    data object NoPreamble : StreamError

    /** [length] is the frame length a header declared, below 1 or above [limit]. */
    data class FrameLength(val length: Long, val limit: Int) : StreamError
}

sealed interface DecodeResult {
    /** A frame of [MESSAGE_KIND]: its body, without the kind byte. */
    class Message(val body: ByteArray) : DecodeResult

    /** A frame of [DATA_KIND]: its body, without the kind byte. */
    class Data(val body: ByteArray) : DecodeResult

    /** A frame of a port stream: its body, without the kind byte. */
    class Stream(val kind: Int, val body: ByteArray) : DecodeResult

    data class Failure(val error: StreamError) : DecodeResult
}

/**
 * Decodes one side of a stream: the preamble, then frames. Frames of a kind other than
 * [MESSAGE_KIND], those of [DATA_KIND] unless [readsData] and those of port streams unless
 * [readsStreams] are skipped as their bytes arrive, without being held. Call [next] until it
 * returns null after every [push], so that at most one incomplete frame is held.
 *
 * A frame length below 1 or above [limit] fails as soon as its 4 bytes are read. After a failure,
 * [next] returns it again and nothing more is read.
 */
class FrameDecoder(limit: Int = ProtocolLimits.MAX_FRAME_LENGTH_BEFORE_HELLO) {
    /** The longest frame accepted, in bytes, checked as each length is read. */
    var limit: Int = limit

    var readsData = false

    var readsStreams = false

    private val pieces = ArrayDeque<ByteArray>()
    private var pieceOffset = 0
    private var preambleRead = 0
    private val header = ByteArray(HEADER_LENGTH)
    private var headerRead = 0
    private var frameLength = 0L
    private var kind = -1
    private var bodyRead = 0L
    private val blocks = ArrayList<ByteArray>()
    private var block: ByteArray? = null
    private var blockFilled = 0
    private var failure: DecodeResult.Failure? = null

    val allocatedBytes: Long
        get() = blocks.sumOf { it.size.toLong() } + (block?.size ?: 0)

    /** Bytes pushed that [next] has not read yet. */
    val unreadBytes: Long
        get() = pieces.sumOf { it.size.toLong() } - pieceOffset

    /** The array is read in place until [next] has read it. */
    fun push(bytes: ByteArray) {
        if (failure == null && bytes.isNotEmpty()) pieces.addLast(bytes)
    }

    /** The next frame that is read, a failure, or null until more bytes arrive. */
    fun next(): DecodeResult? {
        failure?.let {
            return it
        }
        while (pieces.isNotEmpty()) {
            val piece = pieces.first()
            if (pieceOffset == piece.size) {
                pieces.removeFirst()
                pieceOffset = 0
                continue
            }
            if (preambleRead < preambleBytes.size) {
                if (piece[pieceOffset] != preambleBytes[preambleRead]) {
                    return fail(StreamError.NoPreamble)
                }
                pieceOffset++
                preambleRead++
                continue
            }
            if (headerRead < HEADER_LENGTH) {
                val take = minOf(piece.size - pieceOffset, HEADER_LENGTH - headerRead)
                piece.copyInto(header, headerRead, pieceOffset, pieceOffset + take)
                pieceOffset += take
                headerRead += take
                if (headerRead < HEADER_LENGTH) continue
                frameLength =
                    header.fold(0L) { length, byte -> (length shl 8) or (byte.toLong() and 0xff) }
                if (frameLength < 1 || frameLength > limit) {
                    return fail(StreamError.FrameLength(frameLength, limit))
                }
                continue
            }
            if (kind < 0) {
                kind = piece[pieceOffset++].toInt() and 0xff
            } else if (read(kind)) {
                collectBody(piece)
            } else {
                val take = minOf((piece.size - pieceOffset).toLong(), frameLength - 1 - bodyRead)
                pieceOffset += take.toInt()
                bodyRead += take
            }
            if (bodyRead == frameLength - 1) {
                val body = joinBody()
                val ended = kind
                headerRead = 0
                kind = -1
                bodyRead = 0
                if (ended == MESSAGE_KIND) return DecodeResult.Message(body)
                if (ended == DATA_KIND && readsData) return DecodeResult.Data(body)
                if (read(ended)) return DecodeResult.Stream(ended, body)
            }
        }
        return null
    }

    private fun read(kind: Int) =
        when (kind) {
            MESSAGE_KIND -> true
            DATA_KIND -> readsData
            STREAM_CONTROL_KIND,
            STREAM_DATA_KIND -> readsStreams
            else -> false
        }

    private fun collectBody(piece: ByteArray) {
        val current =
            block
                ?: ByteArray(minOf(BODY_BLOCK_LENGTH.toLong(), frameLength - 1 - bodyRead).toInt())
                    .also {
                        block = it
                        blockFilled = 0
                    }
        val take = minOf(piece.size - pieceOffset, current.size - blockFilled)
        piece.copyInto(current, blockFilled, pieceOffset, pieceOffset + take)
        pieceOffset += take
        blockFilled += take
        bodyRead += take
        if (blockFilled == current.size) {
            blocks.add(current)
            block = null
        }
    }

    private fun joinBody(): ByteArray {
        val body =
            if (blocks.size == 1) blocks[0]
            else {
                val joined = ByteArray(bodyRead.toInt())
                var offset = 0
                for (part in blocks) {
                    part.copyInto(joined, offset)
                    offset += part.size
                }
                joined
            }
        blocks.clear()
        return body
    }

    private fun fail(error: StreamError): DecodeResult.Failure {
        pieces.clear()
        blocks.clear()
        block = null
        return DecodeResult.Failure(error).also { failure = it }
    }
}

/** Throws [IllegalArgumentException] for a frame over 16 MiB. */
fun encodeFrame(kind: Int, body: ByteArray): ByteArray {
    require(kind in 0..0xff) { "A frame kind is one byte, not $kind" }
    val length = 1L + body.size
    require(length <= ProtocolLimits.MAX_FRAME_LENGTH) {
        "A frame of $length bytes is over the limit of ${ProtocolLimits.MAX_FRAME_LENGTH} bytes"
    }
    val frame = ByteArray(HEADER_LENGTH + length.toInt())
    for (i in 0 until HEADER_LENGTH) {
        frame[i] = (length shr (8 * (HEADER_LENGTH - 1 - i))).toByte()
    }
    frame[HEADER_LENGTH] = kind.toByte()
    body.copyInto(frame, HEADER_LENGTH + 1)
    return frame
}
