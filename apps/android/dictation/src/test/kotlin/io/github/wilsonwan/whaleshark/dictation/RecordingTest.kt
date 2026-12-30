package io.github.wilsonwan.whaleshark.dictation

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DictationEvent.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class RecordingTest {
    private class Rig(private val scope: TestScope) : Microphone {
        val machine = FakeMachine(scope.backgroundScope).apply { features = listOf("dictation") }
        lateinit var recording: Recording
        lateinit var feed: (ShortArray) -> Boolean
        lateinit var fail: () -> Unit
        var released = 0
        var closed = 0
        var failure: String? = null
        var finishing: String? = null
        var last: ShortArray? = null
        val pieces = mutableListOf<String>()

        override fun start(chunk: (ShortArray) -> Boolean, failed: () -> Unit): AutoCloseable {
            feed = chunk
            fail = failed
            return AutoCloseable {
                released++
                last?.let { assertTrue(chunk(it)) }
            }
        }

        fun calls(method: String) =
            machine.calls.filter { it.method == "dictation.$method" }.map { it.params.jsonObject }

        fun run() = scope.testScheduler.runCurrent()

        suspend fun begin() {
            machine.connect()
            val actions =
                SessionActions(
                    machine,
                    { "test" },
                    scope.backgroundScope,
                    StandardTestDispatcher(scope.testScheduler),
                )
            recording =
                Recording(
                    scope.backgroundScope,
                    actions.dictation,
                    machine.state.value as Connected,
                    {},
                    {
                        finishing = it
                        failure = it
                    },
                    { if (it is Text) pieces.add(it.text) },
                    { message, _, _ ->
                        failure = message
                        closed++
                    },
                )
            recording.start(this, "project", "fake")
            run()
        }

        fun end(reason: String = "finished") {
            recording.receive(Ended("d", reason, null, null))
            run()
            assertEquals(0, recording.held)
            assertEquals(1, released)
            assertEquals(1, closed)
        }
    }

    @Test
    fun tenInFlightThenDrainInOrderAndWaitForEnd() = runTest {
        with(Rig(this)) {
            val gates = List(10) { machine.hold("dictation.audio") }
            begin()
            repeat(11) { assertTrue(feed(ShortArray(3200))) }
            run()
            assertEquals(10, calls("audio").size)
            assertEquals(11, recording.held)
            last = shortArrayOf(-32768, -1, 32767, 1)
            recording.stop()
            recording.stop()
            assertEquals(1, released)
            gates.last().complete(Unit)
            run()
            assertEquals(
                (0..11).toList(),
                calls("audio").map { it.getValue("seq").jsonPrimitive.int },
            )
            assertEquals(8536, calls("audio").first().getValue("pcm").jsonPrimitive.content.length)
            assertEquals(
                "AID///9/AQA=",
                calls("audio").last().getValue("pcm").jsonPrimitive.content,
            )
            assertEquals(9, recording.held)
            assertTrue(calls("finish").isEmpty())
            gates.forEach { it.complete(Unit) }
            run()
            assertEquals(1, calls("finish").size)
            assertEquals(0, closed)
            end()
        }
    }

    @Test
    fun backlogAtThirtySecondsBeforeAndAfterBegin() = runTest {
        for (early in listOf(true, false)) with(Rig(this)) {
            val begin = if (early) machine.hold("dictation.begin") else null
            val gates = List(10) { machine.hold("dictation.audio") }
            begin()
            if (!early) {
                repeat(10) { assertTrue(feed(ShortArray(3200))) }
                run()
            }
            repeat(149) { assertTrue(feed(ShortArray(3200))) }
            assertTrue(feed(ShortArray(3199)))
            run()
            assertEquals(0, released)
            assertFalse(feed(shortArrayOf(1)))
            assertFalse(feed(shortArrayOf(2)))
            run()
            assertEquals(1, released)
            assertEquals(TOO_SLOW, failure)
            assertEquals(if (early) 0 else 10, recording.held)
            begin?.complete(Unit)
            gates.forEach { it.complete(Unit) }
            run()
            assertEquals(if (early) 1 else 0, calls("cancel").size)
            assertEquals(if (early) 0 else 1, calls("finish").size)
            end()
            assertEquals(TOO_SLOW, failure)
        }
    }

    @Test
    fun earlyEventsAndLateBeginAreBoundToTheAttempt() = runTest {
        for (cancel in listOf(true, false)) with(Rig(this)) {
            val gate = machine.hold("dictation.begin")
            begin()
            assertTrue(feed(shortArrayOf(1)))
            recording.receive(Ended("other", "failed", "bad", null))
            recording.receive(Text("d", 0, "hello"))
            recording.receive(Ended("d", "finished", null, null))
            if (cancel) recording.cancel()
            gate.complete(Unit)
            run()
            assertTrue(calls("audio").isEmpty())
            assertEquals(if (cancel) 1 else 0, calls("cancel").size)
            assertEquals(if (cancel) emptyList() else listOf("hello"), pieces)
            end()
        }
    }

    @Test
    fun earlyEventsAreBoundedWhileBeginIsPending() = runTest {
        with(Rig(this)) {
            val gate = machine.hold("dictation.begin")
            begin()
            repeat(64) { recording.receive(Notice("d", "loading")) }
            assertEquals(0, closed)
            recording.receive(Notice("d", "extra"))
            repeat(65) { recording.receive(Notice("other", "noise")) }
            assertEquals(0, closed)
            gate.complete(Unit)
            run()
            assertEquals("Too many events before dictation started.", failure)
            assertEquals(1, released)
            assertEquals(0, recording.held)
            assertEquals(1, calls("cancel").size)
        }
    }

    @Test
    fun aDroppedFinalChunkCannotTriggerTheServersAutomaticFinish() = runTest {
        with(Rig(this)) {
            begin()
            val chunk = ShortArray(3200)
            repeat(2850) {
                assertTrue(feed(chunk))
                if (it % 50 == 49) run()
            }
            repeat(149) { assertTrue(feed(chunk)) }
            assertFalse(feed(chunk))
            run()
            assertEquals(TOO_SLOW, failure)
            assertEquals(1, calls("finish").size)
            assertEquals(2850, calls("audio").size)
            end()
        }
    }

    @Test
    fun refusedChunkAndRacingEndReleaseEverything() = runTest {
        for (code in listOf("audio_out_of_order", "failed", "early")) with(Rig(this)) {
            val gate = machine.hold("dictation.audio")
            machine.failNext("dictation.audio", code, "refused")
            begin()
            assertTrue(feed(shortArrayOf(1)))
            run()
            if (code == "early") end()
            gate.complete(Unit)
            run()
            assertEquals(if (code == "failed") 1 else 0, calls("cancel").size)
            assertEquals(if (code == "early") null else "refused", failure)
            end()
        }
    }

    @Test
    fun aMicrophoneThatIsTakenEndsTheDictationWithWhatWasSaidUntilThen() = runTest {
        for (early in listOf(true, false)) with(Rig(this)) {
            val gate = machine.hold(if (early) "dictation.begin" else "dictation.audio")
            begin()
            repeat(12) { assertTrue(feed(shortArrayOf(1))) }
            run()
            fail()
            run()
            assertEquals(MICROPHONE_UNAVAILABLE, finishing)
            assertEquals(1, released)
            assertEquals(0, closed)
            gate.complete(Unit)
            run()
            assertEquals(12, calls("audio").size)
            assertEquals(1, calls("finish").size)
            assertTrue(calls("cancel").isEmpty())
            recording.receive(Text("d", 0, "until then"))
            assertEquals(listOf("until then"), pieces)
            end()
        }
    }

    @Test
    fun deadlineCancelsHeldAudio() = runTest {
        with(Rig(this)) {
            val gate = machine.hold("dictation.audio")
            begin()
            repeat(12) { assertTrue(feed(shortArrayOf(1))) }
            run()
            recording.stop()
            kotlinx.coroutines.delay(69999)
            run()
            assertEquals(0, closed)
            kotlinx.coroutines.delay(1)
            run()
            assertEquals("Dictation did not finish in time.", failure)
            assertEquals(1, calls("cancel").size)
            assertEquals(0, recording.held)
            gate.complete(Unit)
            end()
        }
    }

    @Test
    fun lastSampleStartsServerFinish() = runTest {
        with(Rig(this)) {
            begin()
            val chunk = ShortArray(3200)
            repeat(2999) {
                assertTrue(feed(chunk))
                if (it % 50 == 0) run()
            }
            assertEquals(0, released)
            assertFalse(feed(chunk))
            assertFalse(feed(shortArrayOf(1)))
            run()
            assertEquals(3000, calls("audio").size)
            assertEquals(1, released)
            recording.stop()
            run()
            assertTrue(calls("finish").isEmpty())
            end("limit")
        }
    }

    @Test
    fun spacingAndRevisionsRebuildBothEdgesWithoutMovingTheSuffix() {
        val insertion = Insertion("aBCtail", 3, 1)
        assertNull(insertion.revise(0, "early"))
        assertEquals(Insertion.Edit("a hello tail", 7), insertion.insert("hello"))
        assertEquals(Insertion.Edit("a hello, tail", 8), insertion.insert(","))
        assertEquals("a hello, world tail", insertion.insert("world").text)
        assertEquals(Insertion.Edit("a!🐋, world tail", 11), insertion.revise(0, "!🐋"))
        assertNull(insertion.revise(0, "again"))
        assertEquals("a!🐋 and world tail", insertion.revise(1, "and")?.text)
        assertEquals("a b !", Insertion("a !", 2, 2).insert("b\n").text)
        assertEquals(" hi", Insertion("", 0, 0).insert(" hi").text)
    }

    @Test
    fun unrelatedEarlyEventsCannotCancelBegin() = runTest {
        for (same in listOf(true, false)) with(Rig(this)) {
            val gate = machine.hold("dictation.begin")
            begin()
            repeat(65) { recording.receive(Notice(if (same) "other" else "other-$it", "noise")) }
            repeat(63) { recording.receive(Notice("d", "loading")) }
            recording.receive(Text("d", 0, "mine"))
            gate.complete(Unit)
            run()
            assertEquals(0, closed)
            assertEquals(listOf("mine"), pieces)
            assertTrue(calls("cancel").isEmpty())
            end()
        }
    }

    @Test
    fun movingTheCursorAndEditingAnotherLineRebasesTheSpokenRange() {
        val words = Insertion("Fix teh header\nNext", 4, 7)
        words.edit("Fix the header\nNext", 7)
        words.select(14, 14)
        assertEquals("Fix the header on mobile\nNext", words.insert("on mobile").text)
        words.edit("First\nFix the header on mobile\nNext", 6)
        words.select(35, 31)
        assertEquals(
            Insertion.Edit("First\nFix the header on tablets\nNext", 36, 32),
            words.revise(0, "on tablets"),
        )
        assertEquals("First\nFix the header on tablets\nCheck", words.insert("Check").text)
        assertEquals("First\nFix the header\nNext", words.cancel().text)
    }

    @Test
    fun wordsEditedByHandStayWhileTheRestOfThePieceCanBeWithdrawn() {
        val words = Insertion("Keep", 4, 4)
        words.insert("the moblie layout")
        words.edit("Keep the mobile layout", 15)
        words.select(22, 22)
        assertNull(words.revise(0, "the phone layout"))
        assertEquals("Keep the mobile layout!", words.insert("!").text)
        assertEquals(Insertion.Edit("Keep mobile", 11), words.cancel())
    }

    @Test
    fun identicalPastedWordsAreDistinguishedAtTheLiveCaret() {
        val words = Insertion("", 0, 0)
        words.insert("hello")
        words.edit("hello hello", 6)
        words.select(0, 5)
        assertEquals(Insertion.Edit("hello world", 0, 5), words.revise(0, "world"))
        assertEquals("hello ", words.cancel().text)
    }

    @Test
    fun caretAndSelectionNeverSplitASurrogatePair() {
        assertEquals(Insertion.Edit("🐋 hi", 5), Insertion("🐋", 1, 1).insert("hi"))
        for ((start, end) in listOf(1 to 3, 3 to 1)) assertEquals(
            Insertion.Edit("🐋 hi 🐋", 5),
            Insertion("🐋x🐋", start, end).insert("hi"),
        )
    }

    @Test
    fun aStraddlingChunkSendsOnlyTheRemainingSamples() = runTest {
        with(Rig(this)) {
            begin()
            val chunk = ShortArray(3200)
            repeat(2999) {
                assertTrue(feed(chunk))
                if (it % 50 == 0) run()
            }
            assertTrue(feed(ShortArray(3199)))
            assertFalse(feed(shortArrayOf(1, 2)))
            run()
            assertEquals("AQA=", calls("audio").last().getValue("pcm").jsonPrimitive.content)
            assertTrue(calls("finish").isEmpty())
            end("limit")
        }
    }

    @Test
    fun refusedFinishReleasesAudioAndCancelsOnce() = runTest {
        with(Rig(this)) {
            begin()
            machine.failNext("dictation.finish", "bad", "refused")
            assertTrue(feed(shortArrayOf(1)))
            recording.stop()
            run()
            assertEquals("refused", failure)
            assertEquals(1, calls("cancel").size)
            assertEquals(0, recording.held)
            assertEquals(1, released)
            end()
        }
    }
}
