package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.dictation.Microphone
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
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
            if (supported) fake.features = listOf("dictation")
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
    fun previewsAndRevisionsStayOnTheOriginalSelectionAfterDone() = runTest {
        with(Rig(this)) {
            open()
            owner.input.change(TextFieldValue("hi xxthere", TextRange(3, 5)))
            owner.draft =
                Draft(
                    owner.draft.text,
                    attachments = listOf(Attachment("a", AttachmentKind.FILE, "file", 1, null)),
                )
            press()
            assertFalse(owner.canRecover)
            owner.input.edit("ignored")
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
            assertFalse(owner.dictating)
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
    fun localReadinessDownloadOwnershipAndCloudFallback() = runTest {
        with(Rig(this)) {
            open()
            fun local(status: String): JsonObject {
                val model = fake.dictation.state.getValue("models").jsonArray.single().jsonObject
                return model.changed {
                    putJsonObject("download") {
                        put("state", status)
                        put("received", 12)
                        put("total", 1234)
                        put("code", "failed")
                        put("message", "failed download")
                    }
                }
            }
            fun JsonObjectBuilder.models(status: String) =
                put("models", JsonArray(listOf(local(status))))
            fake.dictation.state = fake.dictation.state.changed { models("downloading") }
            press()
            val joined = checkNotNull(controller.offer(owner))
            assertFalse(controller.ours(joined))
            controller.download(owner, joined, true)
            controller.download(owner, joined, false)
            run()
            assertTrue(fake.params("dictation.cancelDownload").isEmpty())
            assertTrue(fake.params("dictation.download").isEmpty())
            state { models("failed") }
            val failed = checkNotNull(controller.offer(owner))
            assertEquals("failed download", failed.download.message)
            controller.download(owner, failed, false)
            controller.download(owner, failed, false)
            run()
            assertEquals(
                downloadDictation("nano").params,
                fake.params("dictation.download").single(),
            )
            state { models("downloading") }
            val download = checkNotNull(controller.offer(owner))
            assertTrue(controller.ours(download))
            controller.download(owner, download, true)
            run()
            assertEquals(
                cancelDictationDownload("nano").params,
                fake.params("dictation.cancelDownload").single(),
            )
            state {
                models("ready")
                putJsonObject("engine") {
                    put("state", "failed")
                    put("message", "engine\nfailed")
                }
            }
            assertNull(controller.offer(owner))
            press()
            assertEquals("engine failed", owner.failure)
            assertEquals(0, mic.starts)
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
            assertEquals("nano", controller.offer(owner)?.id)
            assertEquals(1, mic.releases)
            assertTrue(fake.params("dictation.audio").isEmpty())
        }
    }

    @Test
    fun pendingDownloadSurvivesAnUnchangedSnapshot() = runTest {
        for (status in listOf("absent", "failed")) with(Rig(this)) {
            open()
            val model = fake.dictation.state.getValue("models").jsonArray.single().jsonObject
            fun snapshot(state: String) =
                fake.dictation.state.changed {
                    put(
                        "models",
                        JsonArray(
                            listOf(
                                model.changed {
                                    putJsonObject("download") {
                                        put("state", state)
                                        put("code", "failed")
                                        put("message", "try again")
                                        put("received", 1)
                                        put("total", 100)
                                    }
                                }
                            )
                        ),
                    )
                }
            fake.dictation.state = snapshot(status)
            press()
            val gate = fake.hold("dictation.download")
            controller.download(owner, checkNotNull(controller.offer(owner)), false)
            run()
            fake.emit(Event("dictation.changed", snapshot(status)))
            run()
            gate.complete(Unit)
            run()
            fake.emit(Event("dictation.changed", snapshot("downloading")))
            run()
            val progress = checkNotNull(controller.offer(owner))
            assertTrue(controller.ours(progress))
            controller.download(owner, progress, true)
            run()
            assertEquals(1, fake.params("dictation.cancelDownload").size)
            fake.emit(Event("dictation.changed", snapshot("absent")))
            run()
            assertFalse(controller.ours(progress))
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
            form.edit("ignored")
            fake.piece("the search")
            run()
            assertEquals("fix the search now", form.draft.text)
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
            assertEquals("fix the search now", sent.single().getValue("text").jsonPrimitive.content)
        }
    }

    private fun Rig.finishAndSend(chosen: SendAction = SendAction.SEND) {
        val connection = checkNotNull(machine.connection)
        controller.finishAndSend(owner) { owner.sendWritten(connection, chosen) { 7 } }
        run()
    }

    private fun Rig.sentTexts() = sent.map { it.getValue("text").jsonPrimitive.content }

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
    fun cancelAfterSendKeepsTheWordsAndSendsNothing() = runTest {
        with(Rig(this)) {
            open()
            press()
            fake.piece("stay")
            run()
            finishAndSend()
            controller.cancel(owner)
            fake.ended("cancelled")
            run()
            assertTrue(sent.isEmpty())
            assertEquals("stay", owner.draft.text)
            assertNull(owner.failure)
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
