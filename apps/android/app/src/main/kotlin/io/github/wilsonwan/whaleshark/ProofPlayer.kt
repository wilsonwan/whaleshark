package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntSize
import io.github.wilsonwan.whaleshark.protocol.ProofSentence
import io.github.wilsonwan.whaleshark.protocol.ProofShows
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The moving picture of a video file, without a sound. Use it on the main thread. */
internal interface Film {
    /** Of the picture that shows now, or null until there is one. */
    val size: IntSize?

    val prepared: Boolean
    val duration: Long

    /** Whether the phone cannot play the file. */
    val broken: Boolean

    /** Where it is in milliseconds, or null while it does not move and after its end. */
    val at: Long?

    fun play()

    fun pause()

    /** Shows the picture of the moment [ms], and the last one for any later moment. */
    fun seek(ms: Long)

    /** What it shows now. */
    fun picture(): Bitmap?

    @Composable fun Show(modifier: Modifier)

    fun close()
}

private val tick = 40.milliseconds

/**
 * Moves the [film] and says its sentences in time. The next sentence waits for the one before it,
 * and the picture waits with it. Without a [narrator] nothing ever waits. Use it on the main
 * thread.
 */
@Stable
internal class ProofPlayer(
    private val video: ProofShows.Video,
    private val film: Film,
    private val scope: CoroutineScope,
    start: Long = 0,
    private val clock: TimeSource = TimeSource.Monotonic,
) {
    /** In milliseconds on the line of time. */
    var at by mutableLongStateOf(start)
        private set

    var playing by mutableStateOf(false)
        private set

    /** The sentence of the moment, or null before the first one. */
    val caption: ProofSentence?
        get() = video.sentences.lastOrNull { it.at <= at }

    /** Reads the sentences aloud, or null for captions alone. */
    var narrator: Narrator? = null
        set(value) {
            if (field === value) return
            field?.stop()
            saying?.cancel()
            saying = null
            field = value
        }

    private var saying: Job? = null
    private var moving: Job? = null

    /** The first sentence that did not begin. */
    private var next = video.sentences.indexOfFirst { it.at >= start }.orEnd()

    private fun Int.orEnd() = if (this < 0) video.sentences.size else this

    init {
        film.seek(start)
    }

    fun toggle() = if (playing) pause() else play()

    fun play() {
        if (playing) return
        if (at >= video.duration) seek(0)
        playing = true
        narrator?.resume()
        moving = scope.launch {
            move()
            playing = false
        }
    }

    fun pause() {
        moving?.cancel()
        moving = null
        playing = false
        film.pause()
        narrator?.pause()
    }

    fun seek(ms: Long) {
        val goesOn = playing
        pause()
        narrator?.stop()
        saying?.cancel()
        saying = null
        at = ms.coerceIn(0, video.duration)
        next = video.sentences.indexOfFirst { it.at >= at }.orEnd()
        film.seek(at)
        if (goesOn) play()
    }

    private suspend fun move() {
        while (true) {
            val due = video.sentences.getOrNull(next)
            if (due != null && due.at <= at) {
                begin(due)
                continue
            }
            if (at >= video.duration) break
            film.play()
            val began: TimeMark = clock.markNow()
            val from = at
            delay(tick)
            val now = film.at ?: (from + began.elapsedNow().inWholeMilliseconds)
            at = now.coerceIn(from, minOf(due?.at ?: video.duration, video.duration))
        }
        film.pause()
        saying?.join()
    }

    private suspend fun begin(sentence: ProofSentence) {
        val voice = narrator
        if (voice != null) {
            if (saying?.isActive == true || !voice.ready(sentence.text)) film.pause()
            saying?.join()
            voice.prepare(sentence.text)
        }
        next++
        if (voice == null || narrator !== voice) return
        val after = video.sentences.getOrNull(next)
        saying = scope.launch {
            voice.say(sentence.text)
            if (after != null) voice.prepare(after.text)
        }
    }

    fun close() {
        pause()
        saying?.cancel()
        narrator?.stop()
        film.close()
    }
}
