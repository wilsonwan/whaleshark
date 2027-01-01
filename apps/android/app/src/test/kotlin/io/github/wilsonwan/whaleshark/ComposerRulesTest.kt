package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun FakeMachine.params(method: String) =
    calls.filter { it.method == method }.map { it.params.jsonObject }

internal fun JsonObject.changed(block: JsonObjectBuilder.() -> Unit) = buildJsonObject {
    this@changed.forEach { (key, value) -> put(key, value) }
    block()
}

internal fun heldChild(until: Long) =
    FakeMachine.session("child").sessionData {
        put("parent", "s")
        put("state", "working")
        putJsonObject("hold") {
            put("reason", "build")
            put("until", until)
        }
    }

internal fun JsonObject.sessionData(block: JsonObjectBuilder.() -> Unit) = changed {
    put("data", getValue("data").jsonObject.changed(block))
}

class ComposerRulesTest {
    @Test
    fun filesCanAnswerOnlyWrittenQuestionsAndStayWithTheDraft() {
        val file = Attachment("photo", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
        val response = Response(written = Draft(attachments = listOf(file)))
        val question = Question("Which?", null, listOf(QuestionOption("A", null)), false, true)
        val answer = Answer.Questions(listOf(response.answer()))
        val asked = RequestDetails.Questions(listOf(question))
        assertTrue(answer.matches(asked))
        assertFalse(
            answer.matches(RequestDetails.Questions(listOf(question.copy(written = false))))
        )
        assertEquals(listOf(file), response.write("Here", false).answer().attachments)
        assertTrue(response.choose("A", false).answer().attachments.isEmpty())
        val key = AnswerKey("desk", "session", "epoch", "question", 1)
        val half = HalfAnswers()
        half.keep(key, asked, listOf(response))
        val restored = HalfAnswers().apply { restore(half.save()) }
        assertEquals(response.answer(), restored.of(key, asked).single().answer())
    }

    @Test
    fun countsCodePointsRejectsTheWholeEditAndRequiresAnEditToRecover() {
        val maximum = "🦈".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        val accepted = Draft().edit(maximum, ProtocolLimits.MAX_MESSAGE_LENGTH)
        assertTrue(accepted.sendable)
        val rejected = accepted.edit(maximum + "!", ProtocolLimits.MAX_MESSAGE_LENGTH)
        assertEquals(maximum, rejected.text)
        assertEquals(100001, rejected.attempted)
        assertFalse(rejected.sendable)
        assertTrue(rejected.edit("next", ProtocolLimits.MAX_MESSAGE_LENGTH).sendable)
        assertFalse(Draft(" \t\n\ufeff").sendable)

        val answer = "🦈".repeat(ProtocolLimits.MAX_WRITTEN_LENGTH)
        val response = Response().choose("one", true).choose("two", true).write(answer, true)
        assertEquals(QuestionAnswer(listOf("one", "two"), answer), response.answer())
        val over = response.write(answer + "!", true)
        assertEquals(10001, over.written.attempted)
        assertEquals(response.answer(), over.answer())
        assertNull(over.write("fixed", true).written.attempted)
        assertEquals(
            QuestionAnswer(listOf("one"), null),
            response.choose("two", true).write(" ", true).answer(),
        )
        assertEquals(QuestionAnswer(listOf("two"), null), response.choose("two", false).answer())
        assertEquals(QuestionAnswer(emptyList(), " abc "), response.write(" abc ", false).answer())
    }

    @Test
    fun holdsAHundredDraftsAcrossMachinesEvictingTheOldestEdit() {
        val drafts = Drafts()
        val keys = (0..MOST_DRAFTS).map { DraftKey("machine-${it % 2}", "s${it/2}") }
        keys.take(MOST_DRAFTS).forEachIndexed { i, key -> drafts[key] = Draft("draft $i") }
        keys.take(MOST_DRAFTS).forEachIndexed { i, key ->
            assertEquals("draft $i", drafts[key].text)
        }
        drafts[keys[0]] = Draft("edited")
        drafts[keys.last()] = Draft("latest")
        assertEquals("", drafts[keys[1]].text)
        assertEquals("edited", drafts[keys[0]].text)
        assertEquals("latest", drafts[keys.last()].text)
        drafts[keys[2]] = Draft()
        drafts[keys[1]] = Draft("again")
        assertEquals("draft 3", drafts[keys[3]].text)
    }

    @Test
    fun offersAreInLadderOrderAndAutoNeedsAgentEnforcement() {
        fun agent(auto: ModeEnforcer) =
            Agent(
                "fake",
                "Fake",
                AgentState.READY,
                null,
                null,
                listOf(
                    OfferedMode(PermissionMode.FULL_ACCESS, ModeEnforcer.APP),
                    OfferedMode(PermissionMode.AUTO, auto),
                    OfferedMode(PermissionMode.ASK, ModeEnforcer.AGENT),
                    OfferedMode(PermissionMode.ACCEPT_EDITS, ModeEnforcer.APP),
                ),
                false,
            )
        assertEquals(PermissionMode.entries, agent(ModeEnforcer.AGENT).offers().map { it.mode })
        assertEquals(
            listOf("ask", "accept-edits", "full-access"),
            agent(ModeEnforcer.APP).offers().map { it.mode.wire },
        )
        assertEquals("later", "later".modeName())
    }

    internal class PausableWorker(private val delegate: CoroutineDispatcher) :
        CoroutineDispatcher() {
        private val waiting = ArrayDeque<() -> Unit>()
        var paused = false

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            if (paused) waiting.add { delegate.dispatch(context, block) }
            else delegate.dispatch(context, block)
        }

        fun resume() {
            paused = false
            check(waiting.isNotEmpty())
            while (waiting.isNotEmpty()) waiting.removeFirst()()
        }
    }

