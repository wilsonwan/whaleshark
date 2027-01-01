package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.dictation.Microphone
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal suspend fun FakeMachine.speech(
    type: String,
    id: String = "d",
    fields: JsonObjectBuilder.() -> Unit,
) =
    emit(
        Event(
            "dictation.$type",
            buildJsonObject {
                put("dictation", id)
                fields()
            },
        )
    )

internal suspend fun FakeMachine.piece(
    text: String,
    number: Int = 0,
    revise: Boolean = false,
    id: String = "d",
) =
    speech(if (revise) "revised" else "text", id) {
        put("piece", number)
        put("text", text)
    }

internal suspend fun FakeMachine.ended(reason: String = "finished", failure: String? = null) =
    speech("ended") {
        put("reason", reason)
        put(
            "message",
            if (reason in listOf("finished", "cancelled")) null else "error\n$reason",
        )
        putJsonObject("cleanUp") {
            put("failure", failure)
            put("revised", 1)
            put("unchanged", 2)
            put("discarded", 3)
            put("skipped", 4)
        }
    }

internal class TestMicrophone : Microphone {
    var starts = 0
    var releases = 0
    lateinit var samples: (ShortArray) -> Boolean

    override fun start(chunk: (ShortArray) -> Boolean, failed: () -> Unit): AutoCloseable {
        starts++
        samples = chunk
        return AutoCloseable { releases++ }
    }
}

