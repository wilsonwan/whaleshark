package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun queued(
    id: String = "one",
    text: String = "next",
    kind: String = "follow-up",
    files: Boolean = false,
) = buildJsonObject {
    put("id", id)
    put("text", text)
    put("kind", kind)
    put("at", 1)
    if (files)
        putJsonArray("attachments") {
            addJsonObject {
                put("id", "Z")
                put("name", "a\u202e.png")
                put("size", 1234)
                put("mediaType", "image/png")
                put("kind", "image")
            }
            addJsonObject {
                put("id", "A")
                put("name", "log")
                put("size", 12)
                put("mediaType", JsonNull)
                put("kind", "file")
            }
        }
}

class QueueStateTest {
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private val controls
        get() = checkNotNull(machine.composer)

    private val connection
        get() = checkNotNull(machine.connection)

    private val queue
        get() = machine.queue.current(controls, connection)

    private val rows
        get() = (queue as SessionResult.Success).value

    private val sends
        get() = fake.params("sessions.send")

    private val removals
        get() = fake.params("sessions.unqueue")

    private val reads
        get() = fake.params("sessions.queue")

    private suspend fun TestScope.open(
        entries: List<JsonObject>? = listOf(queued()),
        link: (FakeMachine) -> MachineLink = { it },
        setup: suspend FakeMachine.() -> Unit = {},
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s"),
                    FakeMachine.session("other"),
                ),
            )
        fake.connect()
        fake.capabilities("images", "files", "steer")
        if (entries != null) fake.setQueue("s", entries)
        fake.setup()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        machine =
            MachineSessions(link(fake), "office", backgroundScope, MutableStateFlow(null), worker)
        machine.selected.value = "s"
        testScheduler.runCurrent()
    }

    private fun act(action: QueueAction, entry: QueueEntry = rows.single()) =
        controls.unqueue(connection, "fake", entry, action)

    private fun send(action: SendAction = SendAction.SEND, draft: Draft = controls.draft) =
        controls.send(connection, draft, "fake", action)

    @Test
    fun queuedEditSavesThePastedFileAlongsideEarlierFiles() = runTest {
        openEditable(listOf(queued(files = true)))
        act(QueueAction.EDIT)
        testScheduler.runCurrent()
        val long = "paste".repeat(1001)
        val input = controls.input
        input.moveCaret(4)
        input.type(TextFieldValue("next$long", TextRange(4 + long.length)))
        testScheduler.runCurrent()
        assertEquals("next", input.draft.text)
        assertEquals(3, input.draft.attachments.size)
        assertTrue(controls.sendWritten(SendAction.STEER) { 0 })
        testScheduler.runCurrent()
        assertEquals(
            listOf("Z", "A", "upload-1"),
            edits.single().getValue("attachments").jsonArray.map { it.jsonPrimitive.content },
        )
    }

    @Test
    fun versionsCoalesceEvenWhenTheCountIsUnchanged() = runTest {
        lateinit var held: CompletableDeferred<Unit>
        open { held = hold("sessions.queue") }
        assertNull(queue)
        for (n in 1..5) {
            fake.setQueue("s", listOf(queued(text = "revision $n")))
            testScheduler.runCurrent()
            assertNull(queue)
            assertEquals(1, reads.size)
        }
        val latest = fake.hold("sessions.queue")
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(List(2) { readQueue("s").params }, reads)
        assertNull(queue)
        latest.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("revision 5", rows.single().text)
        fake.play("s", Turn.REPLY)
        testScheduler.runCurrent()
        assertEquals(2, reads.size)
        val old = rows.single()
        fake.setQueue("s", listOf(queued(text = "revision 5")))
        testScheduler.runCurrent()
        act(QueueAction.EDIT, old)
        assertFalse(controls.busy(Operation.UNQUEUE))
        assertNotSame(old, rows.single())
        fake.setQueue("s", emptyList())
        testScheduler.runCurrent()
        assertTrue(rows.isEmpty())
        assertEquals(4, reads.size)
    }

    @Test
    fun onlyTheOpenSessionOwnsAListAndReturningRequiresAFreshRead() = runTest {
        lateinit var first: CompletableDeferred<Unit>
        open {
            setQueue("other", listOf(queued("other")))
            first = hold("sessions.queue")
        }
        machine.selected.value = "other"
        testScheduler.runCurrent()
        assertEquals("other", rows.single().id)
        machine.selected.value = "s"
        testScheduler.runCurrent()
        assertNull(queue)
        assertEquals(2, reads.size)
        first.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(3, reads.size)
        assertEquals("one", rows.single().id)
        machine.selected.value = null
        testScheduler.runCurrent()
        machine.selected.value = "s"
        testScheduler.runCurrent()
        assertEquals(4, reads.size)
    }

    @Test
    fun aLateReplyCannotRepopulateANewConnectionOrEpoch() = runTest {
        for (restart in listOf(false, true)) {
            val late = CompletableDeferred<Unit>()
            open(
                link = { link ->
                    object : MachineLink by link {
                        override suspend fun callOn(
                            connection: Connected,
                            method: String,
                            params: JsonObject,
                        ): JsonObject {
                            val reply = link.callOn(connection, method, params)
                            if (method == "sessions.queue") late.await()
                            return reply
                        }
                    }
                }
            )
            val old = connection
            if (restart) fake.restart()
            else {
                fake.drop()
                fake.connect()
            }
            fake.failNext("sessions.queue", "internal", "new read failed")
            testScheduler.runCurrent()
            assertNotSame(old, connection)
            assertNull(queue)
            late.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(2, reads.size)
            assertEquals("new read failed", (queue as SessionResult.Failure).message)
            machine.queue.refresh(controls, old)
            testScheduler.runCurrent()
            assertEquals(2, reads.size)
            machine.cancel()
        }
    }

    @Test
    fun noSummaryNoQueueAndNoRunningSend() = runTest {
        open(null) { play("s", Turn.QUESTION) }
        assertTrue(reads.isEmpty())
        controls.draft = Draft("hello")
        for (action in SendAction.entries) {
            send(action)
            assertFalse(controls.busy(Operation.SEND))
        }
        assertTrue(sends.isEmpty())
        fake.setQueue("s", emptyList())
        testScheduler.runCurrent()
        assertEquals(1, reads.size)
        fake.change(conversation(state = "working"))
        testScheduler.runCurrent()
        assertNull(queue)
        send(SendAction.STEER)
        assertFalse(controls.busy(Operation.SEND))
    }

    @Test
    fun staleTapsAndNonFollowUpsDoNotStartWork() = runTest {
        open(listOf(queued(), queued("two", kind = "future"), queued("three", kind = "steer")))
        val entry = rows.first()
        for (row in rows.drop(1)) for (action in QueueAction.entries) {
            act(action, row)
            assertFalse(controls.busy(Operation.UNQUEUE))
        }
        controls.unqueue(connection, "other", entry, QueueAction.EDIT)
        assertFalse(controls.busy(Operation.UNQUEUE))
        controls.draft = Draft("text")
        assertFalse(controls.send(connection, controls.draft, "other", SendAction.SEND))
        val current = controls
        machine.selected.value = "other"
        current.unqueue(connection, "fake", entry, QueueAction.REMOVE)
        assertFalse(current.busy(Operation.UNQUEUE))
        testScheduler.runCurrent()
        assertTrue(sends.isEmpty() && removals.isEmpty())
    }

    private suspend fun TestScope.changeTarget(change: String) {
        when (change) {
            "session" -> machine.selected.value = "other"
            "agent",
            "turn" ->
                launch {
                    val agent = if (change == "agent") "next" else "fake"
                    val state = if (change == "turn") "working" else "idle"
                    fake.change(
                        conversation(agent, state).sessionData {
                            putJsonObject("queue") {
                                put("version", 1)
                                put("count", 1)
                            }
                        }
                    )
                }
            "connection" -> {
                fake.drop()
                fake.connect()
            }
            "epoch" -> fake.restart()
            "offline" -> fake.drop()
            "version" -> launch { fake.setQueue("s", listOf(queued())) }
            "capabilities" -> {
                fake.capabilities()
                machine.agents.refresh(connection)
            }
            else -> error(change)
        }
        testScheduler.runCurrent()
    }

    private val replacements =
        listOf("session", "agent", "connection", "epoch", "offline", "turn", "capabilities")

    @Test
    fun removalRechecksItsInputsOnTheWorker() = runTest {
        for (change in replacements + "version") {
            open(listOf(queued(files = true)))
            val original = controls
            worker.paused = true
            act(QueueAction.SEND_NOW)
            assertTrue(controls.reserved)
            testScheduler.runCurrent()
            changeTarget(change)
            worker.resume()
            testScheduler.runCurrent()
            assertFalse(change, original.reserved)
            assertTrue(change, sends.isEmpty() && removals.isEmpty())
            machine.cancel()
        }
    }

    @Test
    fun startingAfterUnqueueRequiresTheSameIdleTargetAndCapabilities() = runTest {
        for (change in replacements) {
            open(listOf(queued(files = true)))
            val original = controls
            val held = fake.hold("sessions.unqueue")
            act(QueueAction.SEND_NOW)
            testScheduler.runCurrent()
            assertTrue(original.reserved)
            changeTarget(change)
            held.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(change, 1, removals.size)
            assertTrue(change, sends.isEmpty())
            assertFalse(change, original.reserved)
            assertEquals("next", original.draft.text)
            assertEquals(listOf("Z", "A"), original.draft.attachments.map { it.id })
            assertNotNull(original.failure)
            if (change == "session") assertTrue(controls.draft.empty)
            machine.cancel()
        }
    }

    @Test
    fun fullOrOccupiedDraftBlocksEditAndSendNowButNotRemove() = runTest {
        open(listOf(queued(files = true)))
        for (draft in
            listOf(
                Draft("existing"),
                Draft("", 100001),
                Draft(" "),
                Draft(attachments = rows.single().attachments),
            )) {
            controls.draft = draft
            for (action in listOf(QueueAction.EDIT, QueueAction.SEND_NOW)) {
                act(action)
                assertFalse(controls.busy(Operation.UNQUEUE))
                assertSame(draft, controls.draft)
            }
        }
        controls.draft = Draft()
        val others = List(MOST_DRAFTS) { DraftKey("elsewhere", "s$it") }
        for (key in others) machine.drafts[key] = Draft("keep")
        act(QueueAction.EDIT)
        act(QueueAction.SEND_NOW)
        testScheduler.runCurrent()
        assertTrue(removals.isEmpty())
        for (key in others) assertEquals("keep", machine.drafts[key].text)
        controls.draft = Draft("retain")
        val held = fake.hold("sessions.unqueue")
        repeat(2) { act(QueueAction.REMOVE) }
        testScheduler.runCurrent()
        assertEquals(listOf(unqueueMessage("s", "one").params), removals)
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("retain", controls.draft.text)
        assertTrue(sends.isEmpty())
        assertTrue(rows.isEmpty())
    }

    @Test
    fun reservationSurvivesNewDraftsAndCannotReplaceProtectedStartSlots() = runTest {
        open(listOf(queued(text = "", files = true)))
        val drafts = machine.drafts
        val source = DraftKey("office", null)
        drafts[source] = Draft("first")
        val start = drafts.Start(source)
        start.created("s")
        act(QueueAction.EDIT)
        assertFalse(controls.reserved)
        start.created("other")
        val destination = DraftKey("office", "other")
        drafts[destination] = Draft("occupied")
        val held = fake.hold("sessions.unqueue")
        act(QueueAction.EDIT)
        assertTrue(controls.reserved)
        controls.draft = Draft("replacement")
        act(QueueAction.REMOVE)
        repeat(40) { drafts[DraftKey("elsewhere", "$it")] = Draft("other") }
        assertTrue(controls.draft.empty)
        testScheduler.runCurrent()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, removals.size)
        assertFalse(controls.reserved)
        assertTrue(controls.draft.sendable)
        assertEquals(2, controls.draft.attachments.size)
        assertEquals("first", drafts[source].text)
        assertEquals("occupied", drafts[destination].text)
        start.close()
    }

    @Test
    fun aMessageOnItsWayDoesNotBlockRecovery() = runTest {
        open()
        val held = fake.hold("sessions.send")
        controls.draft = Draft("sent")
        send()
        testScheduler.runCurrent()
        assertTrue(controls.draft.empty)
        act(QueueAction.EDIT)
        testScheduler.runCurrent()
        assertEquals("next", controls.draft.text)
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("next", controls.draft.text)
        assertEquals(1, sends.size)
    }

    @Test
    fun unqueueFailuresRefreshOnceAndOnlyALostReplyRecoversTheMessage() = runTest {
        for (code in listOf("already_sent", "not_found", "internal", "lost")) {
            open(listOf(queued(files = true)))
            val entry = rows.single()
            val gate = fake.hold("sessions.unqueue")
            if (code != "lost") fake.failNext("sessions.unqueue", code, "safe failure")
            repeat(2) { act(QueueAction.SEND_NOW, entry) }
            testScheduler.runCurrent()
            if (code == "lost") {
                assertTrue(rows.isEmpty())
                assertEquals(2, reads.size)
                fake.drop()
                fake.connect()
            }
            val reading = fake.hold("sessions.queue")
            gate.complete(Unit)
            testScheduler.runCurrent()
            act(QueueAction.EDIT, entry)
            assertFalse(controls.reserved)
            reading.complete(Unit)
            testScheduler.runCurrent()
            assertTrue(sends.isEmpty())
            assertEquals(1, removals.size)
            assertEquals(if (code == "lost") 3 else 2, reads.size)
            if (code == "lost") {
                assertTrue(controls.failure!!.contains("unknown"))
                assertTrue(controls.failure!!.contains("Check the queue"))
                assertEquals(entry.attachments, controls.draft.attachments)
                assertEquals(entry.text, controls.draft.text)
            } else {
                assertTrue(controls.draft.empty)
                assertEquals(
                    when (code) {
                        "internal" -> "safe failure"
                        "not_found" -> "That message is no longer waiting."
                        else -> "That message was already sent to the agent."
                    },
                    controls.failure,
                )
                assertEquals(entry, rows.single())
            }
            machine.cancel()
        }
    }

    @Test
    fun sendNowRecoversAfterRefusalOrLossAndNeverReplays() = runTest {
        for (code in
            listOf("session_busy", "not_found", "already_sent", "unsupported", "lost", "ok")) {
            open(listOf(queued(text = "  ", files = true)))
            val original = rows.single()
            val held = fake.hold("sessions.send")
            if (code !in listOf("lost", "ok")) fake.failNext("sessions.send", code, "refused")
            act(QueueAction.SEND_NOW)
            testScheduler.runCurrent()
            assertTrue(controls.reserved)
            controls.draft = Draft("overwrite")
            assertTrue(controls.draft.empty)
            assertEquals(
                listOf(sendMessage("s", "  ", Delivery.START, listOf("Z", "A")).params),
                sends,
            )
            if (code == "lost") fake.drop()
            held.complete(Unit)
            testScheduler.runCurrent()
            if (code == "lost") fake.connect()
            testScheduler.runCurrent()
            assertFalse(controls.reserved)
            if (code == "ok") {
                assertTrue(controls.draft.empty)
                assertNull(controls.failure)
            } else {
                assertEquals(original.attachments, controls.draft.attachments)
                assertEquals("  ", controls.draft.text)
                val failure = checkNotNull(controls.failure)
                when (code) {
                    "lost" -> assertTrue(failure.contains("unknown"))
                    "not_found" ->
                        assertTrue(failure.contains("Check the session and reattach missing files"))
                    "unsupported" -> assertEquals("The agent does not offer this.", failure)
                    else -> assertEquals("refused", failure)
                }
            }
            assertEquals(1, removals.size)
            assertEquals(1, sends.size)
            machine.cancel()
        }
    }

    private val edits
        get() = fake.params("sessions.editQueued")

    private suspend fun TestScope.openEditable(
        entries: List<JsonObject>,
        revisions: Boolean = true,
    ) {
        open(entries) {
            drop()
            features = if (revisions) listOf(QUEUE_EDITS, QUEUE_REVISIONS) else listOf(QUEUE_EDITS)
            connect()
            play("s", Turn.QUESTION)
        }
    }

    @Test
    fun aQueuedMessageKeepsItsPlaceWhileItIsChangedAndWaitsAgainAfter() = runTest {
        openEditable(listOf(queued(files = true), queued("two", "second")))
        act(QueueAction.EDIT, rows.first())
        testScheduler.runCurrent()
        assertTrue(removals.isEmpty())
        assertEquals(listOf("one", "two"), rows.map { it.id })
        assertEquals("next", controls.draft.text)
        assertEquals("one", controls.editing)
        assertFalse(controls.reserved)
        controls.draft = Draft()
        act(QueueAction.EDIT, rows.last())
        assertEquals("one", controls.editing)
        assertTrue(controls.draft.empty)
        controls.input.edit("changed")
        send(SendAction.STEER)
        testScheduler.runCurrent()
        assertTrue(sends.isEmpty())
        assertTrue(controls.sendWritten(SendAction.STEER) { 0 })
        testScheduler.runCurrent()
        assertTrue(sends.isEmpty())
        assertEquals(
            listOf(editQueuedMessage("s", "one", "changed", emptyList()).params),
            edits,
        )
        assertEquals(listOf("changed", "second"), rows.map { it.text })
        assertTrue(controls.draft.empty)
        assertNull(controls.editing)
    }

    @Test
    fun whatWasChangedStaysInTheBoxWhenTheMessageLeavesTheQueue() = runTest {
        for (case in listOf("unchanged", "changed", "not_found", "already_sent")) {
            openEditable(listOf(queued()))
            act(QueueAction.EDIT)
            if (case != "unchanged") controls.input.edit("mine")
            if (case == "not_found" || case == "already_sent") {
                fake.failNext(
                    "sessions.editQueued",
                    case,
                    "The message was already handed to the agent",
                )
                send(SendAction.SAVE)
            } else fake.setQueue("s", emptyList())
            testScheduler.runCurrent()
            assertNull(case, controls.editing)
            assertEquals(case, if (case == "unchanged") "" else "mine", controls.draft.text)
            assertEquals(
                case,
                "That message is no longer in the queue." +
                    if (case == "unchanged") "" else " Your version is still in the box.",
                controls.note,
            )
            assertNull(case, controls.failure)
            machine.cancel()
        }
    }

    @Test
    fun typingDuringSaveKeepsTheNewTextAndAdvancesTheQueuedRevision() = runTest {
        for (revisions in listOf(true, false)) {
            openEditable(listOf(queued()), revisions)
            act(QueueAction.EDIT)
            controls.input.edit("first")
            val reply = fake.hold("sessions.editQueued")
            send(SendAction.SAVE)
            testScheduler.runCurrent()
            controls.input.edit("second")
            reply.complete(Unit)
            testScheduler.runCurrent()
            assertEquals("second", controls.draft.text)
            assertEquals("one", controls.editing)

            send(SendAction.SAVE)
            testScheduler.runCurrent()
            assertEquals(if (revisions) JsonPrimitive(1) else null, edits[1]["revision"])
            assertEquals("second", rows.single().text)
            assertNull(controls.editing)
        }
    }

    @Test
    fun restoringTheOriginalTextDuringSaveKeepsItWhenTheMessageLeavesTheQueue() = runTest {
        for (revisions in listOf(true, false)) {
            openEditable(listOf(queued(text = "one")), revisions)
            act(QueueAction.EDIT)
            controls.input.edit("two")
            val reply = fake.hold("sessions.editQueued")
            send(SendAction.SAVE)
            testScheduler.runCurrent()
            controls.input.edit("one")
            reply.complete(Unit)
            testScheduler.runCurrent()
            assertEquals("two", rows.single().text)

            fake.setQueue("s", emptyList())
            testScheduler.runCurrent()
            assertNull(controls.editing)
            assertEquals("one", controls.draft.text)
        }
    }

    @Test
    fun staleEditKeepsTheDraftAndSendsTheOpenedRevision() = runTest {
        openEditable(listOf(JsonObject(queued() + ("revision" to JsonPrimitive(1)))))
        act(QueueAction.EDIT)
        val changed = queued(text = "read this", files = true)
        fake.setQueue("s", listOf(JsonObject(changed + ("revision" to JsonPrimitive(2)))))
        testScheduler.runCurrent()
        controls.input.edit("mine")
        fake.failNext("sessions.editQueued", "conflict", "Message changed.")
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(1), edits.single()["revision"])
        assertEquals("mine", controls.draft.text)
        assertEquals("one", controls.editing)
        assertEquals("read this", rows.single().text)
        assertEquals(2, rows.single().attachments.size)
        val reply = fake.hold("sessions.editQueued")
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        controls.input.edit("more")
        reply.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(2), edits.last()["revision"])
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(3), edits.last()["revision"])
        assertEquals("more", rows.single().text)
        assertNull(controls.editing)
    }

    @Test
    fun aDeliveredMessageLeavesOnlyLocalAdditionsAfterAnAttachmentEdit() = runTest {
        for (add in listOf(false, true)) {
            val original = queued(files = true)
            openEditable(listOf(original))
            controls.draft = Draft("earlier")
            act(QueueAction.EDIT)
            controls.input.remove(controls.draft, controls.draft.chips.first())
            if (add) {
                val file = controls.draft.attachments.single().copy(id = "new")
                controls.draft = controls.draft.withChips(controls.draft.chips + UploadChip(file))
            }
            val changed = original.changed {
                put("text", "changed")
                put("revision", 1)
            }
            fake.setQueue("s", listOf(changed))
            testScheduler.runCurrent()
            fake.failNext("sessions.editQueued", "conflict", "Message changed.")
            send(SendAction.SAVE)
            testScheduler.runCurrent()
            assertTrue(controls.editConflict)
            fake.failNext(
                "sessions.editQueued",
                "already_sent",
                "The message was already handed to the agent",
            )
            send(SendAction.SAVE)
            testScheduler.runCurrent()
            assertNull(controls.editing)
            assertEquals("earlier", controls.draft.text)
            assertEquals(
                if (add) listOf("new") else emptyList(),
                controls.draft.attachments.map { it.id },
            )
            machine.cancel()
        }
    }

    @Test
    fun aRejectedReusedAttachmentCanBeRemovedBeforeSavingAgain() = runTest {
        val original = queued(files = true).changed { putJsonArray("reused") { add("Z") } }
        openEditable(listOf(original))
        act(QueueAction.EDIT)
        controls.input.edit("mine")
        val changed =
            queued().changed {
                put("revision", 1)
                putJsonArray("attachments") {
                    add(original.getValue("attachments").jsonArray.last())
                }
            }
        fake.setQueue("s", listOf(changed))
        testScheduler.runCurrent()
        fake.failNext("sessions.editQueued", "conflict", "Message changed.")
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        fake.failNext(
            "sessions.editQueued",
            "already_sent",
            "The attachment \"Z\" is already on a message",
        )
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        assertEquals("one", controls.editing)
        assertEquals("mine", controls.draft.text)
        controls.input.remove(controls.draft, controls.draft.chips.first())
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        assertNull(controls.editing)
        assertEquals("mine", rows.single().text)
        assertEquals("A", rows.single().attachments.single().id)
    }

    @Test
    fun aMatchingNewRevisionConfirmsTheSaveAfterAFailure() = runTest {
        openEditable(listOf(queued()))
        act(QueueAction.EDIT)
        controls.input.edit("mine")
        fake.failNext("sessions.editQueued", "conflict", "Message changed.")
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        fake.setQueue("s", listOf(queued(text = "mine").changed { put("revision", 1) }))
        testScheduler.runCurrent()
        assertNull(controls.editing)
        assertNull(controls.failure)
        assertEquals(1, edits.size)
    }

    @Test
    fun aRefusedOrLostChangeIsKeptAndCanBeSavedAgain() = runTest {
        openEditable(listOf(queued()))
        act(QueueAction.EDIT)
        controls.input.edit("mine")
        fake.failNext("sessions.editQueued", "internal", "refused")
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        assertEquals("refused", controls.failure)
        assertEquals("one", controls.editing)
        assertEquals("mine", controls.draft.text)
        send(SendAction.SAVE)
        testScheduler.runCurrent()
        assertEquals("mine", rows.single().text)
        act(QueueAction.EDIT)
        controls.stopEditing()
        assertTrue(controls.draft.empty)
        assertEquals("mine", rows.single().text)
    }

    @Test
    fun editKeepsChipsAcrossTextEditsButOnlyUntilASuccessfulSend() = runTest {
        for (delivery in listOf(SendAction.SEND, SendAction.STEER, SendAction.INSTEAD)) {
            open(listOf(queued(text = "", files = true))) {
                if (delivery != SendAction.SEND) play("s", Turn.QUESTION)
            }
            act(QueueAction.EDIT)
            testScheduler.runCurrent()
            val original = controls.draft
            val image = original.chips.first()
            assertTrue(original.sendable)
            controls.draft = original.edit("abc", 2)
            assertFalse(controls.draft.sendable)
            controls.draft = controls.draft.edit("typed", 10)
            controls.input.remove(original, image)
            val draft = controls.draft
            assertEquals(original.attachments, draft.attachments)
            fake.failNext("sessions.send", "queue_full", "full")
            send(delivery)
            testScheduler.runCurrent()
            assertEquals(draft.text, controls.draft.text)
            assertEquals(draft.attachments, controls.draft.attachments)
            assertEquals(
                "The queue is full. Wait for a reply, or remove a queued message.",
                controls.failure,
            )
            val held = fake.hold("sessions.send")
            repeat(2) { send(delivery) }
            testScheduler.runCurrent()
            assertTrue(controls.draft.empty)
            controls.draft = Draft("more")
            held.complete(Unit)
            testScheduler.runCurrent()
            assertEquals("more", controls.draft.text)
            assertTrue(controls.draft.attachments.isEmpty())
            assertEquals(
                List(2) { sendMessage("s", "typed", delivery.delivery, listOf("Z", "A")).params },
                sends,
            )
            send(delivery, draft)
            assertFalse(controls.busy(Operation.SEND))
            assertEquals(2, sends.size)
            machine.cancel()
        }
    }

    @Test
    fun unsupportedAttachmentsBlockBothSendsAndCanBeRemoved() = runTest {
        for (cap in listOf("images", "files")) {
            open(listOf(queued(files = true))) { capabilities(cap) }
            act(QueueAction.SEND_NOW)
            assertFalse(controls.reserved)
            act(QueueAction.EDIT)
            testScheduler.runCurrent()
            send()
            assertFalse(controls.busy(Operation.SEND))
            assertTrue(sends.isEmpty())
            val unsupported =
                controls.draft.chips.first {
                    (it.kind == AttachmentKind.IMAGE) != (cap == "images")
                }
            controls.input.remove(controls.draft, unsupported)
            send()
            testScheduler.runCurrent()
            assertEquals(1, sends.single()["attachments"]!!.jsonArray.size)
            assertTrue(controls.draft.empty)
            machine.cancel()
        }
    }

    @Test
    fun epochChangesEvenBeforeTheDirectoryCollectorRunsInvalidateEveryWrite() = runTest {
        val replacement = FakeMachine(backgroundScope)
        replacement.connect()
        replacement.setQueue("s", listOf(queued()))
        replacement.restart()
        for (step in listOf("remove", "start")) {
            var reset = false
            open(
                link = { link ->
                    object : MachineLink by link {
                        override val directory
                            get() = if (reset) replacement.directory else link.directory

                        override suspend fun callOn(
                            connection: Connected,
                            method: String,
                            params: JsonObject,
                        ): JsonObject {
                            val reply = link.callOn(connection, method, params)
                            if (method == "sessions.unqueue" && step == "start") reset = true
                            return reply
                        }
                    }
                }
            )
            if (step != "start") worker.paused = true
            act(QueueAction.SEND_NOW)
            testScheduler.runCurrent()
            if (step != "start") {
                reset = true
                worker.resume()
                testScheduler.runCurrent()
            }
            assertTrue(step, sends.isEmpty())
            assertEquals(if (step == "start") 1 else 0, removals.size)
            if (step == "start") assertEquals("next", controls.draft.text)
            machine.cancel()
        }
    }

    private suspend fun TestScope.delayReply(delayed: String): CompletableDeferred<Unit> {
        val delivered = CompletableDeferred<Unit>()
        open(
            listOf(queued(files = true)),
            link = { link ->
                object : MachineLink by link {
                    override suspend fun callOn(
                        connection: Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject {
                        val reply = link.callOn(connection, method, params)
                        if (method == delayed) delivered.await()
                        return reply
                    }
                }
            },
        )
        return delivered
    }

    @Test
    fun confirmedSendAfterRestartConsumesTheFilesButKeepsNewText() = runTest {
        val delivered = delayReply("sessions.send")
        act(QueueAction.EDIT)
        testScheduler.runCurrent()
        send()
        testScheduler.runCurrent()
        assertEquals(sendMessage("s", "next", null, listOf("Z", "A")).params, sends.single())
        assertTrue(controls.draft.empty)
        controls.draft = Draft("later")
        val original = controls
        fake.restart()
        testScheduler.runCurrent()
        assertNotSame(original, controls)
        delivered.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("later", controls.draft.text)
        assertTrue(controls.draft.attachments.isEmpty())
        send()
        testScheduler.runCurrent()
        assertEquals(2, sends.size)
        assertEquals(sendMessage("s", "later").params, sends.last())
        assertNull(controls.failure)
    }

    @Test
    fun aSuccessfulRemovalCannotStartOnAReplacementConnection() = runTest {
        val delivered = delayReply("sessions.unqueue")
        act(QueueAction.SEND_NOW)
        testScheduler.runCurrent()
        assertTrue(rows.isEmpty())
        fake.drop()
        fake.connect()
        delivered.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(sends.isEmpty())
        assertEquals("next", controls.draft.text)
        assertEquals("The session changed. The message is in the draft.", controls.failure)
    }

    private fun TestScope.replaceMachine() {
        machine.cancel()
        machine =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                worker,
                drafts = machine.drafts,
            )
        machine.selected.value = "s"
        testScheduler.runCurrent()
    }

    private suspend fun TestScope.replaceDuring(action: QueueAction, method: String) {
        open(listOf(queued(files = true)))
        val entry = rows.single()
        val held = fake.hold(method)
        act(action)
        testScheduler.runCurrent()
        assertTrue(rows.isEmpty())
        assertEquals(1, fake.params(method).size)
        replaceMachine()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(rows.isEmpty())
        assertFalse(controls.reserved)
        assertEquals(entry.text, controls.draft.text)
        assertEquals(entry.attachments, controls.draft.attachments)
        assertTrue(controls.failure.orEmpty().contains("unknown"))
        assertEquals(1, removals.size)
        assertEquals(if (action == QueueAction.EDIT) 0 else 1, sends.size)
    }

    @Test
    fun replacingTheMachineDuringEditRecoversTheOriginalMessage() = runTest {
        replaceDuring(QueueAction.EDIT, "sessions.unqueue")
        assertTrue(controls.failure!!.contains("Check the queue"))
    }

    @Test
    fun replacingTheMachineDuringSendNowWarnsThatTheSendMayHaveSucceeded() = runTest {
        replaceDuring(QueueAction.SEND_NOW, "sessions.send")
    }

    @Test
    fun cancellingBeforeDispatchReleasesTheDraftWithoutRecoveringAnUnsentEdit() = runTest {
        open()
        worker.paused = true
        act(QueueAction.EDIT)
        testScheduler.runCurrent()
        replaceMachine()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(removals.isEmpty())
        assertEquals("next", rows.single().text)
        assertTrue(controls.canRecover)
        assertNull(controls.failure)
    }

    @Test
    fun immediateCancellationReleasesBothKindsOfDraftLocks() = runTest {
        open()
        act(QueueAction.EDIT)
        replaceMachine()
        assertTrue(controls.canRecover)
        assertNull(controls.failure)
        controls.draft = Draft("keep")
        assertNull(controls.failure)
        assertTrue(removals.isEmpty())
        assertTrue(sends.isEmpty())
    }

    @Test
    fun lostRemoveReplyWarnsTheReplacementWithoutChangingTheDraft() = runTest {
        open(listOf(queued(files = true)))
        val existing = Draft("keep")
        controls.draft = existing
        val original = controls
        val held = fake.hold("sessions.unqueue")
        act(QueueAction.REMOVE)
        testScheduler.runCurrent()
        fake.restart()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertNotSame(original, controls)
        assertTrue(rows.isEmpty())
        assertSame(existing, controls.draft)
        assertTrue(controls.failure.orEmpty().contains("unknown"))
        assertEquals(1, removals.size)
        assertTrue(sends.isEmpty())
        machine.selected.value = "other"
        testScheduler.runCurrent()
        assertNull(controls.failure)
        machine.selected.value = "s"
        testScheduler.runCurrent()
        send()
        testScheduler.runCurrent()
        assertEquals(sendMessage("s", "keep").params, sends.single())
        assertNull(controls.failure)
    }

    @Test
    fun uncertaintyTravelsWithTheRecoveredDraftThroughARestart() = runTest {
        for (step in listOf("edit", "start")) {
            open(listOf(queued(files = true)))
            val entry = rows.single()
            val gate = fake.hold(if (step == "edit") "sessions.unqueue" else "sessions.send")
            act(if (step == "edit") QueueAction.EDIT else QueueAction.SEND_NOW)
            testScheduler.runCurrent()
            val original = controls
            fake.restart()
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertNotSame(original, controls)
            assertEquals(entry.attachments, controls.draft.attachments)
            assertEquals(entry.text, controls.draft.text)
            assertTrue(controls.failure!!.contains("unknown"))
            if (step == "edit") assertTrue(controls.failure!!.contains("Check the queue"))
            assertEquals(1, removals.size)
            assertEquals(if (step == "edit") 0 else 1, sends.size)
            machine.cancel()
        }
    }

    @Test
    fun removeWithNoAttachmentsNeverChangesTheDraftEvenOnLoss() = runTest {
        open()
        val draft = Draft("keep")
        controls.draft = draft
        val held = fake.hold("sessions.unqueue")
        act(QueueAction.REMOVE)
        testScheduler.runCurrent()
        fake.drop()
        fake.connect()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertSame(draft, controls.draft)
        assertTrue(controls.failure!!.contains("unknown"))
        assertEquals(1, removals.size)
        assertTrue(sends.isEmpty())
    }

    @Test
    fun aRejectedSendReturnsWithItsFilesAndALostOneWaitsForThePerson() = runTest {
        open(listOf(queued(files = true)))
        act(QueueAction.EDIT)
        testScheduler.runCurrent()
        val files = controls.draft.attachments
        fake.failNext("sessions.send", "already_sent", "Already on a message")
        send()
        testScheduler.runCurrent()
        assertEquals("Already on a message", controls.failure)
        assertEquals(1, sends.size)
        val held = fake.hold("sessions.send")
        send()
        testScheduler.runCurrent()
        fake.drop()
        fake.connect()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, sends.size)
        assertTrue(controls.draft.empty)
        assertNull(controls.failure)
        val message = controls.held.rows(rows).single()
        assertEquals(UnsentState.UNSURE, message.state)
        controls.held.again(message)
        testScheduler.runCurrent()
        // The answer to it was lost, so it goes behind a turn that may run by now.
        assertEquals(sends[1].changed { put("delivery", "queue") }, sends[2])
        assertEquals(3, sends.size)
        assertTrue(controls.failure!!.contains("reattach missing files"))
        assertEquals(files, controls.draft.attachments)
        assertTrue(rows.isEmpty())
    }

    @Test
    fun oversizedAttachmentsRemainRemovableButCannotBeSent() = runTest {
        val entry = queued(files = true)
        val files = entry.getValue("attachments").jsonArray
        val tooLarge = files.first().jsonObject.changed { put("size", 52428801) }
        open(
            listOf(entry.changed { put("attachments", JsonArray(listOf(tooLarge, files.last()))) })
        )
        act(QueueAction.SEND_NOW)
        assertFalse(controls.reserved)
        act(QueueAction.EDIT)
        testScheduler.runCurrent()
        assertNotNull(controls.draft.attachmentProblem(machine.agents.agent(connection, "fake")))
        send()
        assertFalse(controls.busy(Operation.SEND))
        controls.input.remove(controls.draft, controls.draft.chips.first())
        send()
        testScheduler.runCurrent()
        assertEquals(listOf(sendMessage("s", "next", attachments = listOf("A")).params), sends)
    }

    @Test
    fun otherRefusalsDoNotRefreshCapabilitiesOrRetry() = runTest {
        open { play("s", Turn.QUESTION) }
        val reads = fake.params("agents.list").size
        controls.draft = Draft("one")
        fake.failNext("sessions.send", "unsupported", "refused")
        send(SendAction.INSTEAD)
        testScheduler.runCurrent()
        fake.failNext("sessions.send", "queue_full", "refused")
        send(SendAction.STEER)
        testScheduler.runCurrent()
        assertEquals(reads, fake.params("agents.list").size)
        assertEquals(2, sends.size)
        assertEquals("one", controls.draft.text)
    }

    @Test
    fun staleRunningChoicesNeverChangeDeliveryOrFallBack() = runTest {
        open { play("s", Turn.QUESTION) }
        controls.draft = Draft("one")
        send(SendAction.QUEUE)
        assertFalse(controls.busy(Operation.SEND))
        changeTarget("capabilities")
        assertFalse(send(SendAction.STEER))
        assertFalse(send(SendAction.INSTEAD))
        assertFalse(controls.busy(Operation.SEND))
        assertTrue(sends.isEmpty())
        fake.capabilities("steer")
        machine.agents.refresh(connection)
        testScheduler.runCurrent()
        fake.failNext("sessions.send", "unsupported", "refused")
        send(SendAction.STEER)
        testScheduler.runCurrent()
        assertEquals("The agent does not offer this.", controls.failure)
        assertEquals("one", controls.draft.text)
        assertEquals(1, sends.size)
        val held = fake.hold("sessions.send")
        send(SendAction.STEER)
        testScheduler.runCurrent()
        fake.drop()
        fake.connect()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(controls.draft.empty)
        assertEquals(UnsentState.UNSURE, controls.held.rows(rows).single().state)
        assertEquals(List(2) { sendMessage("s", "one", Delivery.STEER).params }, sends)
    }
}
