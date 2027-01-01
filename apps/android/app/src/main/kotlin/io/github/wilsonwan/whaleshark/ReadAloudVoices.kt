package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.ReadPiece
import io.github.wilsonwan.whaleshark.protocol.ReadingVoice
import io.github.wilsonwan.whaleshark.protocol.StartedReading
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** Mono samples, [rate] of them a second. */
internal class Sound(val samples: ShortArray, val rate: Int) {
    val ms
        get() = samples.size * 1000L / rate
}

internal class ReadingFailed(override val message: String, val missing: SpeechProblem? = null) :
    Exception(message)

/** Speaks texts at the speed the voice has by itself. */
internal interface Voice {
    fun say(text: String): Utterance

    fun close() = Unit
}

/** One text being spoken, piece by piece. */
internal interface Utterance {
    /**
     * The next piece, or null after the last. Throws [ReadingFailed], after which it may be called
     * again to try once more.
     */
    suspend fun next(): Sound?

    /** Called once, and never while [next] runs. */
    suspend fun close() = Unit
}

/** How many texts a server speaks at once for one connection. */
private const val MAX_READINGS = 2

/** How long a lost connection may take to come back. */
private const val RECONNECT_MS = 20_000L
private const val MAX_STARTS = 3

/** A voice that a computer makes, with its model or through a cloud service. */
internal class ServerVoice(
    private val machine: MachineSessions,
    private val voice: ReadingVoice,
) : Voice {
    private val calls = machine.actions.readAloud
    private val free = Semaphore(MAX_READINGS)

    private class Reading(val on: MachineState.Connected, val of: String, val it: StartedReading)

    override fun say(text: String): Utterance =
        object : Utterance {
            private var rest = text
            private var reading: Reading? = null
            private var holds = false

            override suspend fun next(): Sound? {
                var starts = 0
                while (rest.isNotBlank()) {
                    val on = connected()
                    val current =
                        reading?.takeIf { it.on === on } ?: begin(on, ++starts) ?: continue
                    when (val reply = calls.next(on, current.it.reading)) {
                        is SessionResult.Success ->
                            heard(current, reply.value)?.let {
                                return it
                            }
                        is SessionResult.Failure -> {
                            reading = null
                            val gone = reply.code == ErrorCodes.NOT_FOUND || lost(on, reply)
                            if (!gone) throw ReadingFailed(reply.message.dictationMessage())
                        }
                    }
                }
                letGo()
                return null
            }

            private suspend fun begin(on: MachineState.Connected, count: Int): Reading? {
                if (!holds) {
                    free.acquire()
                    holds = true
                }
                val of = rest
                val reply =
                    withContext(NonCancellable) {
                        calls.start(on, of, voice).also {
                            reading =
                                (it as? SessionResult.Success)?.let { Reading(on, of, it.value) }
                        }
                    }
                if (reply is SessionResult.Failure && (count >= MAX_STARTS || !lost(on, reply)))
                    throw ReadingFailed(reply.message.dictationMessage())
                return reading
            }

            private suspend fun heard(from: Reading, piece: ReadPiece): Sound? {
                val place = from.it.pieces.getOrNull(piece.piece)
                rest = if (piece.last || place == null) "" else from.of.drop(place.end).trimStart()
                if (rest.isBlank()) letGo()
                return if (piece.audio.isEmpty()) null
                else withContext(Dispatchers.Default) { sound(piece.audio) }
            }

            private fun letGo() {
                reading = null
                if (holds) free.release()
                holds = false
            }

            override suspend fun close() {
                reading?.let { calls.stop(it.on, it.it.reading) }
                letGo()
            }
        }

    private fun lost(on: MachineState.Connected, reply: SessionResult.Failure) =
        reply.code == null && machine.link.state.value !== on

    private suspend fun connected(): MachineState.Connected =
        withTimeoutOrNull(RECONNECT_MS) {
            machine.link.state.filterIsInstance<MachineState.Connected>().first()
        } ?: throw ReadingFailed("Lost the connection to ${machine.name}.".dictationMessage())
}

private fun sound(audio: String): Sound {
    val bytes = ByteBuffer.wrap(Base64.getDecoder().decode(audio)).order(ByteOrder.LITTLE_ENDIAN)
    val samples = ShortArray(bytes.remaining() / 2)
    bytes.asShortBuffer().get(samples)
    return Sound(samples, ProtocolLimits.READ_ALOUD_SAMPLE_RATE)
}

/**
 * The sound of one part of a text, kept so that hearing it again needs no voice. Use it on one
 * thread. A piece asked for goes on being made when nobody waits for it any more.
 */
internal class SpokenPart(
    text: String,
    private val voice: Voice,
    private val scope: CoroutineScope,
) {
    private val requests =
        if (text.length <= ProtocolLimits.MAX_READ_ALOUD_TEXT_LENGTH) listOf(text)
        else
            speechParts(text, ProtocolLimits.MAX_READ_ALOUD_TEXT_LENGTH) { window ->
                if (window.last().isHighSurrogate()) window.length - 1 else window.length
            }
    private var request = 0
    private val pieces = mutableListOf<Sound>()
    private var utterance: Utterance? = null
    private var making: Deferred<Unit>? = null
    private var closed = false

    /** Whether all of it was made. */
    var whole = false
        private set

    val samples
        get() = pieces.sumOf { it.samples.size }

    /** The piece at [index], or null after the last. Throws [ReadingFailed]. */
    suspend fun piece(index: Int): Sound? {
        while (pieces.size <= index && !whole) {
            val job = making?.takeIf { it.isActive } ?: scope.async { make() }.also { making = it }
            job.await()
        }
        return pieces.getOrNull(index)
    }

    private suspend fun make() {
        val from = utterance ?: voice.say(requests[request]).also { utterance = it }
        val next = from.next()
        if (next != null) pieces += next
        else {
            request++
            whole = request == requests.size
            utterance = null
            from.close()
        }
    }

    /** Ends the voice's work on it, in [after]. */
    fun close(after: CoroutineScope) {
        if (closed) return
        closed = true
        after.launch {
            making?.cancelAndJoin()
            utterance?.close()
        }
    }
}