    private lateinit var worker: PausableWorker
    private lateinit var machine: FakeMachine
    private lateinit var owner: MachineSessions
    private val controls
        get() = checkNotNull(owner.composer)

    private val connection
        get() = checkNotNull(owner.connection)

    private val request
        get() = checkNotNull(controls.request)

    private suspend fun TestScope.open(
        keepConnection: Boolean = false,
        features: List<String> = emptyList(),
        setup: FakeMachine.() -> Unit = {},
    ) {
        machine =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s"),
                    FakeMachine.session("other"),
                ),
            )
        machine.features += features
        machine.connect()
        machine.setup()
        worker = PausableWorker(StandardTestDispatcher(testScheduler))
        val link =
            if (keepConnection)
                object : MachineLink by machine {
                    override val state = MutableStateFlow(machine.state.value)
                }
            else machine
        owner =
            MachineSessions(
                link,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                worker,
            )
        owner.selected.value = "s"
        testScheduler.runCurrent()
    }

    private val photo = Attachment("picture", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
    private val quote = Excerpt(ExcerptKind.QUOTE, "Agent", "before", AnswerPlace("a", 2))

    @Test
    fun aRejectedMessageKeepsItsPhotoAndQuoteAndOnlyLeavesOnResume() = runTest {
        open(features = listOf(SESSION_FOLDER_RECOVERY, QUOTE_PLACES)) {
            capabilities("images", "files")
            answers("projects.missing") { buildJsonObject { put("missing", true) } }
            failNext("sessions.send", "invalid", "No such folder.")
            answers("sessions.send") { buildJsonObject {} }
        }
        val written = Draft("Explain", attachments = listOf(photo), excerpts = listOf(quote))
        controls.draft = written
        assertTrue(controls.send(connection, written, "fake", SendAction.SEND))
        testScheduler.runCurrent()
        val recovery = controls.folderRecovery
        assertTrue(recovery.missing)
        assertTrue(recovery.rejected)
        val returned = controls.draft
        assertEquals(written.message, returned.message)
        assertEquals(listOf(photo), returned.attachments)
        assertEquals(listOf(quote), returned.excerpts)
        assertFalse(controls.send(connection, returned, "fake", SendAction.SEND))
        assertFalse(controls.sendWritten(SendAction.SEND) { 0L })
        controls.sendAgain(connection, ItemContent.User("overlap"))
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.send").size)
        machine.answers("projects.missing") { buildJsonObject { put("missing", false) } }
        recovery.check(connection)
        testScheduler.runCurrent()
        assertTrue(recovery.resumeDraft)
        assertNull(recovery.repeat)
        assertNull(controls.failure)
        assertEquals(1, machine.params("sessions.send").size)
        assertTrue(controls.send(connection, returned, "fake", SendAction.SEND))
        assertFalse(controls.send(connection, returned, "fake", SendAction.SEND))
        testScheduler.runCurrent()
        val calls = machine.params("sessions.send")
        assertEquals(2, calls.size)
        assertEquals(calls.first(), calls.last())
        assertEquals(
            JsonPrimitive("picture"),
            calls.last().getValue("attachments").jsonArray.single(),
        )
        assertEquals(
            JsonPrimitive("a"),
            calls.last().getValue("quotes").jsonArray.single().jsonObject["item"],
        )
        assertFalse(recovery.resumeDraft)
    }

    @Test
    fun editingAReturnedMessageDoesNotSubmitAnOldCopy() = runTest {
        open(features = listOf(SESSION_FOLDER_RECOVERY)) {
            answers("projects.missing") { buildJsonObject { put("missing", true) } }
            failNext("sessions.send", "invalid", "No such folder.")
        }
        send()
        testScheduler.runCurrent()
        val recovery = controls.folderRecovery
        assertTrue(recovery.missing)
        controls.draft = Draft("Changed my mind")
        machine.change(FakeMachine.project(path = "/renamed"))
        testScheduler.runCurrent()
        assertFalse(recovery.blocked)
        assertFalse(recovery.resumeDraft)
        assertNull(recovery.repeat)
        assertEquals("Changed my mind", controls.draft.text)
        assertEquals(1, machine.params("sessions.send").size)
    }

    @Test
    fun resumingARecordedTurnReusesItsLinksAndNeverWritesTheDraft() = runTest {
        open(features = listOf(SESSION_FOLDER_RECOVERY, QUOTE_PLACES, MESSAGE_KEYS)) {
            answers("projects.missing") { buildJsonObject { put("missing", true) } }
            answers("sessions.send") { buildJsonObject {} }
        }
        val recovery = controls.folderRecovery
        val message =
            ItemContent.User(
                "> Same\n\nWhy?",
                listOf(photo),
                quotes = listOf(QuoteLink("a", 2, 0, 6)),
            )
        val next = Draft("Later")
        controls.draft = next
        recovery.observe(connection, FailedEnd("end", message))
        testScheduler.runCurrent()
        assertTrue(recovery.missing)
        machine.answers("projects.missing") { buildJsonObject { put("missing", false) } }
        recovery.check(connection)
        testScheduler.runCurrent()
        assertSame(message, recovery.repeat)
        assertFalse(controls.send(connection, next, "fake", SendAction.SEND))
        repeat(2) { recovery.resume(connection) }
        testScheduler.runCurrent()
        recovery.resume(connection)
        testScheduler.runCurrent()
        val sent = machine.params("sessions.send").single()
        assertEquals(JsonPrimitive(true), sent["again"])
        assertEquals(JsonPrimitive(message.text), sent["text"])
        assertEquals(JsonPrimitive("picture"), sent.getValue("attachments").jsonArray.single())
        assertEquals(
            JsonPrimitive("a"),
            sent.getValue("quotes").jsonArray.single().jsonObject["item"],
        )
        assertNotNull(sent["key"])
        assertSame(next, controls.draft)
        assertNull(recovery.repeat)
    }

    @Test
    fun sendingRestoresOnlyMissingOrCleanedWorktreesAndKeepsARefusedMessage() = runTest {
        open(features = listOf(WORKTREE_RESTORE)) {
            failNext("sessions.send", "conflict", "The original worktree path is occupied.")
            answers("sessions.send") { buildJsonObject {} }
        }
        suspend fun update(state: String, cleaned: Boolean = false) {
            machine.change(
                FakeMachine.session("s").sessionData {
                    putJsonObject("worktree") {
                        put("branch", "topic")
                        put("state", state)
                        if (cleaned) put("cleaned", true)
                    }
                }
            )
            testScheduler.runCurrent()
        }
        val hint = "Sending a message will try to restore this worktree."
        update("missing")
        assertEquals(hint, controls.session()?.restoreHint(connection))
        controls.draft = Draft("keep this")
        assertTrue(controls.send(connection, controls.draft, "fake", SendAction.SEND))
        testScheduler.runCurrent()
        assertEquals("keep this", controls.draft.text)
        assertEquals("The original worktree path is occupied.", controls.failure)
        update("removed")
        assertNull(controls.session()?.restoreHint(connection))
        assertFalse(controls.send(connection, controls.draft, "fake", SendAction.SEND))
        update("removed", cleaned = true)
        assertEquals(hint, controls.session()?.restoreHint(connection))
        assertTrue(owner.messageWay("s", "comments") is MessageWay.Closed)
        assertTrue(controls.send(connection, controls.draft, "fake", SendAction.SEND))
        testScheduler.runCurrent()
        assertEquals(
            List(2) { JsonPrimitive("keep this") },
            machine.params("sessions.send").map { it["text"] },
        )
        assertTrue(controls.draft.empty)
    }

    @Test
    fun aChangedWorktreeStillBlocksSendingAfterProjectRelocation() = runTest {
        open(features = listOf(SESSION_FOLDER_RECOVERY)) {
            answers("projects.missing") { buildJsonObject { put("missing", true) } }
        }
        val recovery = controls.folderRecovery
        val message = ItemContent.User("before")
        recovery.observe(connection, FailedEnd("end", message))
        testScheduler.runCurrent()
        assertTrue(recovery.missing)
        for (worktree in listOf("missing", "removed")) {
            machine.change(
                FakeMachine.session("s").sessionData {
                    putJsonObject("worktree") {
                        put("branch", "ws/lamp")
                        put("state", worktree)
                    }
                }
            )
            machine.change(FakeMachine.project(path = "/renamed"))
            testScheduler.runCurrent()
            assertFalse(recovery.missing)
            assertNull(controls.session()?.restoreHint(connection))
            controls.draft = Draft("new")
            assertFalse(controls.send(connection, controls.draft, "fake", SendAction.SEND))
            controls.sendAgain(connection, message)
            testScheduler.runCurrent()
            assertTrue(machine.params("sessions.send").isEmpty())
        }
    }

    @Test
    fun missingWorktreeBlocksCommentsAndExplainsHowToContinue() = runTest {
        open()
        machine.change(
            FakeMachine.session("s").sessionData {
                putJsonObject("worktree") {
                    put("branch", "ws/lamp")
                    put("state", "missing")
                }
            }
        )
        testScheduler.runCurrent()
        val way = owner.messageWay("s", "comments") as MessageWay.Closed
        assertEquals(
            "Whaleshark can’t find this session’s worktree. Check its folder or start a new session.",
            way.why,
        )
    }

    private fun replacedBeforeDispatch(
        turn: Turn? = null,
        restart: Boolean = false,
        tap: () -> Unit,
    ) = runTest {
        open()
        if (turn != null) machine.play("s", turn)
        testScheduler.runCurrent()
        worker.paused = true
        tap()
        testScheduler.runCurrent()
        assertTrue(machine.calls.none { it.method.startsWith("sessions.") })
        assertTrue(Operation.entries.any(controls::busy) || controls.request?.busy == true)
        if (restart) machine.restart()
        else {
            machine.drop()
            machine.connect()
        }
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertEquals(
            emptyList<String>(),
            machine.calls.map { it.method }.filter { it.startsWith("sessions.") },
        )
        assertFalse(Operation.entries.any(controls::busy))
        assertFalse(controls.request?.busy == true)
    }

    @Test
    fun startRechecksTheConnectionAndSettingsOnTheWorker() = runTest {
        open()
        val form = owner.newSession
        form.open(null)
        testScheduler.runCurrent()
        form.edit("first")
        for (reconnect in listOf(false, true)) {
            val snapshot = machine.directory.snapshot.value
            worker.paused = true
            form.start(connection, form.choices(snapshot, snapshot.projectList(null)))
            testScheduler.runCurrent()
            assertNotNull(form.pending)
            if (reconnect) {
                machine.drop()
                machine.connect()
            } else launch(start = CoroutineStart.UNDISPATCHED) { machine.change(settings("ask")) }
            testScheduler.runCurrent()
            worker.resume()
            testScheduler.runCurrent()
            assertNull(form.pending)
            assertTrue(machine.params("sessions.start").isEmpty())
        }
    }

    private fun send() {
        controls.draft = Draft("hello")
        controls.send(connection, controls.draft, "fake", SendAction.SEND)
    }

    @Test
    fun stopStaysOnItsConnection() =
        replacedBeforeDispatch(Turn.QUESTION) {
            controls.stop(connection, emptyMap())
        }

    @Test
    fun modeStaysOnItsConnection() = replacedBeforeDispatch {
        controls.switch(connection, PermissionMode.FULL_ACCESS)
    }

    @Test
    fun approvalStaysOnItsConnection() =
        replacedBeforeDispatch(Turn.APPROVAL) {
            request.answer(connection, Answer.Approval("allow"))
        }

    private fun provide() {
        val details = checkNotNull(request.confirmed(connection))
        request.show(connection, details)
        request.secret(connection, details, SecretDispatch(), "made-up-value")
    }

    @Test fun secretStaysOnItsConnection() = replacedBeforeDispatch(Turn.SECRET, tap = ::provide)

    @Test
    fun secretStaysInItsEpoch() =
        replacedBeforeDispatch(Turn.SECRET, restart = true, tap = ::provide)

    @Test
    fun declineStaysOnItsConnection() =
        replacedBeforeDispatch(Turn.SECRET) {
            request.secret(
                connection,
                checkNotNull(request.confirmed(connection)),
                SecretDispatch(),
                null,
            )
        }

    @Test
    fun aPausedAnswerCannotFollowASelectionOrAChangedSummary() = runTest {
        open()
        machine.play("s", Turn.SECRET)
        testScheduler.runCurrent()
        for (change in listOf("dismiss", "session", "summary")) {
            val original = request
            worker.paused = true
            provide()
            testScheduler.runCurrent()
            assertTrue(original.busy)
            when (change) {
                "dismiss" -> original.dismiss()
                "session" -> owner.selected.value = "other"
                else ->
                    launch(start = CoroutineStart.UNDISPATCHED) {
                        machine.change(
                            FakeMachine.session("s").sessionData {
                                put("state", "needs-you")
                                putJsonObject("request") {
                                    put("id", original.summary.id)
                                    put("kind", "secret")
                                    put("at", original.summary.at + 1)
                                    put("seq", original.summary.seq)
                                }
                            }
                        )
                    }
            }
            testScheduler.runCurrent()
            worker.resume()
            testScheduler.runCurrent()
            assertFalse(original.busy)
            assertTrue(machine.params("sessions.answer").isEmpty())
            owner.selected.value = "s"
            testScheduler.runCurrent()
        }
    }

    @Test
    fun aClosingItemAndALateRefusalCannotChangeTheNextRequest() = runTest {
        open()
        machine.play("s", Turn.SECRET)
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val first = request
        val gate = machine.hold("sessions.answer")
        machine.failNext("sessions.answer", "internal", "test refusal")
        provide()
        testScheduler.runCurrent()
        machine.holdDirectory = true
        val call = answerSecret("s", first.summary.id, checkNotNull(first.sheet), null)
        machine.call(call.method.name, call.params)
        testScheduler.runCurrent()
        assertTrue(first.closed)
        assertNull(first.sheet)
        assertNull(first.failure)
        machine.flushDirectory()
        testScheduler.runCurrent()
        assertEquals("question", request.summary.kind)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(request.failure)
        assertFalse(request.closed)
        assertNull(controls.failure)
    }

    @Test
    fun aSuccessfulReplySuppressesControlsUntilBothStreamsCatchUp() = runTest {
        lateinit var gate: kotlinx.coroutines.CompletableDeferred<Unit>
        open { gate = hold("timeline.subscribe") }
        machine.play("s", Turn.SECRET)
        testScheduler.runCurrent()
        val first = request
        val details = checkNotNull(first.confirmed(connection))
        assertEquals(
            first.summary.seq + 1,
            machine.params("timeline.fetch").single()["before"]!!.jsonPrimitive.long,
        )
        machine.holdDirectory = true
        provide()
        testScheduler.runCurrent()
        assertTrue(first.closed)
        assertNull(first.failure)
        assertNull(first.sheet)
        first.show(connection, details)
        first.secret(connection, details, SecretDispatch(), null)
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.answer").size)
        gate.complete(Unit)
        machine.flushDirectory()
        testScheduler.runCurrent()
        assertNull(controls.request)
        assertNull(controls.failure)
    }

    @Test
    fun declineLostBeforeConfirmationRequiresANewAction() = runTest {
        open()
        machine.play("s", Turn.SECRET)
        testScheduler.runCurrent()
        val gate = machine.hold("sessions.answer")
        machine.failNext("sessions.answer", "internal", "test refusal")
        fun decline() =
            request.secret(
                connection,
                checkNotNull(request.confirmed(connection)),
                SecretDispatch(),
                null,
            )
        decline()
        decline()
        testScheduler.runCurrent()
        machine.drop()
        testScheduler.runCurrent()
        assertEquals("The connection was lost before the answer was confirmed.", request.failure)
        machine.connect()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.answer").size)
        machine.failNext("sessions.answer", "invalid_params", "test refusal")
        decline()
        testScheduler.runCurrent()
        assertEquals("The answer could not be sent.", request.failure)
        machine.failNext("sessions.answer", "request_closed", "test refusal")
        decline()
        testScheduler.runCurrent()
        assertEquals(ENDED_REQUEST, request.failure)
        assertTrue(request.closed)
    }

    @Test
    fun anOldServerDoesNotOfferFilesWithQuestions() = runTest {
        open { capabilities("images", "files") }
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        assertNull(request.attachmentAgent())
    }

    @Test
    fun aFailedSendKeepsTheWordsAndTheFile() = runTest {
        open(features = listOf(ANSWER_ATTACHMENTS)) { capabilities("images", "files") }
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val first = request
        first.update(0) { it.write("Here", false) }
        first.attach(0, listOf(picked("Plan.txt")), emptyList())
        testScheduler.runCurrent()
        val answer = first.responses.single().answer()
        assertEquals("Here", answer.written)
        assertEquals("Plan.txt", answer.attachments.single().name)
        machine.failNext("sessions.answer", "not_found", "missing")
        first.answer(connection, Answer.Questions(listOf(answer)))
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.answer").size)
        assertSame(first, request)
        assertFalse(first.closed)
        assertEquals(answer, first.responses.single().answer())
    }

    @Test
    fun writtenAnswerStaysOnItsConnection() =
        replacedBeforeDispatch(Turn.QUESTION) {
            val response = Response().write("here", false)
            request.update(0) { response }
            request.answer(connection, Answer.Questions(listOf(response.answer())))
        }

    @Test
    fun dismissalStaysOnItsConnection() =
        replacedBeforeDispatch(Turn.QUESTION) {
            request.answer(connection, Answer.Dismiss)
        }

    @Test
    fun trustStaysOnItsConnection() =
        replacedBeforeDispatch(Turn.TRUST) {
            request.answer(connection, Answer.Trust(true))
        }

    private fun working(until: Long?) =
        FakeMachine.session("s").sessionData {
            put("state", "working")
            if (until != null)
                putJsonObject("hold") {
                    put("reason", "work")
                    put("until", until)
                }
        }

    private fun changedHoldBeforeDispatch(until: Long?, child: Boolean = false) = runTest {
        open()
        machine.change(working(until))
        if (child) machine.change(heldChild(5))
        testScheduler.runCurrent()
        worker.paused = true
        val holds =
            when {
                child -> mapOf("child" to SessionHold("build", 5))
                until != null -> mapOf("s" to SessionHold("work", until))
                else -> emptyMap()
            }
        controls.stop(connection, holds)
        assertTrue(controls.busy(Operation.STOP))
        testScheduler.runCurrent()
        launch { machine.change(if (child) heldChild(6) else working(6)) }
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(machine.params("sessions.stop").isEmpty())
        assertFalse(controls.busy(Operation.STOP))
        assertNull(controls.failure)
    }

    @Test fun changedChildHoldRequiresConfirmation() = changedHoldBeforeDispatch(null, child = true)

    @Test fun aNewHoldRequiresConfirmation() = changedHoldBeforeDispatch(null)

    @Test fun confirmationCoversOnlyTheSameHold() = changedHoldBeforeDispatch(5)

    @Test
    fun aModeMustStillBeOfferedAtDispatch() = runTest {
        open()
        worker.paused = true
        controls.switch(connection, PermissionMode.FULL_ACCESS)
        testScheduler.runCurrent()
        launch { machine.change(FakeMachine.session("s", agent = "other")) }
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(machine.params("sessions.setMode").isEmpty())
        assertFalse(controls.busy(Operation.MODE))
        assertNull(controls.failure)
    }

    @Test
    fun anUnofferedAnswerNeverEntersTheBusyState() = runTest {
        open()
        machine.play("s", Turn.APPROVAL)
        testScheduler.runCurrent()
        request.answer(connection, Answer.Approval("other"))
        assertFalse(request.busy)
        testScheduler.runCurrent()
        assertNull(request.failure)
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun theLiveTimestampMustMatchEvenBeforeThePanelUpdates() = runTest {
        open()
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val current = request
        val summary = current.summary
        launch(start = CoroutineStart.UNDISPATCHED) {
            machine.change(
                FakeMachine.session("s").sessionData {
                    put("state", "needs-you")
                    putJsonObject("request") {
                        put("id", summary.id)
                        put("kind", summary.kind)
                        put("at", summary.at + 1)
                        put("seq", summary.seq)
                    }
                }
            )
        }
        assertSame(current, request)
        current.answer(connection, Answer.Dismiss)
        assertFalse(current.busy)
        testScheduler.runCurrent()
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun sharesAgentReadsAndDiscardsOldConnectionsAndTargets() = runTest {
        lateinit var gate: kotlinx.coroutines.CompletableDeferred<Unit>
        open { gate = hold("agents.list") }
        val old = controls
        val source = connection
        owner.selected.value = "other"
        testScheduler.runCurrent()
        owner.agents.refresh(source)
        old.draft = Draft("private")
        assertEquals("", controls.draft.text)
        assertNull(owner.agents.current(source))
        assertEquals(1, machine.params("agents.list").size)
        machine.drop()
        machine.failNext("agents.list", "internal", "failed")
        machine.connect()
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, machine.params("agents.list").size)
        assertEquals("failed", (owner.agents.current(connection) as SessionResult.Failure).message)
        owner.selected.value = "s"
        testScheduler.runCurrent()
        assertEquals("private", controls.draft.text)
        controls.switch(source, PermissionMode.AUTO)
        controls.stop(connection, emptyMap())
        testScheduler.runCurrent()
        assertEquals(3, machine.params("agents.list").size)
        assertTrue(machine.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun aLostReplyNeverRepeatsAnyWrite() = runTest {
        open()
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        controls.draft = Draft("keep me")
        for (action in listOf("setMode", "stop")) {
            val method = "sessions.$action"
            val gate = machine.hold(method)
            repeat(2) {
                if (action == "stop") controls.stop(connection, emptyMap())
                else controls.switch(connection, PermissionMode.AUTO)
            }
            testScheduler.runCurrent()
            machine.drop()
            machine.connect()
            testScheduler.runCurrent()
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(1, machine.params(method).size)
            assertTrue(controls.failure!!.contains("unknown"))
            assertEquals("keep me", controls.draft.text)
        }
    }

    @Test
    fun aRefusalIsSafeAndTerminalFailuresNeverReopen() = runTest {
        open()
        for (code in listOf("request_closed", "not_found")) {
            machine.play("s", Turn.APPROVAL)
            testScheduler.runCurrent()
            val first = request
            machine.failNext("sessions.answer", "invalid_params", "echoed answer")
            first.answer(connection, Answer.Approval("allow"))
            testScheduler.runCurrent()
            assertEquals("The answer could not be sent.", first.failure)
            assertFalse(first.closed)
            machine.failNext("sessions.answer", code, "echoed answer")
            first.answer(connection, Answer.Approval("deny"))
            testScheduler.runCurrent()
            assertTrue(first.closed)
            assertNull(first.details(connection))
            if (code == "request_closed")
                assertEquals("This request was already answered or has ended.", first.failure)
            val count = machine.params("sessions.answer").size
            first.answer(connection, Answer.Approval("allow"))
            machine.drop()
            machine.connect()
            testScheduler.runCurrent()
            assertTrue(request.closed)
            assertEquals(count, machine.params("sessions.answer").size)
            controls.stop(connection, emptyMap())
            testScheduler.runCurrent()
        }
    }

    @Test
    fun nextRequestAndAnotherClientsTrustAnswerSupersedeOldControls() = runTest {
        open()
        machine.play("s", Turn.APPROVAL)
        machine.play("s", Turn.TRUST)
        machine.play("other", Turn.TRUST)
        testScheduler.runCurrent()
        val first = request
        val gate = machine.hold("sessions.answer")
        first.answer(connection, Answer.Approval("allow"))
        testScheduler.runCurrent()
        assertEquals("trust", request.summary.kind)
        first.answer(connection, Answer.Approval("deny"))
        gate.complete(Unit)
        machine.change(FakeMachine.project().sessionData { put("trust", "trusted") })
        testScheduler.runCurrent()
        assertFalse(request.closed)
        assertNull(request.failure)
        assertEquals(1, machine.params("sessions.answer").size)
        val other = SessionRequest("r-1", "trust", 1, 1)
        owner.actions.requestDetails("other", other)
        owner.actions.answer("other", other, Answer.Trust(true))
        testScheduler.runCurrent()
        assertNull(controls.request)
    }

    @Test
    fun aClosedItemOrChangedSummaryInvalidatesInputBeforeATap() = runTest {
        open()
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val first = request
        first.update(0) { Response().write("half", false) }
        machine.change(
            FakeMachine.session("s").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("id", "r-1")
                    put("seq", 1)
                    put("kind", "question")
                    put("at", 2)
                }
            }
        )
        testScheduler.runCurrent()
        assertNotSame(first, request)
        assertEquals("", request.responses.single().written.text)
        first.answer(connection, Answer.Dismiss)
        machine.publish(
            "s",
            buildJsonObject {
                put("id", "item-1")
                put("seq", 1)
                put("rev", 2)
                put("time", 1)
                put("kind", "request")
                put("request", "r-1")
                put("outcome", "cancelled")
                put("details", example(44).getValue("details"))
            },
        )
        testScheduler.runCurrent()
        assertTrue(request.closed)
        request.answer(connection, Answer.Dismiss)
        machine.restart()
        testScheduler.runCurrent()
        assertNull(controls.request)
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun aSupersededReadCannotReplaceANewerRequest() = runTest {
        lateinit var subscribe: kotlinx.coroutines.CompletableDeferred<Unit>
        open { subscribe = hold("timeline.subscribe") }
        val read = machine.hold("timeline.fetch")
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val pending = request
        assertNull(pending.details(connection))
        assertEquals(1, machine.params("timeline.fetch").size)
        machine.play("s", Turn.APPROVAL)
        val other =
            SessionActions(
                machine,
                { "other" },
                backgroundScope,
                StandardTestDispatcher(testScheduler),
            )
        other.requestDetails("s", pending.summary)
        other.answer("s", pending.summary, Answer.Dismiss)
        testScheduler.runCurrent()
        read.complete(Unit)
        subscribe.complete(Unit)
        testScheduler.runCurrent()
        pending.answer(connection, Answer.Dismiss)
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.answer").size)
        assertTrue(
            (request.details(connection) as SessionResult.Success).value is RequestDetails.Approval
        )
        assertNull(request.failure)
    }

    @Test
    fun aPausedQuestionKeepsItsDraftOverADisconnectButNotAReplacement() = runTest {
        open()
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        fun pause() {
            request.update(0) { Response().write("unsent", false) }
            owner.selected.value = "other"
            testScheduler.runCurrent()
        }
        pause()
        machine.drop()
        machine.connect()
        owner.selected.value = "s"
        testScheduler.runCurrent()
        assertEquals("unsent", request.responses.single().written.text)
        val previous = request
        pause()
        machine.play("s", Turn.QUESTION)
        val other =
            SessionActions(
                machine,
                { "other" },
                backgroundScope,
                StandardTestDispatcher(testScheduler),
            )
        other.requestDetails("s", previous.summary)
        other.answer("s", previous.summary, Answer.Dismiss)
        owner.selected.value = "s"
        testScheduler.runCurrent()
        assertNotSame(previous, request)
        assertTrue(previous.responses.isEmpty())
        assertTrue(request.responses.single().written.empty)
    }

    @Test
    fun lostAnswerRequiresNewDetailsAndANewTap() = runTest {
        open()
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val old = connection
        request.update(0) { Response().write("keep", false) }
        val gate = machine.hold("sessions.answer")
        machine.failNext("sessions.answer", "invalid_params", "echoed")
        repeat(2) { request.answer(old, Answer.Dismiss) }
        testScheduler.runCurrent()
        assertTrue(request.busy)
        request.update(0) { Response().write("changed", false) }
        machine.drop()
        testScheduler.runCurrent()
        assertNull(request.details(old))
        assertEquals("The connection was lost before the answer was confirmed.", request.failure)
        machine.connect()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("keep", request.responses.single().written.text)
        assertTrue(request.details(connection) is SessionResult.Success)
        request.answer(old, Answer.Dismiss)
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.answer").size)
        request.answer(connection, Answer.Dismiss)
        testScheduler.runCurrent()
        assertEquals(2, machine.params("sessions.answer").size)
        assertNull(controls.request)
    }

    @Test fun unchangedSummaryInANewEpochHasNoOldInputOrAnswer() = changedEpoch(false)

    @Test fun theEpochAloneInvalidatesAnAnswerBeforeThePanelUpdates() = changedEpoch(true)

    private fun changedEpoch(keepConnection: Boolean) = runTest {
        open(keepConnection)
        machine.publish(
            "s",
            example(44).changed {
                put("request", "r-1")
                put("seq", 1)
                put("rev", 1)
                put("time", 1)
            },
        )
        machine.change(
            FakeMachine.session("s").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("id", "r-1")
                    put("seq", 1)
                    put("kind", "question")
                    put("at", 1)
                }
            }
        )
        testScheduler.runCurrent()
        val previous = request
        previous.update(0) { Response().write("old", false) }
        machine.restart()
        if (keepConnection) {
            assertSame(previous, request)
            assertTrue(previous.details(connection) is SessionResult.Success)
            previous.answer(connection, Answer.Dismiss)
            assertFalse(previous.busy)
        }
        testScheduler.runCurrent()
        assertEquals("epoch-2", controls.epoch)
        assertEquals(previous.summary, request.summary)
        assertEquals("", request.responses.first().written.text)
        previous.answer(connection, Answer.Dismiss)
        testScheduler.runCurrent()
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun tapsCheckStateHoldAndTheCurrentDraftAgain() = runTest {
        open()
        val stale = Draft("old")
        controls.draft = Draft("new")
        controls.send(connection, stale, "fake", SendAction.SEND)
        controls.draft = Draft("blocked", 100001)
        controls.send(connection, controls.draft, "fake", SendAction.SEND)
        controls.draft = Draft("ready")
        val held =
            FakeMachine.session("s").sessionData {
                put("state", "working")
                putJsonObject("hold") {
                    put("reason", "work")
                    put("until", 5)
                }
            }
        machine.change(held)
        testScheduler.runCurrent()
        controls.send(connection, controls.draft, "fake", SendAction.SEND)
        controls.stop(connection, emptyMap())
        controls.stop(connection, mapOf("s" to SessionHold("work", 6)))
        testScheduler.runCurrent()
        assertTrue(machine.calls.none { it.method.startsWith("sessions.") })
        controls.stop(connection, mapOf("s" to SessionHold("work", 5)))
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.stop").size)
        machine.change(FakeMachine.session("s"))
        testScheduler.runCurrent()
        val gate = machine.hold("sessions.send")
        controls.send(connection, controls.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        controls.draft = Draft("ready")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("ready", controls.draft.text)
    }

    @Test
    fun narrowingOffersRequiresAnotherTapOnAnAvailableMode() = runTest {
        open()
        machine.change(FakeMachine.session("s", agent = "other"))
        testScheduler.runCurrent()
        controls.switch(connection, PermissionMode.AUTO)
        testScheduler.runCurrent()
        assertTrue(machine.params("sessions.setMode").isEmpty())
        machine.change(FakeMachine.session("s"))
        testScheduler.runCurrent()
        repeat(2) { controls.switch(connection, PermissionMode.ASK) }
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("ask"), machine.params("sessions.setMode").single()["mode"])
    }

    @Test
    fun anAgentSigningOutBeforeDispatchStopsTheStart() = runTest {
        open()
        val form = owner.newSession
        form.open(null)
        testScheduler.runCurrent()
        form.edit("first")
        val snapshot = machine.directory.snapshot.value
        val choices = form.choices(snapshot, snapshot.projectList(null))
        worker.paused = true
        form.start(connection, choices)
        testScheduler.runCurrent()
        assertNotNull(form.pending)
        form.updateAgents(listOf(choices.agent!!.copy(state = AgentState.SIGNED_OUT)))
        worker.resume()
        testScheduler.runCurrent()
        assertNull(form.pending)
        assertTrue(machine.params("sessions.start").isEmpty())
    }

    @Test
    fun aProjectRemovedBeforeDispatchStopsTheStartEvenBeforeTheFormUpdates() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val empty = FakeMachine(backgroundScope, emptyList())
        empty.connect()
        var visible = fake
        val link =
            object : MachineLink by fake {
                override val directory
                    get() = visible.directory
            }
        worker = PausableWorker(StandardTestDispatcher(testScheduler))
        owner = MachineSessions(link, "test", backgroundScope, MutableStateFlow(null), worker)
        val form = owner.newSession
        form.open(null)
        testScheduler.runCurrent()
        form.edit("first")
        val snapshot = fake.directory.snapshot.value
        worker.paused = true
        form.start(connection, form.choices(snapshot, snapshot.projectList(null)))
        testScheduler.runCurrent()
        assertNotNull(form.pending)
        visible = empty
        worker.resume()
        testScheduler.runCurrent()
        assertNull(form.pending)
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun aDisposedDispatchCannotStartAnAnswer() = runTest {
        open()
        machine.play("s", Turn.SECRET)
        testScheduler.runCurrent()
        val dispatch = SecretDispatch()
        dispatch.dispose()
        request.secret(connection, checkNotNull(request.confirmed(connection)), dispatch, null)
        assertFalse(request.busy)
        testScheduler.runCurrent()
        assertTrue(machine.params("sessions.answer").isEmpty())
    }

    @Test
    fun declineCannotAnswerWhileTheSheetIsOpen() = runTest {
        open()
        machine.play("s", Turn.SECRET)
        testScheduler.runCurrent()
        val details = checkNotNull(request.confirmed(connection))
        request.show(connection, details)
        request.secret(connection, details, SecretDispatch(), null)
        assertFalse(request.busy)
        testScheduler.runCurrent()
        assertTrue(machine.params("sessions.answer").isEmpty())
        assertEquals(details, request.sheet)
    }
}
