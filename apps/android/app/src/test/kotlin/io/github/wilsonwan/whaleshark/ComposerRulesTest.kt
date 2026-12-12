package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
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

internal fun JsonObject.sessionData(block: JsonObjectBuilder.() -> Unit) = changed {
    put("data", getValue("data").jsonObject.changed(block))
}

class ComposerRulesTest {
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
    fun holdsThirtyTwoDraftsAcrossMachinesEvictingTheOldestEdit() {
        val drafts = Drafts()
        val keys = (0..32).map { DraftKey("machine-${it % 2}", "s${it/2}") }
        keys.take(32).forEachIndexed { i, key -> drafts[key] = Draft("draft $i") }
        keys.take(32).forEachIndexed { i, key -> assertEquals("draft $i", drafts[key].text) }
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

    private lateinit var machine: FakeMachine
    private lateinit var owner: MachineSessions
    private val controls
        get() = checkNotNull(owner.composer)

    private val connection
        get() = checkNotNull(owner.connection)

    private val request
        get() = checkNotNull(controls.request)

    private suspend fun TestScope.open(setup: FakeMachine.() -> Unit = {}) {
        machine =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s"),
                    FakeMachine.session("other"),
                ),
            )
        machine.connect()
        machine.setup()
        owner =
            MachineSessions(
                machine,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        owner.selected.value = "s"
        testScheduler.runCurrent()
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
        old.send(source, old.draft)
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
        controls.send(source, controls.draft)
        controls.switch(source, PermissionMode.AUTO)
        controls.stop(connection, null)
        testScheduler.runCurrent()
        assertEquals(3, machine.params("agents.list").size)
        assertTrue(machine.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun aLostReplyNeverRepeatsAnyWrite() = runTest {
        open()
        controls.draft = Draft("keep me")
        for (action in listOf("send", "setMode", "stop")) {
            val method = "sessions.$action"
            val gate = machine.hold(method)
            repeat(2) {
                when (action) {
                    "send" -> controls.send(connection, controls.draft)
                    "stop" -> controls.stop(connection, null)
                    else -> controls.switch(connection, PermissionMode.AUTO)
                }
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
            controls.stop(connection, null)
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
        first.update(0, Response().write("half", false))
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
            SessionActions(machine, "other", backgroundScope, StandardTestDispatcher(testScheduler))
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
    fun lostAnswerRequiresNewDetailsAndANewTap() = runTest {
        open()
        machine.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val old = connection
        request.update(0, Response().write("keep", false))
        val gate = machine.hold("sessions.answer")
        machine.failNext("sessions.answer", "invalid_params", "echoed")
        repeat(2) { request.answer(old, Answer.Dismiss) }
        testScheduler.runCurrent()
        assertTrue(request.busy)
        request.update(0, Response().write("changed", false))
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

    @Test
    fun unchangedSummaryInANewEpochHasNoOldInputOrAnswer() = runTest {
        open()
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
        previous.update(0, Response().write("old", false))
        machine.restart()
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
        controls.send(connection, stale)
        controls.draft = Draft("blocked", 100001)
        controls.send(connection, controls.draft)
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
        controls.send(connection, controls.draft)
        controls.stop(connection, null)
        controls.stop(connection, SessionHold("work", 6))
        testScheduler.runCurrent()
        assertTrue(machine.calls.none { it.method.startsWith("sessions.") })
        controls.stop(connection, SessionHold("work", 5))
        testScheduler.runCurrent()
        assertEquals(1, machine.params("sessions.stop").size)
        machine.change(FakeMachine.session("s"))
        testScheduler.runCurrent()
        val gate = machine.hold("sessions.send")
        controls.send(connection, controls.draft)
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
}
