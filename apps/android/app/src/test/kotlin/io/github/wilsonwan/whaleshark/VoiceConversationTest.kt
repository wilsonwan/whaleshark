package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.snapshots.Snapshot
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private fun tone(ms: Int, loud: Short) =
    ShortArray(16 * ms) { if (it % 2 == 0) loud else (-loud).toShort() }

class SpokenAnswerTest {
    @Test
    fun codeTablesLinksAndMarksAreNotRead() {
        val markdown =
            """
            ## Done
            I changed **two** files, see [the diff](https://example.test/diff).

            ```kotlin
            val hidden = true
            ```

            | a | b |
            |---|---|
            | 1 | 2 |

            - Run `pnpm test` again.
            """
                .trimIndent()
        assertEquals(
            "Done I changed two files, see the diff. Run pnpm test again.",
            spokenAnswer(markdown, firstPart = false),
        )
    }

    @Test
    fun onlyTheFirstPartIsReadWhenChosen() {
        val long = List(40) { "Sentence number $it is here." }.joinToString(" ")
        val first = spokenAnswer(long, firstPart = true)
        assertTrue(first.endsWith(REST_ON_SCREEN))
        assertTrue(first.length in FIRST_PART_LENGTH..FIRST_PART_LENGTH + 60)
        assertEquals("Short.", spokenAnswer("Short.", firstPart = true))
        assertEquals(long, spokenAnswer(long, firstPart = false))
    }
}

class VoiceActivityTest {
    @Test
    fun aPauseAfterSpeechEndsItAndSilenceAloneNever() {
        val activity = VoiceActivity(900)
        assertFalse(activity.feed(ShortArray(16 * 2000)))
        assertFalse(activity.feed(tone(100, 3000)))
        assertFalse(activity.speaking)
        assertFalse(activity.feed(tone(300, 3000)))
        assertTrue(activity.speaking)
        assertFalse(activity.feed(ShortArray(16 * 800)))
        assertTrue(activity.feed(ShortArray(16 * 200)))
        assertFalse(activity.speaking)
        assertFalse(activity.feed(ShortArray(16 * 3000)))
    }
}

class VoiceConversationTest {
    private class SilentSpeaker : Speaker {
        val said = mutableListOf<String>()
        var closed = false

        override suspend fun say(text: String): Boolean {
            said += text
            return true
        }

        override fun stop() = Unit

        override fun close() {
            closed = true
        }
    }

    @Test
    fun whatIsSaidIsSentAfterAPauseAndEndingReleasesEverything() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        val machine =
            MachineSessions(
                fake,
                "desk",
                backgroundScope,
                MutableStateFlow(null),
                ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler)),
                clock = testScheduler.timeSource,
            )
        fun run() {
            repeat(3) {
                Snapshot.sendApplyNotifications()
                testScheduler.runCurrent()
            }
        }
        fake.features = listOf("dictation")
        fake.capabilities("files", "steer")
        fake.connect()
        machine.selected.value = "s"
        run()
        val composer = checkNotNull(machine.composer)
        val mic = TestMicrophone()
        val speaker = SilentSpeaker()
        val conversation =
            VoiceConversation(
                composer,
                checkNotNull(machine.connection),
                mic,
                speaker,
                { 600 },
                { false },
            )
        composer.conversation = conversation
        conversation.start()
        run()
        assertEquals(TalkPhase.LISTENING, conversation.phase)
        assertEquals(1, mic.starts)
        assertTrue(mic.samples(ShortArray(16 * 400)))
        assertTrue(mic.samples(tone(400, 4000)))
        run()
        assertTrue(conversation.level > 0f)
        fake.piece("hello there")
        run()
        assertTrue(mic.samples(ShortArray(16 * 700)))
        run()
        assertEquals(TalkPhase.WRITING, conversation.phase)
        assertEquals(1, mic.releases)
        fake.ended()
        run()
        assertEquals(
            "hello there",
            fake.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
        assertEquals(TalkPhase.WORKING, conversation.phase)
        conversation.end()
        run()
        assertNull(composer.conversation)
        assertTrue(speaker.closed)
        assertNull(conversation.note)
    }
}

class ConversationSettingsTest {
    @Test
    fun onlyOfferedPausesAreKept() {
        val voice = VoiceSettings()
        assertEquals(DEFAULT_PAUSE_MS, voice.pauseMs)
        voice.choosePause(5)
        assertEquals(DEFAULT_PAUSE_MS, voice.pauseMs)
        voice.choosePause(1200)
        assertEquals(1200, voice.pauseMs)
        voice.chooseFirstPart(true)
        assertTrue(voice.firstPart)
    }
}
