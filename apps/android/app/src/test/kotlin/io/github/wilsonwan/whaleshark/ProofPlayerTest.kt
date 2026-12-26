package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntSize
import io.github.wilsonwan.whaleshark.protocol.ProofSentence
import io.github.wilsonwan.whaleshark.protocol.ProofShows
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A film of [length] milliseconds that moves with the [clock]. */
internal class ScriptedFilm(
    private val clock: TimeSource,
    private val length: Long,
    private val still: () -> Bitmap? = { null },
) : Film {
    private var from = 0L
    private var began: TimeMark? = null
    var closed = false
        private set

    val moves
        get() = began != null

    override var prepared by mutableStateOf(true)
    override var duration by mutableStateOf(length)
    override val size = IntSize(100, 200)
    override var broken = false

    override val at: Long?
        get() {
            val now = from + (began?.elapsedNow()?.inWholeMilliseconds ?: 0)
            return now.takeIf { it < length }
        }

    override fun play() {
        if (began == null) began = clock.markNow()
    }

    override fun pause() {
        from = at ?: length
        began = null
    }

    override fun seek(ms: Long) {
        from = ms
        if (began != null) began = clock.markNow()
    }

    override fun picture() = still()

    @Composable override fun Show(modifier: Modifier) = Box(modifier)

    override fun close() {
        closed = true
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ProofPlayerTest {
    private val video =
        ProofShows.Video(
            100,
            200,
            10,
            5000,
            listOf(ProofSentence(0, "One."), ProofSentence(2000, "Two.")),
        )
    private val speakers = FakeSpeakers()
    private lateinit var film: ScriptedFilm

    /** Has one sound for each sentence. */
    private class Lines(var fails: Boolean = false) : Voice {
        override fun say(text: String) =
            object : Utterance {
                private var left = 1

                override suspend fun next(): Sound? {
                    if (fails) throw ReadingFailed("No voice.")
                    return if (left-- > 0) Sound(ShortArray(2), 24_000) else null
                }

                override suspend fun close() = Unit
            }
    }

    private fun TestScope.player(length: Long = 5000, start: Long = 0): ProofPlayer {
        film = ScriptedFilm(testScheduler.timeSource, length)
        return ProofPlayer(video, film, backgroundScope, start, testScheduler.timeSource)
    }

    private fun TestScope.pass(ms: Long) {
        advanceTimeBy(ms)
        testScheduler.runCurrent()
    }

    @Test
    fun withoutAVoiceTheCaptionsFollowThePicture() = runTest {
        val player = player()
        assertEquals("One.", player.caption?.text)
        player.play()
        pass(1900)
        assertEquals("One.", player.caption?.text)
        pass(200)
        assertEquals("Two.", player.caption?.text)
        pass(3000)
        assertEquals(5000, player.at)
        assertFalse(player.playing)
        player.toggle()
        pass(100)
        assertTrue(player.playing && player.at < 200)
    }

    @Test
    fun afterTheEndOfTheFileTheLineOfTimeGoesOn() = runTest {
        val player = player(length = 1000)
        player.play()
        pass(3000)
        assertTrue(player.playing)
        assertTrue("${player.at}", player.at in 2900..3000)
        pass(2200)
        assertEquals(5000, player.at)
        assertFalse(player.playing)
    }

    @Test
    fun thePictureWaitsUntilTheSentenceIsSaid() = runTest {
        val player = player()
        player.narrator = Narrator(Lines(), speakers, backgroundScope, 1.5)
        assertEquals(1.5, speakers.speed, 0.0)
        player.play()
        pass(4000)
        assertEquals(1, speakers.played.size)
        assertEquals(2000, player.at)
        assertFalse(film.moves)
        assertTrue(player.playing)
        speakers.next()
        pass(500)
        assertEquals(2, speakers.played.size)
        assertTrue(film.moves && player.at > 2300)
        pass(4000)
        assertEquals(5000, player.at)
        assertTrue(player.playing)
        speakers.next()
        pass(10)
        assertFalse(player.playing)
    }

    @Test
    fun aPauseHoldsPictureAndVoiceAndAPlaceDropsTheSentence() = runTest {
        val player = player()
        player.narrator = Narrator(Lines(), speakers, backgroundScope, 1.0)
        player.play()
        pass(500)
        player.pause()
        assertTrue(speakers.paused)
        assertFalse(film.moves)
        val held = player.at
        pass(1000)
        assertEquals(held, player.at)
        player.toggle()
        assertFalse(speakers.paused)
        player.seek(2000)
        pass(100)
        assertTrue("flush" in speakers.said)
        assertEquals(2, speakers.played.size)
        assertEquals("Two.", player.caption?.text)
    }

    @Test
    fun aVoiceThatFailsLeavesTheCaptions() = runTest {
        val player = player()
        val narrator = Narrator(Lines(fails = true), speakers, backgroundScope, 1.0)
        player.narrator = narrator
        assertNull(narrator.problem)
        player.play()
        pass(2100)
        assertEquals("No voice.", narrator.problem)
        assertEquals("Two.", player.caption?.text)
        assertTrue(film.moves)
        pass(3000)
        assertFalse(player.playing)
    }

    @Test
    fun turningTheVoiceOffLetsAPictureThatWaitsGoOn() = runTest {
        val player = player()
        player.narrator = Narrator(Lines(), speakers, backgroundScope, 1.0)
        player.play()
        pass(3000)
        assertEquals(2000, player.at)
        player.narrator = null
        pass(500)
        assertTrue("${player.at}", player.at > 2300)
        player.close()
        assertTrue(film.closed)
    }
}
