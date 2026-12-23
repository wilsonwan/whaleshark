package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.plus
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

private const val RATE = 1000

@OptIn(ExperimentalCoroutinesApi::class)
class ReadAloudPlayerTest {
    private val speakers = FakeSpeakers()
    private val target = ReadTarget("m", "s", "a1")
    private var speed = 1.0
    private var released = 0

    /** Says each text in two pieces, whose first sample is the number of the text. */
    private inner class Script(val texts: List<String>) : Voice {
        val made = mutableListOf<String>()
        val ended = mutableListOf<String>()
        var fails = 0

        override fun say(text: String) =
            object : Utterance {
                var at = 0

                override suspend fun next(): Sound? {
                    if (fails > 0 && fails-- > 0) throw ReadingFailed("No voice.")
                    if (at == 2) return null
                    made += "$text${at++}"
                    return sound(texts.indexOf(text))
                }

                override suspend fun close() {
                    ended += text
                }
            }
    }

    private fun sound(number: Int, ms: Int = 2000) =
        Sound(ShortArray(ms * RATE / 1000) { number.toShort() }, RATE)

    private fun TestScope.player(voice: Voice, texts: List<String>) =
        ReadAloudPlayer(
                backgroundScope + UnconfinedTestDispatcher(testScheduler),
                { speakers },
                speakers.turn,
            ) {
                speed
            }
            .also { it.read(target) { Prepared(texts, voice) { released++ } } }

    private val order
        get() = speakers.played.map { it.samples.first().toInt() }

    private val texts = listOf("a", "b", "c", "d")

    @Test
    fun everyParagraphIsReadInOrderAndThenItEnds() = runTest {
        val player = player(Script(texts), texts)
        assertEquals(4, player.parts)
        assertEquals(ReadingPhase.PLAYING, player.phase)
        speakers.next()
        repeat(3) { speakers.next() }
        assertEquals(2, player.part)
        repeat(4) { speakers.next() }
        assertEquals(listOf(0, 0, 1, 1, 2, 2, 3, 3), order)
        assertNull(player.phase)
        assertEquals(1, speakers.closed)
        assertEquals(1, released)
        assertFalse(speakers.turn.has)
    }

    @Test
    fun onlyAPieceAheadIsMade() = runTest {
        val voice = Script(texts)
        player(voice, texts)
        assertEquals(listOf("a0", "a1"), voice.made)
        speakers.next()
        assertEquals(listOf("a0", "a1", "b0"), voice.made)
    }

    @Test
    fun backGoesToTheStartOfTheParagraphAndThenToTheOneBefore() = runTest {
        val voice = Script(texts)
        val player = player(voice, texts)
        repeat(3) { speakers.next() }
        assertEquals(1, player.part)
        player.back()
        assertEquals(0, player.part)
        assertEquals(0, order.last())
        player.forward()
        repeat(3) { speakers.next() }
        assertEquals(2, player.part)
        assertEquals(2, order.last())
        val again = voice.made.filterNot { it.startsWith("c") }
        assertEquals(again.distinct(), again)
    }

    @Test
    fun backAfterAWhileStartsTheParagraphAgain() = runTest {
        val long =
            object : Voice {
                override fun say(text: String) =
                    object : Utterance {
                        var left = 3

                        override suspend fun next() =
                            if (left-- > 0) sound(texts.indexOf(text), 4000) else null
                    }
            }
        val player = player(long, texts)
        repeat(4) { speakers.next() }
        assertEquals(1, player.part)
        player.back()
        assertEquals(1, player.part)
        player.back()
        assertEquals(0, player.part)
    }

    @Test
    fun forwardPastTheLastParagraphEnds() = runTest {
        val player = player(Script(texts), texts)
        repeat(3) { player.forward() }
        assertEquals(3, player.part)
        player.forward()
        assertNull(player.phase)
    }

