package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.plus

/** Plays sounds one after another, without a gap. */
internal interface SoundOutput {
    /** Returns once [sound] is on its way to the speaker, which may be a little before its end. */
    suspend fun play(sound: Sound)

    /** Returns once everything played was heard. */
    suspend fun finish()

    fun pause()

    fun resume()

    /** Drops what was not heard yet. */
    fun flush()

    fun speed(speed: Double)

    fun close()
}

/** The phone's sound, which one app has at a time. */
internal interface SoundTurn {
    /**
     * False when it is not to be had, as in a call. [taken] is called when another app takes it,
     * and [back] when it returns, if it may go on by itself then.
     */
    fun take(taken: () -> Unit, back: () -> Unit): Boolean

    fun leave()
}

/** A message being read. A sample has no session. */
internal data class ReadTarget(val machine: String, val session: String, val item: String)

/** What to read, and [release] for when it is over. */
internal class Prepared(val parts: List<String>, val voice: Voice, val release: () -> Unit = {})

internal enum class ReadingPhase(val words: String) {
    STARTING("Starting…"),
    PLAYING("Reading aloud"),
    PAUSED("Paused"),
    FAILED("Could not read aloud."),
}

internal const val NO_SOUND = "Another app or a call has the sound. Try again when it is over."

/** After this long in a paragraph, back goes to its start. */
private const val RESTART_AFTER_MS = 3_000L

/** Of what was heard, how much is kept for going back: about five minutes at 24 kHz. */
private const val MAX_KEPT_SAMPLES = 24_000 * 60 * 5

/** Reads one text at a time. Use it on the main thread, which [scope] runs on too. */
@Stable
internal class ReadAloudPlayer(
    private val scope: CoroutineScope,
    val output: () -> SoundOutput,
    val turn: SoundTurn,
    private val speed: () -> Double,
) {
    var dictating: () -> Boolean = { false }

    var target by mutableStateOf<ReadTarget?>(null)
        private set

    /** The paragraph being read, from 0. */
    var part by mutableIntStateOf(0)
        private set

    /** How many paragraphs there are, or 0 until that is known. */
    var parts by mutableIntStateOf(0)
        private set

    var missing by mutableStateOf<SpeechProblem?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    private var paused by mutableStateOf(false)
    private var sounding by mutableStateOf(false)

    /** Null while nothing is read. */
    val phase: ReadingPhase?
        get() =
            when {
                target == null -> null
                failure != null -> ReadingPhase.FAILED
                paused -> ReadingPhase.PAUSED
                sounding -> ReadingPhase.PLAYING
                else -> ReadingPhase.STARTING
            }

    /** Whether it is paused only for as long as another app has the sound. */
    private var yielded = false
    private var reading: Reading? = null
    private var preparing: Job? = null

    private inner class Reading(val prepared: Prepared) {
        val sound = output()
        private val making = scope + SupervisorJob(scope.coroutineContext.job)
        private val spoken = mutableMapOf<Int, SpokenPart>()
        private var playing: Job? = null
        private var heardMs = 0L

        fun from(first: Int) {
            playing?.cancel()
            sound.flush()
            sound.speed(speed())
            sounding = false
            playing = making.launch {
                try {
                    for (index in first until prepared.parts.size) play(index)
                    sound.finish()
                    stop()
                } catch (e: ReadingFailed) {
                    fail(e.message)
                }
            }
        }

        fun back() = from(if (heardMs > RESTART_AFTER_MS || part == 0) part else part - 1)

        fun forward() {
            if (part + 1 < prepared.parts.size) from(part + 1) else stop()
        }

        private suspend fun play(index: Int) {
            part = index
            heardMs = 0
            forget(index)
            var at = 0
            while (true) {
                val sound = part(index).piece(at++) ?: return
                makeAhead(index, at)
                sounding = true
                this.sound.play(sound)
                heardMs += sound.ms
            }
        }

        private fun part(index: Int) =
            spoken.getOrPut(index) { SpokenPart(prepared.parts[index], prepared.voice, making) }

        private fun makeAhead(index: Int, at: Int) {
            if (index !in prepared.parts.indices) return
            making.launch {
                try {
                    if (part(index).piece(at) == null) makeAhead(index + 1, 0)
                } catch (_: ReadingFailed) {}
            }
        }

        private fun forget(now: Int) {
            for (index in spoken.keys.filter { it !in now..now + 1 && !part(it).whole }) drop(index)
            while (spoken.values.sumOf { it.samples } > MAX_KEPT_SAMPLES) drop(
                spoken.keys.filter { it !in now..now + 1 }.maxByOrNull { kotlin.math.abs(it - now) }
                    ?: return
            )
        }

        private fun drop(index: Int) {
            spoken.remove(index)?.close(scope)
        }

        fun end() {
            playing?.cancel()
            for (index in spoken.keys.toList()) drop(index)
            making.cancel()
            sound.close()
            prepared.voice.close()
            prepared.release()
        }
    }

    /**
     * Reads what [prepare] gives, in place of what is read now. It gives null for nothing, and
     * throws [ReadingFailed].
     */
    fun read(target: ReadTarget, prepare: suspend () -> Prepared?) {
        stop()
        this.target = target
        preparing = scope.launch {
            try {
                val prepared = prepare() ?: return@launch stop()
                reading = Reading(prepared)
                parts = prepared.parts.size
                if (!takeTurn()) return@launch
                if (paused) reading?.sound?.pause()
                reading?.from(0)
            } catch (e: ReadingFailed) {
                missing = e.missing
                fail(e.message)
            }
        }
    }

    private fun takeTurn(): Boolean {
        yielded = false
        val taken =
            turn.take(
                {
                    val was = phase
                    pause()
                    yielded = was != ReadingPhase.PAUSED && paused
                },
                { if (yielded) resume() },
            )
        if (!taken) fail(NO_SOUND)
        return taken
    }

    private fun fail(message: String) {
        turn.leave()
        reading?.sound?.flush()
        failure = message
    }

    /** Whether the reading that failed can go on where it was. */
    val canRetry
        get() = failure != null && parts > 0

    fun pause() {
        yielded = false
        if (phase != ReadingPhase.PLAYING && phase != ReadingPhase.STARTING) return
        paused = true
        reading?.sound?.pause()
    }

    fun resume() {
        if (dictating()) return
        val reading = reading
        if (reading == null) paused = false
        else if (failure != null) {
            failure = null
            paused = false
            if (!takeTurn()) return
            reading.sound.resume()
            reading.from(part)
        } else if (paused && takeTurn()) {
            paused = false
            reading.sound.resume()
        }
    }

    fun toggle() = if (paused || failure != null) resume() else pause()

    /** Goes to the start of the paragraph, or from there to the one before. */
    fun back() = move { back() }

    /** Goes to the next paragraph, and after the last one ends. */
    fun forward() = move { forward() }

    private fun move(to: Reading.() -> Unit) {
        if (dictating()) return
        val reading = reading ?: return
        if (paused || failure != null) {
            failure = null
            if (!takeTurn()) return
            paused = false
            reading.sound.resume()
        }
        reading.to()
    }

    fun speedChanged() {
        reading?.sound?.speed(speed())
    }

    fun stop() {
        val ended = reading
        reading = null
        target = null
        missing = null
        failure = null
        paused = false
        sounding = false
        part = 0
        parts = 0
        turn.leave()
        ended?.end()
        preparing?.cancel()
        preparing = null
    }
}
