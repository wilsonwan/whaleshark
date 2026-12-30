package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.snapshots.Snapshot
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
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
    fun theFirstPartStopsBetweenParagraphsWithoutPunctuation() = runTest {
        val paragraphs = List(8) { "Paragraph $it " + "word ".repeat(15).trim() }
        val answer = paragraphs.joinToString("\n\n")
        assertEquals(
            paragraphs.take(4).joinToString(" ") + " " + REST_ON_SCREEN,
            spokenAnswer(answer, firstPart = true),
        )
        assertEquals(paragraphs.joinToString(" "), spokenAnswer(answer, firstPart = false))
    }

    @Test
    fun theFirstPartStopsBeforeAListAfterALongParagraph() = runTest {
        val paragraph = "word ".repeat(65) + "Try:"
        for (gap in listOf("\n\n", "\n")) {
            val answer = "$paragraph$gap- Check the build"
            assertEquals("$paragraph $REST_ON_SCREEN", spokenAnswer(answer, firstPart = true))
            assertEquals("$paragraph Check the build", spokenAnswer(answer, firstPart = false))
        }
    }

    @Test
    fun theFirstPartStopsBetweenConsecutiveListItems() = runTest {
        val item = "word ".repeat(65) + "Try:"
        val answer = "1. $item\n2. Check the build"
        assertEquals("$item $REST_ON_SCREEN", spokenAnswer(answer, firstPart = true))
        assertEquals("$item Check the build", spokenAnswer(answer, firstPart = false))
    }

    @Test
    fun skippingATableKeepsTheParagraphBreakBeforeIt() = runTest {
        val paragraph = "word ".repeat(65) + "Try:"
        val answer = "$paragraph\n\n| Task |\n| --- |\n| Test |\n\nCheck the build"
        assertEquals("$paragraph $REST_ON_SCREEN", spokenAnswer(answer, firstPart = true))
        assertEquals("$paragraph Check the build", spokenAnswer(answer, firstPart = false))
    }

    @Test
    fun theFirstPartFinishesAWordWhenTheSentenceIsTooLong() = runTest {
        val answer = "word ".repeat(100).trim()
        assertEquals("word ".repeat(61) + REST_ON_SCREEN, spokenAnswer(answer, true))
    }

    @Test
    fun theFirstPartBoundsASingleLongWord() = runTest {
        val word = "x".repeat(1000)
        assertEquals(word.take(FIRST_PART_LENGTH) + " " + REST_ON_SCREEN, spokenAnswer(word, true))
    }

    @Test
    fun codeTablesLinksAndMarksAreNotRead() = runTest {
        val markdown =
            """
            ## Done
            I changed **two** files, see [the diff](https://example.test/diff).

                This indented sentence must stay silent.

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
    fun inlineCodeSkipsAddressesAndKeepsNegativeNumbers() = runTest {
        val answer = "Open `https://example.com/report` and retry with `-5`."
        assertEquals("Open and retry with -5.", spokenAnswer(answer, firstPart = false))
    }

    @Test
    fun inlineCodeKeepsComparisonSigns() = runTest {
        val answer = "Retry when `count <= 5` or `count >= 10`."
        assertEquals(
            "Retry when count <= 5 or count >= 10.",
            spokenAnswer(answer, firstPart = false),
        )
    }

    @Test
    fun onlyTheFirstPartIsReadWhenChosen() = runTest {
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

class SpeechGateTest {
    @Test
    fun aQuietRoomPassesNothingAndSpeechPassesWithHalfASecondBefore() {
        val gate = SpeechGate(600)
        repeat(100) { assertEquals(emptyList<ShortArray>(), gate.feed(ShortArray(320))) }
        val passed = gate.feed(tone(400, 4000))
        assertTrue(passed.isNotEmpty())
        assertTrue(passed.sumOf { it.size } <= 16_000 / 2 + 16 * 400)
        assertEquals(1, gate.feed(ShortArray(320)).size)
    }
}

class SpeechPartsTest {
    @Test
    fun longTextIsSplitAtSentencesWithinTheLimit() {
        val text = "One two three. Four five six. Seven eight nine."
        val parts = speechParts(text, 20)
        assertTrue(parts.all { it.length <= 20 })
        assertEquals(text.replace(" ", ""), parts.joinToString("").replace(" ", ""))
        assertEquals(listOf("short"), speechParts("short", 20))
        assertTrue(speechParts("x".repeat(45), 20).all { it.length <= 20 })
    }
}

internal class SilentSpeaker(var speaks: Boolean = true) : Speaker {
    val said = mutableListOf<String>()
    var closed = false

    override suspend fun ready() = speaks

    override suspend fun say(text: String): Boolean {
        said += text
        return true
    }

    override fun stop() = Unit

    override fun close() {
        closed = true
    }
}

class VoiceConversationTest {
    private class Talk(
        val fake: FakeMachine,
        val machine: MachineSessions,
        val composer: ComposerState,
        val mic: TestMicrophone,
        val speaker: SilentSpeaker,
        val conversation: VoiceConversation,
        val run: () -> Unit,
    )

    private suspend fun TestScope.talk(start: Boolean = true, setUp: () -> Unit = {}): Talk {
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
        val run = {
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
                setUp,
            )
        composer.conversation = conversation
        if (start) {
            conversation.start()
            run()
        }
        return Talk(fake, machine, composer, mic, speaker, conversation, run)
    }

    @Test
    fun theDictationSwitchDoesNotStopVoiceConversations() = runTest {
        val t = talk(start = false)
        t.machine.dictation.enable(false)
        t.conversation.start()
        t.run()
        assertEquals(TalkPhase.LISTENING, t.conversation.phase)
        assertEquals(1, t.mic.starts)
        t.machine.dictation.enable(true)
        t.machine.dictation.enable(false)
        t.run()
        assertEquals(0, t.mic.releases)
        t.conversation.end()
        t.run()
        assertEquals(1, t.mic.releases)
    }

    @Test
    fun whatIsSaidIsSentAfterAPauseAndEndingReleasesEverything() = runTest {
        val t = talk()
        val (fake, conversation, mic) = Triple(t.fake, t.conversation, t.mic)
        assertEquals(TalkPhase.LISTENING, conversation.phase)
        assertEquals(1, mic.starts)
        assertTrue(mic.samples(ShortArray(16 * 400)))
        assertTrue(mic.samples(tone(400, 4000)))
        t.run()
        assertTrue(conversation.level > 0f)
        fake.piece("hello there")
        t.run()
        assertTrue(mic.samples(ShortArray(16 * 700)))
        t.run()
        assertEquals(TalkPhase.WRITING, conversation.phase)
        assertEquals(1, mic.releases)
        fake.ended()
        t.run()
        assertEquals(
            "hello there",
            fake.params("sessions.send").single().getValue("text").jsonPrimitive.content,
        )
        assertEquals(TalkPhase.WORKING, conversation.phase)
        assertEquals(1, t.composer.spokenSent)
        conversation.end()
        t.run()
        assertNull(t.composer.conversation)
        assertTrue(t.speaker.closed)
        assertNull(conversation.note)
    }

    @Test
    fun leavingTheScreenThrowsTheRecordingAwayAndSaysWhy() = runTest {
        val t = talk()
        assertTrue(t.mic.samples(tone(400, 4000)))
        t.fake.piece("half a sen")
        t.run()
        t.machine.dictation.leave(t.composer)
        t.run()
        t.fake.ended()
        t.run()
        assertNull(t.composer.conversation)
        assertEquals(LEFT_LINE, t.conversation.note)
        assertEquals(LEFT_LINE, t.composer.failure)
        assertTrue(t.fake.params("sessions.send").isEmpty())
        assertEquals(1, t.mic.releases)
    }

    @Test
    fun endingBeforeTheMicrophoneOpensKeepsItClosed() = runTest {
        val t = talk(start = false)
        t.conversation.start()
        t.conversation.end()
        t.run()
        assertEquals(0, t.mic.starts)
        assertNull(t.machine.dictation.current(t.composer))
    }

    @Test
    fun cancellingTheDictationEndsTheConversationWithoutSending() = runTest {
        val t = talk()
        assertTrue(t.mic.samples(tone(400, 4000)))
        t.run()
        t.machine.dictation.cancel(t.composer)
        t.run()
        t.fake.ended()
        t.run()
        assertNull(t.composer.conversation)
        assertTrue(t.fake.params("sessions.send").isEmpty())
    }

    @Test
    fun textInTheBoxIsNeverSentWithSpeech() = runTest {
        val t = talk(start = false)
        t.composer.draft = Draft(text = "typed")
        t.conversation.start()
        t.run()
        assertEquals(0, t.mic.starts)
        assertEquals(TYPED_LINE, t.conversation.note)
        assertNull(t.composer.conversation)
    }

    @Test
    fun listeningPausesWhatIsReadAloudAlsoOnAComputerThatCameLater() = runTest {
        val t = talk(start = false)
        val machines = MutableStateFlow<List<Machine>?>(null)
        val speakers = FakeSpeakers()
        val player = ReadAloudPlayer(backgroundScope, { speakers }, speakers.turn) { 1.0 }
        ReadAloud(
            ReadAloudSettings(),
            machines,
            player,
            { {} },
            { error("No phone voice") },
            backgroundScope,
        )
        t.run()
        val entry = MachineEntry("desk", "desk", "sam", listOf(Address("desk.example", 22)))
        machines.value =
            listOf(Machine(entry, "desk", null, MutableStateFlow(null), t.machine, null, null))
        val voice =
            object : Voice {
                override fun say(text: String) =
                    object : Utterance {
                        override suspend fun next() = Sound(ShortArray(1000), 1000)

                        override suspend fun close() = Unit
                    }
            }
        player.read(ReadTarget("desk", "s", "a1")) { Prepared(listOf("Hello.", "Next."), voice) }
        t.run()
        assertEquals(ReadingPhase.PLAYING, player.phase)
        t.conversation.start()
        t.run()
        assertEquals(ReadingPhase.PAUSED, player.phase)
        player.resume()
        player.forward()
        t.run()
        assertEquals(ReadingPhase.PAUSED, player.phase)
        assertTrue(speakers.paused)
        assertEquals(0, player.part)
        player.back()
        t.run()
        assertEquals(1, speakers.played.size)
        t.conversation.end()
        t.run()
        t.fake.ended()
        t.run()
        assertEquals(ReadingPhase.PAUSED, player.phase)
        player.resume()
        assertEquals(ReadingPhase.PLAYING, player.phase)
        assertFalse(speakers.paused)
    }

    @Test
    fun aRequestIsAnnouncedAndLeftToTaps() = runTest {
        val t = talk(start = false)
        t.fake.play("s", Turn.APPROVAL)
        t.run()
        t.conversation.start()
        t.run()
        assertEquals(TalkPhase.WORKING, t.conversation.phase)
        assertEquals(listOf(REQUEST_LINE), t.speaker.said)
        assertEquals(0, t.mic.starts)
        assertTrue(t.fake.params("sessions.answer").isEmpty())
    }

    @Test
    fun theAnswerIsReadWhenTheTurnEndsAndThenItListensAgain() = runTest {
        val t = talk()
        t.speak("run the tests")
        t.fake.write("s", "All green.")
        t.run()
        assertEquals(emptyList<String>(), t.speaker.said)
        t.fake.play("s", Turn.TOOL)
        t.run()
        assertEquals(listOf("All green."), t.speaker.said)
        kotlinx.coroutines.delay(1_000)
        t.run()
        assertEquals(TalkPhase.LISTENING, t.conversation.phase)
        assertEquals(2, t.mic.starts)
    }

    @Test
    fun anAnswerFinishedBeforeTheSendReplyIsReadOnceWithoutWaiting() = runTest {
        val t = talk()
        t.fake.write("s", "Earlier answer.")
        t.fake.play("s", Turn.TOOL)
        t.run()
        val reply = t.fake.hold("sessions.send")
        t.speak("run the tests")
        t.fake.write("s", "All green.")
        t.fake.play("s", Turn.TOOL)
        t.run()
        assertTrue(t.speaker.said.isEmpty())
        reply.complete(Unit)
        t.run()
        kotlinx.coroutines.delay(1_000)
        t.run()
        assertEquals(listOf("All green."), t.speaker.said)
        assertEquals(TalkPhase.LISTENING, t.conversation.phase)
        assertEquals(2, t.mic.starts)
    }

    @Test
    fun aTurnThatFailedBeforeTheSendReplyIsAnnounced() = runTest {
        val t = talk()
        t.fake.script(Turn.FAILURE)
        t.speak("run the tests")
        kotlinx.coroutines.delay(3_000)
        t.run()
        assertEquals(listOf(FAILED_LINE), t.speaker.said)
    }

    @Test
    fun endingWhileTheLastSamplesAreQueuedCancelsTheStop() = runTest {
        val t = talk()
        assertTrue(t.mic.samples(ShortArray(16 * 400)))
        assertTrue(t.mic.samples(tone(400, 4000)))
        assertTrue(t.mic.samples(ShortArray(16 * 700)))
        t.conversation.end()
        t.run()
        assertEquals(TalkPhase.LISTENING, t.conversation.phase)
    }

    @Test
    fun endingDuringWorkSilencesLaterAnnouncements() = runTest {
        val t = talk()
        t.speak("run the tests")
        assertEquals(TalkPhase.WORKING, t.conversation.phase)
        t.conversation.end()
        kotlinx.coroutines.delay(5_000)
        t.fake.play("s", Turn.APPROVAL)
        t.run()
        assertEquals(emptyList<String>(), t.speaker.said)
    }

    @Test
    fun aRequestInTheMiddleOfTheTurnIsAnnounced() = runTest {
        val t = talk()
        t.speak("run the tests")
        t.fake.play("s", Turn.APPROVAL)
        t.run()
        assertEquals(listOf(REQUEST_LINE), t.speaker.said)
        assertEquals(TalkPhase.WORKING, t.conversation.phase)
    }

    @Test
    fun aLostConnectionEndsTheConversationWithAReason() = runTest {
        val t = talk(start = false)
        t.fake.play("s", Turn.APPROVAL)
        t.run()
        t.conversation.start()
        t.run()
        t.fake.drop()
        t.run()
        assertNull(t.composer.conversation)
        assertEquals(LOST_LINE, t.conversation.note)
    }

    @Test
    fun whatTheAgentWroteBeforeTheConnectionWasLostIsNotReadAsItsAnswer() = runTest {
        val t = talk()
        t.speak("run the tests")
        t.fake.write("s", "I will run them now.")
        t.run()
        t.fake.drop()
        t.run()
        assertEquals(emptyList<String>(), t.speaker.said)
        assertNull(t.composer.conversation)
        assertEquals(LOST_LINE, t.conversation.note)
    }

    @Test
    fun aMissingModelEndsTheConversationAtOnce() = runTest {
        val t = talk(start = false)
        t.fake.dictation.state =
            t.fake.dictation.state.changed {
                put(
                    "models",
                    JsonArray(
                        getModels(t).map {
                            it.jsonObject.changed {
                                putJsonObject("download") {
                                    put("state", "absent")
                                    put("received", 0)
                                    put("total", 1234)
                                }
                            }
                        }
                    ),
                )
            }
        t.conversation.start()
        t.run()
        assertNull(t.composer.conversation)
        assertNull(t.machine.dictation.firstTalk)
        assertEquals("The speech model is missing on desk.", t.composer.failure)
    }

    private fun getModels(t: Talk) = t.fake.dictation.state.getValue("models").jsonArray

    @Test
    fun aCloudServiceThatIsNotSetUpOpensItsSettings() = runTest {
        var opened = 0
        val t = talk(start = false, setUp = { opened++ })
        t.fake.failNext("dictation.begin", "cloud_key_missing", "no key")
        t.conversation.start()
        t.run()
        assertNull(t.composer.conversation)
        assertEquals(1, opened)
    }

    /** A conversation in the form for a new session, and its form. */
    private suspend fun TestScope.form(
        inSight: () -> Boolean = { true }
    ): Pair<Talk, NewSessionState> {
        val t = talk(start = false)
        t.composer.conversation = null
        val form = t.machine.newSession
        form.open(null)
        t.run()
        val connection = checkNotNull(t.machine.connection)
        val conversation =
            VoiceConversation(
                form,
                connection,
                t.mic,
                t.speaker,
                { 600 },
                { false },
                inSight = inSight,
                begin = {
                    val snapshot = t.fake.directory.snapshot.value
                    form
                        .start(connection, form.choices(snapshot, snapshot.projectList(null)))
                        .also { if (it) form.close() }
                },
            )
        form.conversation = conversation
        conversation.start()
        t.run()
        return Talk(t.fake, t.machine, t.composer, t.mic, t.speaker, conversation, t.run) to form
    }

    @Test
    fun anAnswerOfOnlyCodeIsSaidToBeOnScreen() = runTest {
        val t = talk()
        t.speak("show me the script")
        t.fake.write("s", "```\nls\n```")
        t.fake.play("s", Turn.TOOL)
        t.run()
        assertEquals(listOf(NOTHING_TO_READ_LINE), t.speaker.said)
        kotlinx.coroutines.delay(1_000)
        t.run()
        assertEquals(TalkPhase.LISTENING, t.conversation.phase)
        assertEquals(2, t.mic.starts)
    }

    private suspend fun Talk.speak(words: String) {
        assertTrue(mic.samples(ShortArray(16 * 400)))
        assertTrue(mic.samples(tone(400, 4000)))
        fake.piece(words)
        run()
        assertTrue(mic.samples(ShortArray(16 * 700)))
        run()
        fake.ended()
        run()
    }

    @Test
    fun theFirstThingSaidStartsASessionAndTheConversationGoesOnThere() = runTest {
        val (t, form) = form()
        assertEquals(TalkPhase.LISTENING, t.conversation.phase)
        t.speak("begin here")
        assertEquals(1, t.fake.params("sessions.start").size)
        assertEquals(TalkPhase.STARTING, t.conversation.phase)
        t.machine.selected.value = checkNotNull(form.destination)
        t.run()
        assertNull(form.conversation)
        val composer = checkNotNull(t.machine.composer)
        assertSame(t.conversation, composer.conversation)
        assertEquals(TalkPhase.WORKING, t.conversation.phase)
        assertEquals(1, composer.spokenSent)
        t.machine.dictation.leave(composer)
        t.run()
        assertNull(composer.conversation)
        assertEquals(LEFT_LINE, composer.failure)
    }

    @Test
    fun onlyTheAnswerIsReadAndNotTheNotesBeforeIt() = runTest {
        val t = talk()
        t.speak("run the tests")
        t.fake.write("s", "I will run them now.")
        t.fake.write("s", "All green.")
        t.fake.play("s", Turn.TOOL)
        t.run()
        assertEquals(listOf("All green."), t.speaker.said)
    }

    @Test
    fun leavingTheFormBeforeAnythingIsSaidStartsNothing() = runTest {
        val (t, form) = form()
        form.close()
        t.run()
        assertNull(form.conversation)
        assertNull(form.failure)
        assertTrue(t.speaker.closed)
        assertEquals(1, t.mic.releases)
        assertTrue(t.fake.params("sessions.start").isEmpty())
    }

    @Test
    fun aSessionThatDoesNotStartKeepsTheWordsAndSaysWhy() = runTest {
        val (t, form) = form()
        t.fake.failNext("sessions.start", "internal", "no room")
        t.speak("begin here")
        assertNull(form.conversation)
        assertEquals("no room", form.failure)
        assertEquals("begin here", form.draft.text)
    }

    @Test
    fun aConversationDoesNotGoOnInASessionThatNobodySees() = runTest {
        var inSight = true
        val (t, form) = form { inSight }
        t.speak("begin here")
        inSight = false
        t.machine.selected.value = checkNotNull(form.destination)
        t.run()
        assertNull(form.conversation)
        assertNull(checkNotNull(t.machine.composer).conversation)
        assertEquals(1, t.mic.starts)
        assertEquals(1, t.fake.params("sessions.send").size)
    }
}