    @Test
    fun aSkippedParagraphIsNotMadeAnyFurther() = runTest {
        val voice = Script(texts)
        val player = player(voice, texts)
        player.forward()
        player.forward()
        assertTrue("a" in voice.ended)
    }

    @Test
    fun aCallPausesAndTheOtherAppsSoundOnlyForAWhile() = runTest {
        val player = player(Script(texts), texts)
        speakers.next()
        speakers.turn.taken()
        assertEquals(ReadingPhase.PAUSED, player.phase)
        assertTrue(speakers.paused)
        speakers.turn.back()
        assertEquals(ReadingPhase.PLAYING, player.phase)
        assertFalse(speakers.paused)
        player.pause()
        speakers.turn.taken()
        speakers.turn.back()
        assertEquals(ReadingPhase.PAUSED, player.phase)
        player.toggle()
        assertEquals(ReadingPhase.PLAYING, player.phase)
    }

    @Test
    fun pausingWhileAnotherAppHasTheSoundLastsAfterwards() = runTest {
        val player = player(Script(texts), texts)
        speakers.next()
        speakers.turn.taken()
        player.pause()
        speakers.turn.back()
        assertEquals(ReadingPhase.PAUSED, player.phase)
    }

    @Test
    fun withoutTheSoundItSaysSoAndCanTryAgain() = runTest {
        speakers.turn.given = false
        val player = player(Script(texts), texts)
        assertEquals(ReadingPhase.FAILED, player.phase)
        assertTrue(speakers.played.isEmpty())
        speakers.turn.given = true
        player.resume()
        speakers.next()
        assertEquals(ReadingPhase.PLAYING, player.phase)
    }

    @Test
    fun pausingBeforeItStartsHolds() = runTest {
        val ready = CompletableDeferred<Unit>()
        val player = player(Script(texts), texts)
        player.read(target) {
            ready.await()
            Prepared(texts, Script(texts))
        }
        assertEquals(ReadingPhase.STARTING, player.phase)
        player.toggle()
        ready.complete(Unit)
        assertEquals(ReadingPhase.PAUSED, player.phase)
        assertTrue(speakers.paused)
        player.toggle()
        assertEquals(ReadingPhase.PLAYING, player.phase)
        assertFalse(speakers.paused)
    }

    @Test
    fun aFailureKeepsThePlaceForAnotherTry() = runTest {
        val voice = Script(texts)
        val player = player(voice, texts)
        repeat(3) { speakers.next() }
        voice.fails = Int.MAX_VALUE
        repeat(2) { speakers.next() }
        assertEquals("No voice.", player.failure)
        assertTrue(player.canRetry)
        voice.fails = 0
        player.resume()
        assertNull(player.failure)
        assertEquals(player.part, order.last())
        assertTrue(speakers.turn.has)
    }

    @Test
    fun theSpeedChangesWithoutMakingAnythingAgain() = runTest {
        val voice = Script(texts)
        val player = player(voice, texts)
        val made = voice.made.toList()
        speed = 1.5
        player.speedChanged()
        assertEquals(1.5, speakers.speed, 0.0)
        assertEquals(made, voice.made)
    }

    @Test
    fun anotherMessageTakesThePlaceOfTheFirst() = runTest {
        val first = Script(texts)
        val player = player(first, texts)
        val other = target.copy(item = "a2")
        player.read(other) { Prepared(listOf("b"), Script(texts)) }
        assertEquals(other, player.target)
        assertEquals(1, released)
        assertEquals(1, player.parts)
        assertEquals(1, order.last())
    }

    @Test
    fun whatCannotBeReadSaysWhyAndHasNoSecondTry() = runTest {
        val player = player(Script(texts), texts)
        player.read(target) { throw ReadingFailed("There is nothing to read.") }
        assertEquals("There is nothing to read.", player.failure)
        assertFalse(player.canRetry)
        player.read(target) { null }
        assertNull(player.phase)
    }
}
