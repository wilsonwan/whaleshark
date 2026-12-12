package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.Answer
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.ChosenApproval
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.protocol.QuestionAnswer
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.protocol.TurnOutcome
import io.github.wilsonwan.whaleshark.protocol.readTimelineChange
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FakeMachineTest {
    private fun TestScope.record(machine: FakeMachine): MutableList<Event> {
        val log = mutableListOf<Event>()
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) {
            machine.events.collect { log.add(it) }
        }
        return log
    }

    private fun List<Event>.timeline() = filter {
        it.name == "timeline.changed"
    }
        .flatMap { readTimelineChange(it.data).items }

    private fun List<Event>.states() = filter {
        it.name == "directory.changed"
    }
        .flatMap { it.data.getValue("entities").jsonArray }
        .map { it.jsonObject }
        .filter { it.string("kind") == "session" }
        .map { it.getValue("data").jsonObject.string("state") }

    @Test
    fun scriptedRowsMatchTheSharedExamples() = runTest {
        val items =
            examples
                .getValue("items")
                .jsonArray
                .map { it.jsonObject }
                .filter { it.string("kind") in setOf("agent", "thinking", "tool") }
                .distinctBy { it.string("id") }
                .sortedBy { it.number("seq") }
        assertTrue(items.isNotEmpty())
        val machine = fake(rows = items)
        val store = testActions(machine).open("s")
        settle()
        val expected =
            SessionMethods.fetch.result(
                buildJsonObject {
                    put("items", JsonArray(items))
                    put("older", false)
                }
            )
        assertEquals(expected.items, store.view.items)
        val raw =
            examples
                .getValue("methods")
                .jsonObject
                .getValue("agents.list")
                .jsonObject
                .getValue("result")
                .jsonArray
                .first()
                .jsonObject
        val fromExamples = FakeMachine(backgroundScope, agents = raw)
        fromExamples.connect()
        assertEquals(
            SessionMethods.agents.result(raw),
            testActions(fromExamples).agents().success(),
        )
    }

    @Test
    fun scriptedStreamsEndBeforeTheDirectoryChanges() = runTest {
        for (turn in listOf(Turn.REPLY, Turn.TOOL, Turn.FAILURE)) {
            val machine = fake()
            val actions = testActions(machine)
            val store = actions.open("s")
            settle()
            val log = record(machine)
            machine.script(turn)
            actions.send("s", "hello").success()
            settle()
            val items = log.timeline()
            assertEquals(ItemContent.User("hello"), items.first().content)
            assertEquals("timeline.changed", log[log.lastIndex - 1].name)
            assertEquals("directory.changed", log.last().name)
            assertEquals(
                listOf("working", if (turn == Turn.FAILURE) "error" else "done"),
                log.states(),
            )
            assertEquals(2, store.view.items.size)
            assertEquals(items.last(), store.view.items.last())
            if (turn != Turn.FAILURE) {
                assertEquals(items[1].id, items[2].id)
                assertTrue(items[1].rev < items[2].rev)
            }
            when (turn) {
                Turn.REPLY -> {
                    assertTrue((items[1].content as ItemContent.Agent).streaming)
                    val final = items.last().content as ItemContent.Agent
                    assertFalse(final.streaming)
                    assertEquals("Hello world", final.text)
                }
                Turn.TOOL -> {
                    assertEquals(
                        ToolStatus.RUNNING,
                        (items[1].content as ItemContent.ToolRun).status,
                    )
                    assertEquals(
                        ToolStatus.DONE,
                        (items.last().content as ItemContent.ToolRun).status,
                    )
                }
                else ->
                    assertEquals(
                        TurnOutcome.FAILED,
                        (items.last().content as ItemContent.TurnEnd).outcome,
                    )
            }
        }
    }

    @Test
    fun scriptsWaitForThePersonAndPublishTheChoiceBeforeReturningToWork() = runTest {
        for ((turn, answer) in
            listOf(
                Turn.APPROVAL to Answer.Approval("deny"),
                Turn.QUESTION to Answer.Questions(listOf(QuestionAnswer(emptyList(), "README.md"))),
                Turn.QUESTION to Answer.Dismiss,
                Turn.TRUST to Answer.Trust(false),
            )) {
            val machine = fake()
            val actions = testActions(machine)
            actions.open("s")
            settle()
            val log = record(machine)
            machine.script(turn)
            actions.send("s", "hello").success()
            settle()
            assertEquals(listOf("working", "needs-you"), log.states())
            val summary = machine.summary()
            val pending = log.timeline().last()
            assertEquals(summary.seq, pending.seq)
            assertEquals(RequestOutcome.OPEN, (pending.content as ItemContent.Request).outcome)
            assertTrue(machine.calls("sessions.answer").isEmpty())
            actions.answer("s", summary, answer).success()
            settle()
            assertEquals(listOf("working", "needs-you", "working"), log.states())
            assertEquals("directory.changed", log.last().name)
            assertNull(machine.session().request)
            val last = log.timeline().last()
            assertEquals(pending.seq, last.seq)
            assertTrue(pending.rev < last.rev)
            val result = last.content as ItemContent.Request
            assertEquals(
                if (answer == Answer.Dismiss) RequestOutcome.DISMISSED else RequestOutcome.ANSWERED,
                result.outcome,
            )
            when (answer) {
                is Answer.Approval -> assertEquals(ChosenApproval("Deny", false), result.choice)
                is Answer.Questions -> assertEquals(answer.answers, result.answers)
                Answer.Dismiss -> assertNull(result.answers)
                is Answer.Trust -> {
                    assertEquals(false, result.trusted)
                    val project =
                        machine.directory.snapshot.value.entities.getValue(
                            EntityKey("project", "p")
                        )
                    assertEquals(ProjectTrust.UNTRUSTED, (project.data as EntityData.Project).trust)
                }
            }
            actions.stop("s").success()
            settle()
            assertEquals(
                TurnOutcome.STOPPED,
                (log.timeline().last().content as ItemContent.TurnEnd).outcome,
            )
            assertEquals("stopped", log.states().last())
        }
    }

    @Test
    fun aRestartCancelsAnOpenRequestAndInterruptsItsTurn() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val store = actions.open("s")
        settle()
        machine.script(Turn.APPROVAL)
        actions.send("s", "test").success()
        machine.restart()
        settle()
        assertEquals(SessionState.STOPPED, machine.session().state)
        assertNull(machine.session().request)
        val items = store.view.items
        assertEquals(RequestOutcome.CANCELLED, (items[1].content as ItemContent.Request).outcome)
        assertEquals(TurnOutcome.INTERRUPTED, (items.last().content as ItemContent.TurnEnd).outcome)
    }

    @Test
    fun trustAppliesToTheProjectAndTheOldestRemainingRequestStaysOpen() = runTest {
        val machine = fake(listOf("s", "other"))
        val actions = testActions(machine)
        machine.play("s", Turn.TRUST)
        machine.play("other", Turn.TRUST)
        machine.play("other", Turn.QUESTION)
        assertEquals("trust", machine.summary("other").kind)
        val request = machine.summary()
        actions.requestDetails("s", request).success()
        actions.answer("s", request, Answer.Trust(true)).success()
        assertEquals("question", machine.summary("other").kind)
        assertEquals(SessionState.NEEDS_YOU, machine.session("other").state)
        assertEquals(SessionState.WORKING, machine.session().state)
        val other = actions.open("other")
        settle()
        assertEquals(true, (other.view.items.first().content as ItemContent.Request).trusted)
    }

    @Test
    fun aTrustAnswerCannotResolveAQuestion() = runTest {
        val machine = fake()
        machine.play("s", Turn.QUESTION)
        val before = machine.directory.snapshot.value
        val params = buildJsonObject {
            put("session", "s")
            put("request", machine.summary().id)
            putJsonObject("answer") {
                put("kind", "trust")
                put("trusted", true)
            }
        }
        val error = runCatching { machine.call("sessions.answer", params) }.exceptionOrNull()
        assertTrue(error is CallException)
        assertEquals(
            "invalid_params",
            ((error as CallException).failure as CallFailure.Server).error.code,
        )
        assertEquals(before, machine.directory.snapshot.value)
    }

    @Test
    fun startingAnUnknownAgentCreatesNothing() = runTest {
        val machine = fake()
        val before = machine.directory.snapshot.value
        val result = testActions(machine).start("p", "absent", "hello")
        assertTrue(result is StartResult.Refused)
        assertEquals("unknown_agent", (result as StartResult.Refused).failure.code)
        assertEquals(before, machine.directory.snapshot.value)
    }

    @Test
    fun aHoldAloneAllowsSendingButAnActiveTurnDoesNot() = runTest {
        val entity = FakeMachine.session("s")
        val data =
            entity
                .getValue("data")
                .jsonObject
                .with("state", JsonPrimitive("working"))
                .with(
                    "hold",
                    buildJsonObject {
                        put("reason", "Build")
                        put("until", 99999)
                    },
                )
        val machine =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), entity.with("data", data)))
        machine.connect()
        val actions = testActions(machine)
        actions.send("s", "hello").success()
        assertEquals("session_busy", (actions.send("s", "again") as SessionResult.Failure).code)
        machine.play("s", Turn.REPLY)
        assertEquals(SessionState.WORKING, machine.session().state)
        actions.send("s", "now").success()
    }

    @Test
    fun activityAdvancesOnlyOnSend() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val before = machine.session().lastActivity
        actions.send("s", "hello").success()
        val sent = machine.session().lastActivity
        assertTrue(sent > before)
        machine.play("s", Turn.REPLY)
        assertEquals(sent, machine.session().lastActivity)
    }

    @Test
    fun invalidEventDisconnectsTheMachineAndItsStore() = runTest {
        val machine = fake()
        val store = testActions(machine).open("s")
        settle()
        assertTrue(store.view.current)
        machine.emit(change(1, 1))
        settle()
        assertFalse(machine.state.value is MachineState.Connected)
        assertFalse(store.view.current)
        machine.connect()
        settle()
        assertTrue(store.view.current)
    }
}