class ComposerDictationTest {
    private class Rig(val scope: TestScope, link: (FakeMachine) -> MachineLink = { it }) {
        val fake =
            FakeMachine(
                scope.backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s"),
                    FakeMachine.session("other"),
                ),
            )
        val worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(scope.testScheduler))
        val machine =
            MachineSessions(
                link(fake),
                "desk",
                scope.backgroundScope,
                MutableStateFlow(null),
                worker,
                clock = scope.testScheduler.timeSource,
            )
        val mic = TestMicrophone()
        val controller = machine.dictation
        lateinit var owner: ComposerState
        val active
            get() = checkNotNull(controller.current(owner))

        val sent
            get() = fake.params("sessions.send")

        fun run() = scope.testScheduler.runCurrent()

        suspend fun open(supported: Boolean = true) {
            if (supported) fake.features = fake.features + "dictation"
            fake.capabilities("files", "steer")
            fake.connect()
            machine.selected.value = "s"
            run()
            owner = checkNotNull(machine.composer)
        }

        fun press(recorder: Microphone = mic) {
            controller.toggle(owner, checkNotNull(machine.connection), recorder) { true }
            run()
        }

        suspend fun state(block: JsonObjectBuilder.() -> Unit) {
            fake.emit(Event("dictation.changed", fake.dictation.state.changed(block)))
            run()
        }

        suspend fun preview(committed: String, tentative: String, number: Int = 0) {
            fake.speech("preview") {
                put("piece", number)
                put("committed", committed)
                put("tentative", tentative)
            }
            run()
        }
    }

    @Test
    fun finalCleanUpOnlyTouchesIntactSpeechAndSkipPreservesOneSend() = runTest {
        for (action in listOf("skip", "cancel", "edit", "finish", "stop")) {
            with(Rig(this)) {
                fake.features = fake.features + "dictation-corrections"
                fake.dictation.state = fake.dictation.state.changed { put("cleanUp", true) }
                open()
                owner.input.change(TextFieldValue("Buy", TextRange(3)))
                press()
                val begin = fake.params("dictation.begin").single()
                assertEquals(JsonPrimitive(true), begin["finalCleanUp"])
                assertEquals(JsonPrimitive("Buy"), begin.getValue("context").jsonObject["before"])
                fake.piece("four")
                fake.piece("no six", 1)
                run()
                if (action == "stop") press() else finishAndSend()
                assertFalse(active.cleaning)
                fake.speech("cleaning") {}
                run()
                assertTrue(active.cleaning)
                when (action) {
                    "skip",
                    "stop" -> active.skipCleanUp()
                    "cancel" -> controller.cancel(owner)
                    "edit" -> owner.input.change(TextFieldValue("Buy five", TextRange(8)))
                }
                run()
                if (action == "skip") assertEquals(listOf("Buy four no six"), sentTexts())
                fake.speech("ended") {
                    put("reason", "finished")
                    put("message", JsonNull)
                    put("replacement", "six.")
                }
                run()
                when (action) {
                    "cancel" -> {
                        assertEquals("Buy", owner.draft.text)
                        assertTrue(sent.isEmpty())
                    }
                    "stop" -> {
                        assertEquals("Buy four no six", owner.draft.text)
                        assertTrue(sent.isEmpty())
                    }
                    "skip" -> {
                        assertEquals(1, fake.params("dictation.skipCleanUp").size)
                        assertEquals(listOf("Buy four no six"), sentTexts())
                    }
                    "edit" -> assertEquals(listOf("Buy five"), sentTexts())
                    else -> assertEquals(listOf("Buy six."), sentTexts())
                }
                machine.cancel()
            }
        }
    }

    @Test
    fun phoneWordsUseTheLatestSelectionOnceAndUndoRestoresWhatWasTyped() = runTest {
        with(Rig(this)) {
            open(supported = false)
            fake.drop()
            run()
            val phone = TestRecognition()
            val input = owner.input
            input.change(TextFieldValue("Fix this", TextRange(8)))
            controller.togglePhone(owner, phone) { true }
            val attempt = phone.last
            attempt.words.preview("temporary")
            assertEquals("temporary", active.preview?.tentative)
            assertEquals("Fix this", owner.draft.text)
            controller.stop(owner)
            assertTrue(active.finishing)
            input.change(TextFieldValue("Fix this today", TextRange(4, 8)))
            attempt.words.result("that")
            attempt.words.result("again")
            attempt.words.failed("late")
            assertEquals("Fix that today", owner.draft.text)
            assertEquals(TextRange(8), input.value.selection)
            assertFalse(owner.dictating)
            assertNull(owner.failure)
            assertEquals(1, attempt.stops)
            assertEquals(1, attempt.releases)
            assertTrue(input.undoInsertion())
            assertEquals("Fix this today", owner.draft.text)
            fake.connect()
            run()
            assertTrue(sent.isEmpty())
            assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        }
    }

    @Test
    fun phonePausesKeepWordsInThePreviewUntilTheSecondTap() = runTest {
        with(Rig(this)) {
            open()
            val phone = TestRecognition()
            controller.togglePhone(owner, phone) { true }
            val listening = active
            val first = phone.last
            first.words.finishing()
            assertFalse(active.finishing)
            first.words.result("Check")
            assertSame(listening, active)
            assertEquals(1, first.releases)
            first.words.result("duplicate")
            phone.last.words.failed(NO_SPEECH)
            assertEquals(3, phone.attempts.size)
            phone.last.words.preview("this")
            val preview = checkNotNull(active.preview)
            assertEquals("Check this", preview.committed + preview.tentative)
            assertTrue(owner.draft.empty)
            owner.input.change(TextFieldValue("today", TextRange(0)))
            phone.last.words.result("this")
            controller.togglePhone(owner, phone) { true }
            assertTrue(active.finishing)
            phone.last.words.failed(NO_SPEECH)
            assertFalse(owner.dictating)
            assertEquals("Check this today", owner.draft.text)
            assertTrue(owner.input.undoInsertion())
            assertEquals("today", owner.draft.text)
            assertTrue(phone.attempts.all { it.releases == 1 })
            assertTrue(sent.isEmpty())
        }
    }

    @Test
    fun aRestartedComputerKeepsThePhoneDraftAndHonoursOnlyAnExplicitSend() = runTest {
        for (send in listOf(false, true)) with(Rig(this)) {
            open()
            fake.drop()
            run()
            val phone = TestRecognition()
            owner.input.change(TextFieldValue("Check", TextRange(5)))
            controller.togglePhone(owner, phone) { true }
            val listening = active
            phone.last.words.preview("today")
            if (send) controller.finishAndSend(owner) { owner.sendWritten(SendAction.SEND) { 0 } }
            fake.restart()
            run()
            assertSame(owner, machine.composer)
            assertEquals("epoch-2", owner.epoch)
            assertSame(listening, active)
            assertEquals(0, phone.last.releases)
            assertEquals(send, owner.sendsWhenWritten)
            assertTrue(sent.isEmpty())
            if (!send) controller.stop(owner)
            phone.last.words.result("today")
            phone.last.words.result("duplicate")
            run()
            assertEquals(1, phone.last.releases)
            if (send) assertEquals(listOf("Check today"), sentTexts())
            else {
                assertTrue(sent.isEmpty())
                assertEquals("Check today", owner.draft.text)
            }
            assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
            machine.cancel()
        }
    }

    @Test
    fun aSilentPhoneClosesTheCommentOnceButAnErrorKeepsItOpen() = runTest {
        with(Rig(this)) {
            open()
            val phone = TestRecognition()
            val box =
                CommentBox(machine, "Typed", { true }, { owner.place }) { fail("Changed text") }
            val failure = "Microphone failed."
            for (error in listOf(failure, NO_SPEECH, "")) {
                var closed = 0
                controller.togglePhone(box, phone) { true }
                val attempt = phone.last
                box.close { closed++ }
                assertEquals(1, attempt.stops)
                if (error.isEmpty()) attempt.words.result(" ") else attempt.words.failed(error)
                attempt.words.result("late")
                assertEquals(1, attempt.releases)
                assertFalse(box.dictating)
                assertEquals("Typed", box.draft.text)
                assertEquals(if (error == failure) 0 else 1, closed)
                assertEquals(error.takeIf { it == failure }, box.failure)
            }
            assertTrue(sent.isEmpty())
        }
    }

    @Test
    fun aPhoneAttemptSurvivesConnectionChangesAndWaitsForCompositionBeforeSending() = runTest {
        with(Rig(this)) {
            open()
            val phone = TestRecognition()
            controller.togglePhone(owner, phone) { true }
            val listening = active
            fake.drop()
            run()
            assertSame(listening, active)
            owner.input.change(TextFieldValue("na", TextRange(2), TextRange(0, 2)))
            controller.finishAndSend(owner) { owner.sendWritten(SendAction.SEND) { 0 } }
            fake.connect()
            run()
            assertSame(listening, active)
            assertEquals(0, phone.last.releases)
            assertTrue(sent.isEmpty())
            phone.last.words.result("here")
            phone.last.words.result("duplicate")
            assertEquals(1, phone.last.releases)
            assertEquals("na", owner.draft.text)
            assertTrue(owner.sendsWhenWritten)
            owner.input.change(TextFieldValue("名前", TextRange(2)))
            run()
            assertEquals(listOf("名前 here"), sentTexts())
            assertFalse(owner.dictating)
            assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        }
    }

    @Test
    fun phoneErrorsSilenceAndCancellationNeverSendOrKeepPreviews() = runTest {
        with(Rig(this)) {
            open()
            val phone = TestRecognition()
            owner.input.change(TextFieldValue("Keep", TextRange(4)))
            for (exit in listOf("cancel", "silence", "error", "disable", "leave")) {
                controller.togglePhone(owner, phone) { true }
                val attempt = phone.last
                attempt.words.preview("temporary")
                finishAndSend()
                when (exit) {
                    "cancel" -> controller.cancel(owner)
                    "silence" -> attempt.words.result(" ")
                    "error" -> attempt.words.failed("Missing speech language.")
                    "disable" -> controller.enable(false)
                    "leave" -> controller.leave(owner)
                }
                assertFalse(owner.dictating)
                assertEquals(1, attempt.releases)
                if (exit == "error" || exit == "silence")
                    assertTrue(owner.failure.orEmpty().contains("Nothing was sent"))
                controller.enable(true)
                controller.togglePhone(owner, phone) { true }
                attempt.words.preview("old")
                attempt.words.result("old")
                attempt.words.failed("old")
                assertNull(active.preview)
                assertNull(owner.failure)
                assertEquals("Keep", owner.draft.text)
                controller.cancel(owner)
                run()
                assertTrue(sent.isEmpty())
            }
            phone.installed = false
            controller.togglePhone(owner, phone) { true }
            assertEquals(NO_RECOGNITION, owner.failure)
            assertFalse(owner.dictating)
            assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun laterPhoneErrorsKeepCompletedPhrasesButNeverSend() = runTest {
        for (timeout in listOf(false, true)) with(Rig(this)) {
            open()
            val phone = TestRecognition()
            controller.togglePhone(owner, phone) { true }
            phone.last.words.result("First sentence.")
            phone.last.words.result("Second sentence.")
            val last = phone.last
            last.words.preview("unfinished")
            owner.input.change(TextFieldValue("na", TextRange(2), TextRange(0, 2)))
            finishAndSend()
            val problem =
                if (timeout) "The phone took too long to finish dictation."
                else "Speech recognition is busy. Try again."
            if (timeout) {
                testScheduler.advanceTimeBy(15_000)
                run()
            } else last.words.failed(problem)
            assertEquals(1, last.releases)
            assertEquals("na", owner.draft.text)
            last.words.result("late")
            owner.input.change(TextFieldValue("名前", TextRange(2)))
            run()
            assertEquals("名前 First sentence. Second sentence.", owner.draft.text)
            assertEquals("$problem Nothing was sent.", owner.failure)
            assertFalse(owner.dictating)
            assertFalse(owner.sendsWhenWritten)
            assertTrue(sent.isEmpty())
            assertTrue(owner.input.undoInsertion())
            assertEquals("名前", owner.draft.text)
            machine.cancel()
        }
    }

    @Test
    fun losingPhoneRecognitionBetweenPhrasesKeepsTheLastResult() = runTest {
        with(Rig(this)) {
            open()
            val phone = TestRecognition()
            controller.togglePhone(owner, phone) { true }
            phone.installed = false
            phone.last.words.result("Keep this.")
            assertEquals("Keep this.", owner.draft.text)
            assertEquals(NO_RECOGNITION, owner.failure)
            assertFalse(owner.dictating)
            assertTrue(sent.isEmpty())
        }
    }

    @Test
    fun cancellingAfterThePhoneFinishesWhileTypingWithdrawsTheWordsAndSend() = runTest {
        with(Rig(this)) {
            open()
            val phone = TestRecognition()
            controller.togglePhone(owner, phone) { true }
            owner.input.change(TextFieldValue("na", TextRange(2), TextRange(0, 2)))
            finishAndSend()
            phone.last.words.result("here")
            assertEquals(1, phone.last.releases)
            controller.cancel(owner)
            assertEquals(TextRange(0, 2), owner.input.value.composition)
            owner.input.change(TextFieldValue("名前", TextRange(2)))
            run()
            assertEquals("名前", owner.draft.text)
            assertFalse(owner.dictating)
            assertTrue(sent.isEmpty())
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun aPhoneThatNeverFinishesCannotHoldTheEditorOrSendALateResult() = runTest {
        with(Rig(this)) {
            open()
            val phone = TestRecognition()
            controller.togglePhone(owner, phone) { true }
            phone.last.words.finishing()
            finishAndSend()
            testScheduler.advanceTimeBy(16_000)
            run()
            assertFalse(owner.dictating)
            assertEquals(1, phone.last.releases)
            assertTrue(owner.failure.orEmpty().contains("Nothing was sent"))
            phone.last.words.result("too late")
            run()
            assertTrue(sent.isEmpty())
            assertTrue(owner.draft.empty)
        }
    }

    @Test
    fun theMessageLimitAlsoProtectsAnOfflineDraftFromPhoneSpeech() = runTest {
        with(Rig(this)) {
            open()
            fake.drop()
            run()
            val phone = TestRecognition()
            val full = "z".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
            owner.input.change(TextFieldValue(full, TextRange(full.length)))
            controller.togglePhone(owner, phone) { true }
            controller.finishAndSend(owner) {
                fail("Sent an overlong message")
                false
            }
            phone.last.words.result("!")
            assertEquals(full, owner.draft.text)
            assertTrue(owner.failure.orEmpty().contains("Nothing was sent"))
            assertFalse(owner.dictating)
        }
    }

    @Test
    fun aMissingKeyComputerStopsBeforeListening() = runTest {
        with(Rig(this)) {
            open()
            machine.dictationEngine = { "groq" }
            machine.dictationMachine = { null }
            machine.missingSpeech = { cloud, _ -> SpeechProblem("k", "Kiln", cloud, false) }
            press()
            assertEquals(
                "Kiln is not connected. It holds the key for the speech service.",
                owner.failure,
            )
            assertEquals(0, mic.starts)
            assertTrue(fake.params("dictation.begin").isEmpty())
        }
    }

    @Test
    fun onlyTheSessionComputerCanDictateWithoutEngineSelection() = runTest {
        val other = Rig(this)
        other.open()
        with(Rig(this)) {
            open()
            machine.dictationMachine = { other.machine }
            press()
            assertEquals(0, mic.starts)
            assertTrue(other.fake.params("dictation.begin").isEmpty())
            assertTrue(owner.failure.orEmpty().contains("too old"))
        }
    }

    @Test
    fun theChosenComputerListensAndTheSessionKeepsTheWords() = runTest {
        val other = Rig(this)
        val shared = sharedSettings(backgroundScope)
        val voice = VoiceSettings(shared = shared)
        other.fake.keepsSettings()
        other.fake.savedSettings.keep("dictation.with", JsonPrimitive("model"), 1)
        other.fake.savedSettings.keep("dictation.modelComputer", JsonPrimitive("kiln"), 1)
        voice.load()
        shared.follow("kiln", other.fake)
        other.fake.features += "dictation-engines"
        other.open()
        assertEquals("kiln", voice.computer(false))
        with(Rig(this)) {
            open()
            fake.answers("dictation.wordList") { params ->
                buildJsonObject {
                    put("project", params.getValue("project"))
                    put("limit", 500)
                    putJsonArray("terms") {
                        addJsonObject {
                            put("id", "t")
                            put("updated", 1)
                            put("term", "Minke")
                            putJsonArray("heardAs") { add("Minky") }
                        }
                    }
                }
            }
            machine.dictationMachine = { cloud ->
                when (voice.computer(cloud)) {
                    "kiln" -> other.machine
                    null -> machine
                    else -> null
                }
            }
            press()
            assertTrue(mic.samples(shortArrayOf(1)))
            run()
            for (method in listOf("dictation.subscribe", "dictation.begin", "dictation.audio")) {
                assertEquals(method, 1, other.fake.params(method).size)
                assertTrue(fake.params(method).isEmpty())
            }
            assertFalse("project" in other.fake.params("dictation.begin").single())
            assertEquals(listOf(wordList("p").params), fake.params("dictation.wordList"))
            val terms = listOf(DictationTerm("Minke", listOf("Minky")))
            assertEquals(
                beginDictation(null, "fake", "local", terms).params,
                other.fake.params("dictation.begin").single(),
            )
            other.fake.piece("hello")
            press()
            other.fake.ended()
            run()
            assertEquals("hello", owner.draft.text)
            assertEquals("", other.owner.draft.text)
            assertFalse(owner.dictating)
        }
    }

    @Test
    fun losingTheChosenComputerStopsRecordingWithoutSwitchingToTheSession() = runTest {
        for (send in listOf(false, true)) with(Rig(this)) {
            val other = Rig(scope)
            other.fake.features += "dictation-engines"
            other.open()
            open(false)
            machine.dictationMachine = { other.machine }
            press()
            assertTrue(owner.dictating)
            other.fake.piece("keep")
            other.preview("these", " words", 1)
            if (send) finishAndSend()
            other.fake.drop()
            run()
            assertFalse(owner.dictating)
            assertEquals("keep these words", owner.draft.text)
            assertTrue(sent.isEmpty())
            assertEquals(send, owner.failure!!.contains("Nothing was sent."))
            assertEquals(1, mic.releases)
            assertTrue(fake.params("dictation.begin").isEmpty())
        }
    }

    @Test
    fun editingAndDictationHideBothKeptMessageActions() = runTest {
        with(Rig(this)) {
            open()
            val input = owner.input
            input.edit("aside")
            input.exchange()
            input.edit("current")
            assertTrue(input.offersLater)
            owner.edit("queued", Draft("editing"))
            assertEquals("editing", input.draft.text)
            assertEquals(1, input.kept.size)
            assertFalse(input.offersLater)
            owner.stopEditing()
            press()
            assertTrue(owner.dictating)
            assertEquals("current", input.draft.text)
            assertEquals(1, input.kept.size)
            assertFalse(input.offersLater)
            press()
            fake.ended()
            run()
        }
    }

    @Test
    fun dictationKeepsTheAppOpenAndDoesNotStartWhileItCloses() = runTest {
        with(Rig(this)) {
            open()
            machine.closing = { true }
            press()
            assertEquals(CLOSING, owner.failure)
            assertEquals(0, mic.starts)
            assertFalse(machine.occupied)
            machine.closing = { false }
            press()
            assertNull(owner.failure)
            assertTrue(machine.occupied)
            press()
            fake.ended()
            run()
            assertFalse(machine.occupied)
        }
    }

    @Test
    fun oneSubscriptionEvenIfTheFirstPressEndsBeforeTheReply() = runTest {
        with(Rig(this)) {
            open()
            val gate = fake.hold("dictation.subscribe")
            val stale = TestMicrophone()
            press(stale)
            controller.leave(owner)
            press()
            state { put("dictating", true) }
            gate.complete(Unit)
            run()
            assertEquals(0, stale.starts)
            assertEquals(0, mic.starts)
            assertEquals("Another dictation is running on desk.", owner.failure)
            state { put("dictating", false) }
            press()
            assertEquals(1, mic.starts)
            assertEquals(1, fake.params("dictation.subscribe").size)
            assertEquals(
                beginDictation("p", "fake").params,
                fake.params("dictation.begin").single(),
            )
            fake.drop()
            run()
            assertEquals(1, mic.releases)
            assertEquals("Lost the connection to desk. Dictation stopped.", owner.failure)
            fake.dictation.state = JsonObject(fake.dictation.state - "cleanUp")
            fake.connect()
            run()
            assertEquals(1, mic.starts)
            press()
            assertEquals(2, fake.params("dictation.subscribe").size)
            assertEquals(beginDictation("p", null).params, fake.params("dictation.begin").last())
            controller.cancel(owner)
        }
    }

    @Test
    fun refusedPasteFollowsShorterDictationAndRevision() = runTest {
        checkRefusedPaste("original", TextRange(8), "short", "new") { "new$it" }
    }

    @Test
    fun refusedPasteKeepsDictatedWordsWithTheSameEnding() = runTest {
        checkRefusedPaste("Review this", TextRange(7, 11), "Check this") { "${it}Check this" }
    }

    @Test
    fun refusedPasteKeepsDictatedWordsAfterDeletingTheOriginal() = runTest {
        checkRefusedPaste(
            "Review",
            TextRange(0, 6),
            "Review this",
            dictateAt = TextRange(6),
            beforeRefusal = {
                assertEquals("Review Review this", draft.text)
                change(TextFieldValue(draft.text, TextRange(0, 7)))
                type(TextFieldValue("Review this", TextRange(0)))
            },
        ) {
            "${it}Review this"
        }
    }

    private suspend fun TestScope.checkRefusedPaste(
        original: String,
        selection: TextRange,
        spoken: String,
        revision: String? = null,
        dictateAt: TextRange = TextRange(0, original.length),
        beforeRefusal: MessageInput.() -> Unit = {},
        expected: (String) -> String,
    ) {
        with(Rig(this)) {
            open()
            val input = owner.input
            val paste = "x".repeat(5001)
            val gate = fake.hold("attachments.upload")
            fake.failNext("attachments.upload", "internal", "full")
            input.change(TextFieldValue(original, selection))
            val pasted = original.replaceRange(selection.min, selection.max, paste)
            input.type(TextFieldValue(pasted, TextRange(selection.min + paste.length)))
            run()
            input.change(TextFieldValue(original, dictateAt))
            press()
            controller.stop(owner)
            run()
            fake.piece(spoken)
            if (revision != null) fake.piece(revision, revise = true)
            fake.ended()
            run()
            input.beforeRefusal()
            assertEquals(revision ?: spoken, owner.draft.text)
            gate.complete(Unit)
            run()
            assertEquals(expected(paste), owner.draft.text)
            assertTrue(owner.draft.chips.isEmpty())
        }
    }

    @Test
    fun previewsStaySeparateAndStableTextUsesTheLiveSelectionAfterStop() = runTest {
        with(Rig(this)) {
            open()
            owner.input.change(TextFieldValue("hi there", TextRange(0, 2)))
            owner.draft =
                Draft(
                    owner.draft.text,
                    attachments = listOf(Attachment("a", AttachmentKind.FILE, "file", 1, null)),
                )
            press()
            assertFalse(owner.canRecover)
            owner.input.change(TextFieldValue("hi xxthere", TextRange(3, 5)))
            preview("hello", "?")
            assertEquals("hello", active.preview?.committed)
            assertEquals("hi xxthere", owner.draft.text)
            preview("", "")
            assertNull(active.preview)
            repeat(2) { controller.stop(owner) }
            run()
            assertEquals(1, mic.releases)
            assertTrue(sent.isEmpty())
            fake.piece("wrong", id = "other")
            fake.piece("early", revise = true)
            fake.piece("one")
            fake.piece("duplicate")
            fake.piece("two", 1)
            preview("next", "?", 2)
            fake.piece("🐋!", revise = true)
            fake.piece("again", revise = true)
            fake.piece("ignored", 1, true, "wrong")
            run()
            assertEquals("hi 🐋! two there", owner.draft.text)
            assertEquals(TextRange(10), owner.input.value.selection)
            assertEquals("next", active.preview?.committed)
            assertTrue(sent.isEmpty())
            fake.ended(failure = "clean-up failed")
            fake.piece("late", 1, true)
            fake.ended()
            run()
            assertTrue(sent.isEmpty())
            assertEquals("hi 🐋! two there", owner.draft.text)
            assertEquals("clean-up failed", owner.cleanUpFailure)
            assertEquals("a", owner.draft.attachments.single().id)
            assertFalse(owner.dictating)
        }
    }

    @Test
    fun editsMoveTheNextPieceAndOnlyUntouchedSpeechIsRevised() = runTest {
        with(Rig(this)) {
            open()
            val input = owner.input
            input.change(TextFieldValue("Fix teh header", TextRange(4, 7)))
            press()
            input.change(TextFieldValue("Fix the header", TextRange(14)))
            fake.piece("on mobile")
            run()
            assertEquals("Fix the header on mobile", owner.draft.text)
            input.change(TextFieldValue("Fix the header on tablets", TextRange(7)))
            fake.piece("new", 1)
            run()
            assertEquals("Fix the new header on tablets", owner.draft.text)
            finishAndSend()
            input.change(TextFieldValue("Please fix the new header on tablets", TextRange(36)))
            fake.piece("on phones", revise = true)
            fake.piece("better", 1, revise = true)
            fake.piece("today", 2)
            fake.piece("duplicate", 2)
            run()
            assertTrue(sent.isEmpty())
            assertEquals("Please fix the better header on tablets today", owner.draft.text)
            fake.ended()
            run()
            assertEquals(listOf("Please fix the better header on tablets today"), sentTexts())
        }
    }

    @Test
    fun cancelRestoresDisplacedWordsAndKeepsTheTypedCorrection() = runTest {
        with(Rig(this)) {
            open()
            val input = owner.input
            input.change(TextFieldValue("old title", TextRange(3, 0)))
            press()
            fake.piece("new")
            run()
            input.change(TextFieldValue("new title", TextRange(9)))
            fake.piece("on moblie", 1)
            run()
            input.change(TextFieldValue("new title on mobile!", TextRange(20)))
            preview("in", " portrait", 2)
            finishAndSend()
            controller.cancel(owner)
            fake.piece("late", 2)
            fake.ended()
            run()
            assertEquals("old title mobile!", owner.draft.text)
            assertEquals(TextRange(17), input.value.selection)
            assertFalse(owner.dictating)
            assertTrue(sent.isEmpty())
        }
    }

    private val asked = Excerpt(ExcerptKind.QUOTE, "Agent", "Shipping")

    @Test
    fun askingAboutWordsKeepsTheRecordingAndTheWordsAfterIt() = runTest {
        for (stopped in listOf(false, true)) with(Rig(this)) {
            open()
            press()
            fake.piece("Why")
            run()
            if (stopped) controller.stop(owner)
            owner.ask(asked)
            run()
            assertTrue(owner.dictating)
            fake.piece("so slow", 1)
            fake.ended()
            run()
            assertEquals("Why so slow", owner.draft.text)
            assertEquals(listOf(asked), owner.draft.excerpts)
            assertNull(owner.failure)
            machine.cancel()
        }
    }

    @Test
    fun askingInTheSideChatKeepsTheRecordingAndTheWordsAfterIt() = runTest {
        for (stopped in listOf(false, true)) with(Rig(this)) {
            open()
            val side = machine.sideChat("s")
            side.show(null)
            controller.toggle(side, checkNotNull(machine.connection), mic) { true }
            run()
            fake.piece("Why")
            run()
            if (stopped) controller.stop(side)
            side.ask(asked)
            fake.piece("so slow", 1)
            fake.ended()
            run()
            assertEquals("Why so slow", side.draft.text)
            assertEquals(listOf(asked), side.draft.excerpts)
            assertNull(side.failure)
            machine.cancel()
        }
    }

    @Test
    fun sendWaitsForTheWordsAfterAskingAndCancelKeepsWhatWasAsked() = runTest {
        for (cancel in listOf(false, true)) with(Rig(this)) {
            open()
            owner.input.edit("Look:")
            press()
            fake.piece("why")
            run()
            finishAndSend()
            owner.ask(asked)
            if (cancel) controller.cancel(owner)
            fake.piece("so slow", 1)
            fake.ended()
            run()
            if (cancel) {
                assertTrue(sent.isEmpty())
                assertEquals("Look:", owner.draft.text)
                assertEquals(listOf(asked), owner.draft.excerpts)
            } else assertTrue(sentTexts().single().endsWith("Look: why so slow"))
            machine.cancel()
        }
    }

    @Test
    fun wordsFromElsewhereKeepTheRecording() = runTest {
        for (from in listOf("suggest", "return", "comment")) with(Rig(this)) {
            open()
            press()
            fake.piece("Why")
            run()
            val key = DraftKey("desk", "s")
            when (from) {
                "suggest" -> assertTrue(owner.suggest("In the folder"))
                "return" -> machine.drafts.giveBack(key, Draft("In the folder"))
                else -> assertNull(machine.drafts.saveExcerpt(key, asked))
            }
            fake.piece("so slow", 1)
            fake.ended()
            run()
            assertEquals(
                from,
                if (from == "comment") "Why so slow" else "Why so slow\n\nIn the folder",
                owner.draft.text,
            )
            assertNull(from, owner.failure)
            machine.cancel()
        }
    }

    @Test
    fun undoDuringRecordingTakesBackOnePieceAndPreventsLateReplacement() = runTest {
        with(Rig(this)) {
            open()
            val input = owner.input
            input.change(TextFieldValue("Fix this", TextRange(4, 8)))
            press()
            fake.piece("that")
            run()
            assertEquals("Fix that", input.value.text)
            assertTrue(input.undoInsertion())
            assertEquals(TextRange(4, 8), input.value.selection)
            fake.piece("wrong", revise = true)
            run()
            assertEquals("Fix this", input.value.text)
            fake.piece("these", 1)
            run()
            assertEquals("Fix these", input.value.text)
            controller.cancel(owner)
            assertEquals("Fix this", input.value.text)
            assertTrue(sent.isEmpty())
        }
    }

    @Test
    fun cancellationPreservesASelectionMadeAfterSpeech() = runTest {
        with(Rig(this)) {
            open()
            val input = owner.input
            input.change(TextFieldValue("Keep this sentence", TextRange(18)))
            press()
            fake.piece("here")
            run()
            input.change(input.value.copy(selection = TextRange(4, 0)))
            fake.piece("now", revise = true)
            run()
            controller.cancel(owner)
            assertEquals("Keep this sentence", input.value.text)
            assertEquals(TextRange(4, 0), input.value.selection)
        }
    }

    @Test
    fun spokenTextAndDeliveryWaitForTheInputMethodToCommit() = runTest {
        with(Rig(this)) {
            open()
            val input = owner.input
            press()
            input.change(TextFieldValue("na", TextRange(2), TextRange(0, 2)))
            finishAndSend()
            fake.piece("here")
            fake.piece("now", revise = true)
            fake.ended()
            run()
            assertEquals("na", input.value.text)
            assertEquals(TextRange(0, 2), input.value.composition)
            assertTrue(sent.isEmpty())
            input.change(TextFieldValue("名前", TextRange(2)))
            run()
            assertEquals(listOf("名前 now"), sentTexts())
            assertFalse(owner.dictating)
        }
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun aWordLeftComposingByTheKeyboardHoldsSpeechOnlyForAMoment() = runTest {
        with(Rig(this)) {
            open()
            val input = owner.input
            input.change(TextFieldValue("Fix", TextRange(3), TextRange(0, 3)))
            press()
            fake.piece("this")
            run()
            testScheduler.advanceTimeBy(900)
            input.change(TextFieldValue("Fixe", TextRange(4), TextRange(0, 4)))
            testScheduler.advanceTimeBy(900)
            run()
            assertEquals("Fixe", input.value.text)
            testScheduler.advanceTimeBy(1_200)
            run()
            assertEquals("Fixe this", input.value.text)
            assertNull(input.value.composition)
            input.change(TextFieldValue("Fixe this now", TextRange(13), TextRange(10, 13)))
            finishAndSend()
            fake.ended()
            run()
            assertTrue(sent.isEmpty())
            testScheduler.advanceTimeBy(1_000)
            run()
            assertEquals(listOf("Fixe this now"), sentTexts())
        }
    }

    @Test
    fun cancellingDuringCompositionWithdrawsDeliveryAndLeavesTheComposingText() = runTest {
        with(Rig(this)) {
            open()
            press()
            fake.piece("remove")
            run()
            val input = owner.input
            input.change(TextFieldValue("remove 中", TextRange(8), TextRange(7, 8)))
            finishAndSend()
            fake.piece("ignored", 1)
            fake.ended()
            run()
            controller.cancel(owner)
            assertEquals(TextRange(7, 8), input.value.composition)
            input.change(TextFieldValue("remove 中文", TextRange(9)))
            run()
            assertEquals(" 中文", owner.draft.text)
            assertTrue(sent.isEmpty())
            assertFalse(owner.dictating)
        }
    }

    @Test
    fun disablingDictationDropsWidgetRequestsAndAnyPendingOrActiveStart() = runTest {
        with(Rig(this)) {
            open()
            controller.wish(owner)
            val pending = fake.hold("dictation.subscribe")
            press()
            assertTrue(owner.dictating)
            controller.enable(false)
            pending.complete(Unit)
            controller.wish(owner)
            press()
            assertFalse(controller.wishes(owner))
            assertFalse(controller.busy)
            assertEquals(0, mic.starts)
            controller.enable(true)
            owner.input.edit("keep")
            press()
            fake.piece("remove")
            run()
            assertEquals("keep remove", owner.draft.text)
            finishAndSend()
            controller.enable(false)
            fake.piece("late", 1)
            fake.ended()
            run()
            assertEquals("keep", owner.draft.text)
            assertEquals(1, mic.releases)
            assertFalse(controller.busy)
            assertTrue(sent.isEmpty())
        }
    }

    @Test
    fun gapsOverflowAndEditedOrEvictedDraftsNeverSend() = runTest {
        for (case in
            listOf(
                "gap",
                "overflow",
                "revision",
                "edit",
                "evict",
                "archive",
                "remove",
                "restart",
                "drop",
                "agent",
            )) with(Rig(this)) {
            open()
            owner.draft =
                Draft(if (case in listOf("overflow", "revision")) "🐋".repeat(99998) else "before")
            press()
            controller.stop(owner)
            fake.piece("x")
            run()
            val previous = owner.draft
            when (case) {
                "gap" -> fake.piece("z", 2)
                "overflow" -> fake.piece("!", 1)
                "revision" -> fake.piece("xx", revise = true)
                "edit" -> owner.draft = Draft("edited")
                "evict" ->
                    repeat(MOST_DRAFTS) {
                        machine.drafts[DraftKey("desk", "row$it")] = Draft("other")
                    }
                "archive" -> fake.archive("s")
                "remove" -> fake.removeSession("s")
                "restart" -> fake.restart()
                "drop" -> fake.drop()
                "agent" -> fake.change(FakeMachine.session("s", agent = "other"))
            }
            run()
            fake.piece("late", 1)
            fake.ended()
            run()
            assertTrue(case, sent.isEmpty())
            assertFalse(case, owner.dictating)
            when (case) {
                "edit" -> assertEquals("edited", owner.draft.text)
                "evict" -> assertTrue(owner.draft.empty)
                "agent" -> assertEquals("before x late", owner.draft.text)
                else -> assertSame(case, previous, owner.draft)
            }
            if (case == "overflow" || case == "revision")
                assertTrue(owner.failure!!.contains("100,001"))
            machine.cancel()
        }
    }

    @Test
    fun leavingFinishesInTheOldDraft() = runTest {
        with(Rig(this)) {
            open()
            press()
            controller.stop(owner)
            machine.selected.value = "other"
            run()
            val other = checkNotNull(machine.composer)
            other.input.edit("new")
            fake.piece("old")
            fake.ended()
            run()
            assertEquals("new", other.draft.text)
            assertEquals("old", owner.draft.text)
            assertTrue(sent.isEmpty())
        }
    }

    @Test
    fun unsuccessfulEndsNeverSend() = runTest {
        for (reason in listOf("cancelled", "limit", "too_slow", "failed")) with(Rig(this)) {
            open()
            fake.dictation.begin = fake.dictation.begin.changed { put("liveText", false) }
            press()
            preview("ignored", "?")
            assertNull(active.preview)
            fake.piece("stay")
            controller.stop(owner)
            fake.ended(reason, "warning")
            run()
            assertTrue(sent.isEmpty())
            assertEquals("stay", owner.draft.text)
            assertEquals("warning", owner.cleanUpFailure)
            assertEquals(
                when (reason) {
                    "cancelled" -> null
                    "limit" -> "Dictation stops after 10 minutes."
                    else -> "error $reason"
                },
                owner.failure,
            )
            machine.cancel()
        }
    }

    @Test
    fun aFailedEngineAndTheFallbackOfTheCloudSayWhy() = runTest {
        with(Rig(this)) {
            open()
            press()
            controller.cancel(owner)
            fake.ended("cancelled")
            run()
            val starts = mic.starts
            state {
                putJsonObject("engine") {
                    put("state", "failed")
                    put("message", "engine\nfailed")
                }
            }
            press()
            assertEquals("engine failed", owner.failure)
            assertEquals(starts, mic.starts)
            state {
                put("models", JsonArray(emptyList()))
                putJsonObject("engine") {
                    put("state", "failed")
                    put("message", "error")
                }
                putJsonObject("cloud") {
                    put("provider", "groq")
                    put("cloudFallback", true)
                    put("customAddress", JsonNull)
                    put("providers", JsonArray(emptyList()))
                    putJsonObject("voiceDetection") { put("state", "absent") }
                }
            }
            fake.dictation.begin = fake.dictation.begin.changed { put("model", "cloud.groq") }
            for (code in
                listOf("cloud_key_missing", "cloud_consent_needed", "dictation_busy", "other")) {
                fake.failNext("dictation.begin", code, "bad\nreply")
                press()
                assertEquals(mic.starts, mic.releases)
                assertEquals(
                    when (code) {
                        "dictation_busy" -> "Another dictation is running on desk."
                        "other" -> "bad reply"
                        else -> "Finish cloud dictation setup in Settings, Dictation."
                    },
                    owner.failure,
                )
            }
            press()
            assertEquals("cloud.groq", active.model)
            fake.speech("notice") { put("text", "fallback") }
            run()
            assertEquals("local", active.model)
            assertEquals("fallback", active.notice)
            assertTrue(owner.draft.empty)
            controller.cancel(owner)
        }
    }

    @Test
    fun noStartWithoutNegotiationAndMissingModelRechecksTheSelection() = runTest {
        with(Rig(this)) {
            open(false)
            press()
            assertTrue(fake.params("dictation.subscribe").isEmpty())
            assertEquals(0, mic.starts)
            fake.drop()
            fake.features = listOf("dictation")
            fake.connect()
            run()
            fake.failNext("dictation.begin", "model_missing", "missing")
            press()
            assertEquals("nano", controller.firstTalk?.model?.id)
            assertNull(controller.firstTalk?.downloading)
            assertEquals(1, mic.releases)
            assertTrue(fake.params("dictation.audio").isEmpty())
        }
    }

    @Test
    fun previewOnlyTracksTheNextPieceAndSkippedCleanupIsSilent() = runTest {
        with(Rig(this)) {
            open()
            press()
            fake.piece("first")
            preview("current", "?", 1)
            preview("old", "", 0)
            preview("later", "", 2)
            assertEquals("current", active.preview?.committed)
            fake.ended()
            run()
            assertNull(owner.cleanUpFailure)
            assertNull(owner.failure)
        }
    }

    @Test
    fun revisionAtLimitFitsButOneNewSpaceOverflows() = runTest {
        with(Rig(this)) {
            open()
            owner.draft = Draft("z".repeat(99998))
            press()
            fake.piece("!")
            fake.piece("!!", revise = true)
            fake.ended()
            run()
            assertEquals(100000, owner.draft.text.length)
            assertNull(owner.failure)
            owner.draft = Draft("z".repeat(99999))
            press()
            fake.piece("!")
            run()
            val before = owner.draft
            fake.piece("x", revise = true)
            run()
            assertSame(before, owner.draft)
            assertTrue(owner.failure!!.contains("100,001"))
            assertEquals(1, fake.params("dictation.cancel").size)
        }
    }

    @Test
    fun extraPressesAndStaleConnectionsNeverRestartCapture() = runTest {
        with(Rig(this)) {
            open()
            val source = checkNotNull(machine.connection)
            val gate = fake.hold("dictation.subscribe")
            press()
            press()
            gate.complete(Unit)
            run()
            assertEquals(0, mic.starts)
            press()
            press()
            press()
            assertEquals(1, mic.starts)
            assertEquals(1, mic.releases)
            assertEquals(1, fake.params("dictation.finish").size)
            fake.ended()
            fake.drop()
            run()
            controller.toggle(owner, source, mic) { true }
            fake.connect()
            run()
            controller.toggle(owner, source, mic) { true }
            run()
            assertEquals(1, mic.starts)
            assertEquals(1, fake.params("dictation.subscribe").size)
        }
    }

    @Test
    fun refusedFinishCannotSendEvenAfterALateEnd() = runTest {
        with(Rig(this)) {
            open()
            press()
            fake.piece("review")
            fake.failNext("dictation.finish", "bad", "refused")
            controller.stop(owner)
            run()
            fake.ended()
            run()
            assertTrue(sent.isEmpty())
            assertEquals("review", owner.draft.text)
            assertEquals("refused", owner.failure)
        }
    }

    @Test
    fun lostReplyBeforeStateChangeShowsDictationLoss() = runTest {
        for (lost in listOf("subscribe", "begin", "audio", "finish")) with(
            Rig(this) { fake ->
                object : MachineLink by fake {
                    override suspend fun callOn(
                        connection: Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject {
                        if (method == "dictation.$lost") throw ConnectionEndedException("gone")
                        return fake.callOn(connection, method, params)
                    }
                }
            }
        ) {
            open()
            press()
            if (lost == "audio") assertTrue(mic.samples(shortArrayOf(1)))
            if (lost == "finish") controller.stop(owner)
            run()
            assertEquals(lost, "Lost the connection to desk. Dictation stopped.", owner.failure)
            assertEquals(mic.starts, mic.releases)
            assertTrue(sent.isEmpty())
        }
    }

    @Test
    fun allRecordingExitsCancelEveryBlockedAudioCall() = runTest {
        for (exit in listOf("cancel", "failure", "end", "disconnect")) {
            val writer = kotlinx.coroutines.CompletableDeferred<Unit>()
            var queued = 0
            with(
                Rig(this) { fake ->
                    object : MachineLink by fake {
                        override suspend fun callOn(
                            connection: Connected,
                            method: String,
                            params: JsonObject,
                        ): JsonObject {
                            if (method == "dictation.audio") {
                                queued++
                                try {
                                    writer.await()
                                } finally {
                                    queued--
                                }
                            }
                            return fake.callOn(connection, method, params)
                        }
                    }
                }
            ) {
                open()
                press()
                repeat(10) { assertTrue(mic.samples(shortArrayOf(1))) }
                run()
                assertEquals(10, queued)
                when (exit) {
                    "cancel" -> controller.cancel(owner)
                    "failure" -> fake.piece("gap", 2)
                    "end" -> fake.ended("failed")
                    "disconnect" -> fake.drop()
                }
                run()
                assertEquals(exit, 0, queued)
                writer.complete(Unit)
                run()
                assertTrue(fake.params("dictation.audio").isEmpty())
                assertEquals(1, mic.releases)
            }
        }
    }

    @Test
    fun cancelBeforeBeginAcceptsOnlyTheLateCleanupSummary() = runTest {
        with(Rig(this)) {
            open()
            val gate = fake.hold("dictation.begin")
            press()
            controller.cancel(owner)
            gate.complete(Unit)
            run()
            assertEquals(1, fake.params("dictation.cancel").size)
            fake.piece("ignored")
            fake.ended("cancelled", "warning")
            run()
            assertEquals("", owner.draft.text)
            assertEquals("warning", owner.cleanUpFailure)
            assertEquals(1, mic.releases)
        }
    }

    @Test
    fun aNewSessionTakesDictatedTextAndWaitsToStart() = runTest {
        with(Rig(this)) {
            open()
            val form = machine.newSession
            form.open(null)
            run()
            form.input.change(TextFieldValue("fix  now", TextRange(4)))
            val connection = checkNotNull(machine.connection)
            controller.toggle(form, connection, mic) { true }
            run()
            assertTrue(form.dictating)
            assertEquals(
                beginDictation("p", "fake").params,
                fake.params("dictation.begin").single(),
            )
            form.input.change(TextFieldValue("fix  soon", TextRange(4)))
            fake.piece("the search")
            run()
            assertEquals("fix the search soon", form.draft.text)
            val snapshot = fake.directory.snapshot.value
            fun choices() = form.choices(snapshot, snapshot.projectList(null))
            form.start(connection, choices())
            run()
            assertTrue(fake.params("sessions.start").isEmpty())
            controller.stop(form)
            run()
            fake.ended()
            run()
            assertFalse(form.dictating)
            form.start(connection, choices())
            run()
            assertEquals(
                "fix the search soon",
                sent.single().getValue("text").jsonPrimitive.content,
            )
        }
    }

    private fun Rig.finishAndSend(chosen: SendAction = SendAction.SEND) {
        val connection = checkNotNull(machine.connection)
        controller.finishAndSend(owner) { owner.sendWritten(chosen) { 7 } }
        run()
    }

    private fun Rig.sentTexts() = sent.map { it.getValue("text").jsonPrimitive.content }

    @Test
    fun aQueueUpdateDuringSubscriptionKeepsDictationWithTheEdit() = runTest {
        for (cancel in listOf(false, true)) with(Rig(this)) {
            fake.features += QUEUE_EDITS
            open()
            fake.setQueue("s", listOf(queued()))
            run()
            owner.draft = Draft("earlier")
            owner.edit("one", Draft("next"))
            val gate = fake.hold("dictation.subscribe")
            press()
            fake.setQueue("s", emptyList())
            run()
            assertEquals("one", owner.editing)
            if (cancel) {
                controller.cancel(owner)
                assertNull(owner.editing)
                assertEquals("earlier", owner.draft.text)
            }
            gate.complete(Unit)
            run()
            if (!cancel) {
                fake.piece("today")
                run()
                finishAndSend(SendAction.SAVE)
                fake.ended()
                run()
                assertTrue(sent.isEmpty())
                assertTrue(fake.params("sessions.editQueued").isEmpty())
                assertNull(owner.editing)
                assertTrue(owner.draft.text.startsWith("next today"))
                assertTrue(owner.draft.text.endsWith("earlier"))
            }
            machine.cancel()
        }
    }

    @Test
    fun aMatchingSaveWaitsForDictationBeforeClosingTheEdit() = runTest {
        for (more in listOf(true, false)) with(Rig(this)) {
            fake.features += listOf(QUEUE_EDITS, QUEUE_REVISIONS)
            open()
            fake.setQueue("s", listOf(queued()))
            run()
            owner.edit("one", Draft("next"))
            owner.input.edit("mine")
            fake.failNext("sessions.editQueued", "timeout", "Reply lost.")
            owner.send(machine.connection, owner.draft, "fake", SendAction.SAVE)
            run()
            val gate = if (more) fake.hold("dictation.subscribe") else null
            press()
            fake.setQueue("s", listOf(queued(text = "mine").changed { put("revision", 1) }))
            run()
            assertEquals("one", owner.editing)
            gate?.complete(Unit)
            run()
            if (more) {
                fake.piece("today")
                run()
            }
            controller.stop(owner)
            run()
            fake.ended()
            run()
            if (more) {
                assertTrue(owner.draft.text.contains("today"))
                assertEquals("one", owner.editing)
            } else assertNull(owner.editing)
            machine.cancel()
        }
    }

    @Test
    fun aDictatedRetryUsesTheRevisionShownWhenSaveWasPressed() = runTest {
        with(Rig(this)) {
            fake.features += listOf(QUEUE_EDITS, QUEUE_REVISIONS)
            open()
            suspend fun update(revision: Int) {
                val entry = queued(text = "version $revision").changed { put("revision", revision) }
                fake.setQueue("s", listOf(entry))
                run()
            }
            update(1)
            owner.edit("one", Draft("mine"), revision = 1)
            update(2)
            fake.failNext("sessions.editQueued", "conflict", "Message changed.")
            owner.send(machine.connection, owner.draft, "fake", SendAction.SAVE)
            run()
            assertTrue(owner.editConflict)
            press()
            fake.piece("today")
            run()
            finishAndSend(SendAction.SAVE)
            assertTrue(owner.sendsWhenWritten)
            update(3)
            fake.failNext("sessions.editQueued", "conflict", "Message changed.")
            fake.ended()
            run()
            val edits = fake.params("sessions.editQueued")
            assertEquals(JsonPrimitive(2), edits[1]["revision"])
            assertTrue(owner.draft.text.contains("today"))
            assertEquals("one", owner.editing)
            owner.send(machine.connection, owner.draft, "fake", SendAction.SAVE)
            run()
            assertEquals(JsonPrimitive(3), fake.params("sessions.editQueued").last()["revision"])
        }
    }

    @Test
    fun cancellingTheChangeOfASentMessageEndsItsDictationAtOnce() = runTest {
        with(Rig(this)) {
            open()
            owner.draft = Draft("aside")
            owner.editSent("u1", ItemContent.User("earlier"))
            press()
            fake.piece("today")
            run()
            assertTrue(owner.draft.text.contains("today"))
            owner.cancelReplacing()
            assertFalse(owner.dictating)
            assertEquals(1, mic.releases)
            assertNull(owner.replacing)
            fake.piece("late", 1)
            fake.ended("cancelled")
            run()
            assertEquals("aside", owner.draft.text)
            assertNull(owner.failure)
        }
    }

    @Test
    fun aDictatedSaveNeverSendsANewMessageAfterTheEditEnds() = runTest {
        for (late in listOf(false, true)) with(Rig(this)) {
            fake.features += QUEUE_EDITS
            open()
            fake.setQueue("s", listOf(queued()))
            run()
            if (late) owner.draft = Draft("earlier")
            owner.edit("one", Draft("next"))
            press()
            if (!late) {
                fake.piece("today")
                run()
            }
            finishAndSend(SendAction.SAVE)
            assertTrue(owner.sendsWhenWritten)
            fake.setQueue("s", listOf(queued(kind = "steer")))
            run()
            assertFalse(owner.sendsWhenWritten)
            if (late) {
                fake.piece("today")
                run()
            }
            fake.ended()
            run()
            assertNull(owner.editing)
            assertTrue(sent.isEmpty())
            assertTrue(fake.params("sessions.editQueued").isEmpty())
            assertTrue(owner.draft.text.contains("today"))
            if (late) assertTrue(owner.draft.text.contains("earlier"))
            machine.cancel()
        }
    }

    @Test
    fun sendWritesTheLastWordsAndSendsThemOnce() = runTest {
        for (away in listOf(false, true)) with(Rig(this)) {
            open()
            press()
            fake.piece("fix")
            run()
            finishAndSend()
            finishAndSend()
            assertTrue(owner.sendsWhenWritten)
            assertEquals("Writing, then sending…", owner.listening())
            assertEquals(1, mic.releases)
            if (away) {
                machine.selected.value = "other"
                run()
            }
            fake.piece("the search", 1)
            run()
            assertTrue(sent.isEmpty())
            fake.ended()
            run()
            assertEquals(listOf("fix the search"), sentTexts())
            assertEquals("s", sent.single().getValue("session").jsonPrimitive.content)
            assertTrue(owner.draft.empty)
            assertNull(owner.failure)
            assertEquals(!away, owner.sent != null)
            machine.cancel()
        }
    }

    @Test
    fun cancelAfterSendWithdrawsWordsButAnUnexpectedDisconnectKeepsThem() = runTest {
        for (drop in listOf(false, true)) with(Rig(this)) {
            open()
            press()
            fake.piece("stay")
            preview("discard", " this", 1)
            finishAndSend()
            if (drop) fake.drop()
            controller.cancel(owner)
            if (!drop) fake.ended("cancelled")
            run()
            assertTrue(sent.isEmpty())
            assertEquals(if (drop) "stay" else "", owner.draft.text)
            if (drop) assertEquals("Lost the connection to desk. Dictation stopped.", owner.failure)
            else assertNull(owner.failure)
        }
    }

    @Test
    fun whatCannotBeSentStaysInTheBoxAndSaysSo() = runTest {
        val lines =
            mapOf(
                "silence" to "Nothing was understood, so nothing was sent.",
                "failed" to "error failed. Nothing was sent.",
                "limit" to "Dictation stops after 10 minutes. Nothing was sent.",
                "edited" to "The message changed, so nothing was sent.",
                "drop" to "Lost the connection to desk. Dictation stopped. Nothing was sent.",
            )
        for ((case, line) in lines) with(Rig(this)) {
            open()
            owner.input.edit("typed")
            press()
            if (case != "silence") fake.piece("words")
            run()
            finishAndSend()
            when (case) {
                "edited" -> {
                    owner.draft = Draft("other")
                    fake.ended()
                }
                "drop" -> fake.drop()
                "silence" -> fake.ended()
                else -> fake.ended(case)
            }
            run()
            assertTrue(case, sent.isEmpty())
            assertEquals(case, line, owner.failure)
            assertTrue(case, owner.draft.text.isNotEmpty())
            machine.cancel()
        }
    }

    @Test
    fun sendBeforeTheMicrophoneOpensSaysThatNothingWasUnderstood() = runTest {
        with(Rig(this)) {
            open()
            val gate = fake.hold("dictation.subscribe")
            press()
            finishAndSend()
            assertFalse(owner.dictating)
            assertEquals("Nothing was understood, so nothing was sent.", owner.failure)
            gate.complete(Unit)
            run()
            assertEquals(0, mic.starts)
        }
    }

    @Test
    fun aTurnThatStartsWhileTheWordsAreWrittenIsSteered() = runTest {
        with(Rig(this)) {
            open()
            fake.setQueue("s", emptyList())
            run()
            press()
            finishAndSend()
            fake.play("s", Turn.APPROVAL)
            fake.piece("also this")
            fake.ended()
            run()
            assertEquals(
                sendMessage("s", "also this", Delivery.STEER).params,
                sent.single(),
            )
        }
    }

    @Test
    fun aFolderChosenWhileSpeakingIsWhereSendGoes() = runTest {
        with(Rig(this)) {
            open()
            val form = machine.newSession
            form.open(null)
            fake.change(FakeMachine.project("elsewhere", path = "/elsewhere"))
            run()
            controller.toggle(form, checkNotNull(machine.connection), mic) { true }
            run()
            form.chooseProject("elsewhere")
            var submitted = 0
            controller.finishAndSend(form) {
                submitted++
                true
            }
            fake.piece("spoken")
            fake.ended()
            run()
            assertEquals(1, submitted)
            assertNull(form.failure)
        }
    }

    @Test
    fun changingTheNewSessionFolderWhileWritingWithdrawsTheStart() = runTest {
        with(Rig(this)) {
            open()
            val form = machine.newSession
            form.open(null)
            run()
            val connection = checkNotNull(machine.connection)
            form.input.edit("Typed")
            controller.toggle(form, connection, mic) { true }
            run()
            assertTrue(form.dictating)
            var submitted = false
            controller.finishAndSend(form) {
                submitted = true
                true
            }
            fake.change(FakeMachine.project("elsewhere", path = "/elsewhere"))
            run()
            form.chooseProject("elsewhere")
            assertEquals("elsewhere", form.place?.project)
            fake.piece("and spoken")
            fake.ended()
            run()
            assertFalse(submitted)
            assertFalse(form.dictating)
            assertEquals("Typed and spoken", form.draft.text)
            assertEquals("The message changed, so nothing was sent.", form.failure)
        }
    }

    @Test
    fun sendStartsANewSessionOnceTheWordsAreWritten() = runTest {
        with(Rig(this)) {
            open()
            val form = machine.newSession
            form.open(null)
            run()
            val connection = checkNotNull(machine.connection)
            controller.toggle(form, connection, mic) { true }
            run()
            controller.finishAndSend(form) {
                val snapshot = fake.directory.snapshot.value
                form.start(connection, form.choices(snapshot, snapshot.projectList(null)))
            }
            fake.piece("begin here")
            run()
            assertTrue(fake.params("sessions.start").isEmpty())
            fake.ended()
            run()
            assertEquals(1, fake.params("sessions.start").size)
            assertEquals(listOf("begin here"), sentTexts())
        }
    }
}
