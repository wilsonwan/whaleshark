package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.Answer
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MAX_SAFE_INTEGER
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class RequestDetailsTest {
    private val missing = Failure("The details of this request could not be found.")
    private val newer = Failure("This request needs a newer version of the app.")

    @Test
    fun currentItemsAvoidFetchingAndConcurrentReadersShareOneFetch() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val store = actions.open("s")
        settle()
        machine.play("s", Turn.TRUST)
        settle()
        val request = machine.summary()
        val trust = actions.requestDetails("s", request).success()
        assertEquals(RequestDetails.Trust("/demo", null), trust)
        assertTrue(machine.calls("timeline.fetch").isEmpty())
        store.close()
        val gate = machine.hold("timeline.fetch")
        val pair = List(2) { async { actions.requestDetails("s", request).success() } }
        settle()
        assertEquals(request.seq + 1, machine.calls("timeline.fetch").single().number("before"))
        gate.complete(Unit)
        assertEquals(listOf(trust, trust), pair.awaitAll())
        assertEquals(trust, actions.requestDetails("s", request).success())
        assertEquals(1, machine.calls("timeline.fetch").size)
        actions.stop("s").success()
        assertEquals(missing, actions.requestDetails("s", request))
    }

    @Test
    fun fourFetchesAtOnceAndSixteenCachedInAccessOrder() = runTest {
        val ids = List(17) { "s$it" }
        val machine = fake(ids)
        val actions = testActions(machine)
        ids.forEach { machine.play(it, Turn.QUESTION) }
        val gates = List(4) { machine.hold("timeline.fetch") }
        suspend fun read(index: Int) =
            actions.requestDetails(ids[index], machine.summary(ids[index])).success()
        val first = List(5) { async { read(it) } }
        settle()
        assertEquals(4, machine.calls("timeline.fetch").size)
        gates.forEach { it.complete(Unit) }
        first.awaitAll()
        for (i in 5..15) read(i)
        read(0)
        assertEquals(16, machine.calls("timeline.fetch").size)
        read(16)
        read(0)
        assertEquals(17, machine.calls("timeline.fetch").size)
        read(1)
        assertEquals(18, machine.calls("timeline.fetch").size)
    }

    @Test
    fun changedSummaryAndEpochDiscardLateReplies() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        machine.play("s", Turn.QUESTION)
        val old = machine.summary()
        val gate = machine.hold("timeline.fetch")
        val read = async { actions.requestDetails("s", old) }
        settle()
        machine.play("s", Turn.APPROVAL)
        machine.call(
            "sessions.answer",
            buildJsonObject {
                put("session", "s")
                put("request", old.id)
                putJsonObject("answer") {
                    put("kind", "question")
                    put("answers", JsonNull)
                }
            },
        )
        gate.complete(Unit)
        assertEquals(missing, read.await())
        val request = machine.summary()
        assertTrue(actions.requestDetails("s", request).success() is RequestDetails.Approval)
        machine.restart()
        assertEquals(missing, actions.requestDetails("s", request))
        assertTrue(actions.answer("s", request, Answer.Approval("allow")) is Failure)
    }

    @Test
    fun aRequestBesideAnOlderOneIsAnsweredOnlyAsItWasShown() = runTest {
        val machine = fake()
        repeat(2) { machine.play("s", Turn.APPROVAL) }
        val actions = testActions(machine)
        val store = actions.open("s")
        settle()
        val item = store.snapshot.value.items.last { it.content is ItemContent.Request }
        val content = item.content as ItemContent.Request
        val shown = content.details as RequestDetails.Approval
        val beside = SessionRequest(content.request, shown.kind, item.time, item.seq)
        assertNotEquals(machine.summary().id, beside.id)
        val yes = Answer.Approval(shown.choices.first { it.allows }.id)
        val connection = machine.state.value as MachineState.Connected
        suspend fun attempt(target: RequestDetails.Approval, answer: Answer = yes) =
            actions.write(connection) { answerBeside("s", beside, target, answer) }
        assertNull(attempt(shown.copy(more = "More")))
        assertNull(attempt(shown, Answer.Approval("other")))
        assertTrue(machine.calls("sessions.answer").isEmpty())
        attempt(shown)!!.success()
        settle()
        assertNull(attempt(shown))
        assertEquals(1, machine.calls("sessions.answer").size)
    }

    @Test
    fun onlyTheMatchingOpenSecretAcceptsTheDedicatedWrite() = runTest {
        for (turn in listOf(Turn.APPROVAL, Turn.TRUST, Turn.QUESTION, Turn.SECRET)) {
            val machine = fake()
            machine.play("s", turn)
            val actions = testActions(machine)
            val request = machine.summary()
            val details = actions.requestDetails("s", request).success()
            val connection = machine.state.value as MachineState.Connected
            suspend fun attempt(
                value: String?,
                seq: Long = request.seq,
                target: RequestDetails = details,
            ) = actions.write(connection) { secret("s", request.copy(seq = seq), target, value) }
            for (value in listOf(null, "test")) {
                assertTrue(attempt(value, request.seq + 1) is Failure)
                if (turn != Turn.SECRET) assertTrue(attempt(value) is Failure)
                assertTrue(attempt(value, target = RequestDetails.Secret("Other", null)) is Failure)
            }
            if (turn == Turn.SECRET) {
                assertTrue(attempt("abc") is Failure)
                for (answer in
                    listOf(
                        Answer.Dismiss,
                        Answer.Trust(true),
                        Answer.Questions(emptyList()),
                        Answer.Approval("allow"),
                    )) assertTrue(actions.answer("s", request, answer) is Failure)
                actions.stop("s").success()
                assertTrue(attempt("test") is Failure)
                assertTrue(attempt(null) is Failure)
            }
            assertTrue(machine.calls("sessions.answer").isEmpty())
        }
    }

    @Test
    fun aFreshConnectionMustReadAgainAndTheFakeKeepsOnlyTheOutcome() = runTest {
        for (value in listOf(null, " 🐋a ")) {
            val machine = fake()
            machine.play("s", Turn.SECRET)
            val actions = testActions(machine)
            val request = machine.summary()
            val details = actions.requestDetails("s", request).success()
            assertEquals(RequestDetails.Secret("Registry token", "Read a package"), details)
            machine.drop()
            machine.connect()
            val connection = machine.state.value as MachineState.Connected
            suspend fun answer() =
                actions.write(connection) { secret("s", request, details, value) }
            assertTrue(answer() is Failure)
            assertEquals(details, actions.requestDetails("s", request).success())
            assertEquals(2, machine.calls("timeline.fetch").size)
            var observed = false
            machine.inspectSecret = { observed = it == JsonPrimitive(value) }
            checkNotNull(answer()).success()
            assertTrue(observed)
            val store = actions.open("s")
            settle()
            val record = store.snapshot.value.items.single().content as ItemContent.Request
            assertEquals(if (value == null) "DISMISSED" else "ANSWERED", record.outcome.name)
            if (value != null) {
                assertTrue(value !in machine.calls("sessions.answer").toString())
                assertTrue(value !in record.toString())
            }
        }
    }

    private fun entity(seq: Long, kind: String = "trust") =
        FakeMachine.session("s").let { entity ->
            entity.with(
                "data",
                entity
                    .getValue("data")
                    .jsonObject
                    .with(
                        "request",
                        buildJsonObject {
                            put("id", "r")
                            put("kind", kind)
                            put("seq", seq)
                            put("at", 1)
                        },
                    ),
            )
        }

    private fun request(seq: Long, outcome: String = "open") = buildJsonObject {
        put("id", "i")
        put("seq", seq)
        put("rev", seq)
        put("time", 1)
        put("kind", "request")
        put("request", "r")
        put("outcome", outcome)
        putJsonObject("details") {
            put("kind", "trust")
            put("folder", "/path")
            put("why", JsonNull)
        }
    }

    @Test
    fun anUnchangedSummaryAfterRestartStillNeedsFreshDetails() = runTest {
        val machine =
            FakeMachine(backgroundScope, listOf(entity(1)), mapOf("s" to listOf(request(1))))
        machine.connect()
        val actions = testActions(machine)
        val summary = machine.summary()
        actions.requestDetails("s", summary).success()
        machine.restart()
        actions.requestDetails("s", summary).success()
        assertEquals(2, machine.calls("timeline.fetch").size)
        machine.change(entity(2))
        val gate = machine.hold("timeline.fetch")
        val pending = async { actions.requestDetails("s", machine.summary()) }
        settle()
        machine.restart()
        gate.complete(Unit)
        assertTrue(pending.await() is Failure)
    }

    @Test
    fun exactSequenceIdKindAndOpenOutcomeAreRequired() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        suspend fun read() = actions.requestDetails("s", machine.summary())
        machine.change(entity(MAX_SAFE_INTEGER))
        assertEquals(missing, read())
        machine.change(entity(1, "future"))
        assertEquals(newer, read())
        assertTrue(machine.calls("timeline.fetch").isEmpty())
        machine.change(entity(2))
        assertEquals(missing, read())
        machine.publish("s", request(1))
        assertEquals(missing, read())
        machine.publish("s", request(2, "cancelled"))
        assertEquals(missing, read())
        machine.publish("s", request(2).with("request", JsonPrimitive("wrong")))
        assertEquals(missing, read())
        machine.publish("s", request(2).with("details", JsonNull))
        assertEquals(newer, read())
        machine.change(entity(2, "approval"))
        machine.publish("s", request(2))
        assertEquals(missing, read())
        machine.change(entity(MAX_SAFE_INTEGER - 1))
        machine.publish("s", request(MAX_SAFE_INTEGER - 1))
        assertEquals(RequestDetails.Trust("/path", null), read().success())
        assertEquals(MAX_SAFE_INTEGER, machine.calls("timeline.fetch").last().number("before"))
    }

    @Test
    fun aReaderCannotRewriteCachedOrPublishedChoices() = runTest {
        val machine = fake()
        machine.play("s", Turn.APPROVAL)
        val actions = testActions(machine)
        suspend fun choices() =
            (actions.requestDetails("s", machine.summary()).success() as RequestDetails.Approval)
                .choices
        assertThrows(
            UnsupportedOperationException::class.java,
            (choices() as MutableList<*>)::clear,
        )
        assertEquals(2, choices().size)
        val store = actions.open("s")
        settle()
        val request = store.view.items.single().content as ItemContent.Request
        assertThrows(
            UnsupportedOperationException::class.java,
            (choices() as MutableList<*>)::clear,
        )
        assertEquals(2, (request.details as RequestDetails.Approval).choices.size)
    }

    @Test
    fun aSecretSummaryOutsideNeedsYouCannotBeReadOrAnswered() = runTest {
        val machine = fake()
        machine.play("s", Turn.SECRET)
        val actions = testActions(machine)
        val summary = machine.summary()
        val details = actions.requestDetails("s", summary).success()
        val row = entity(summary.seq, "secret")
        val data = row.getValue("data").jsonObject
        val same =
            data
                .getValue("request")
                .jsonObject
                .with("id", JsonPrimitive(summary.id))
                .with("at", JsonPrimitive(summary.at))
        machine.change(
            row.with("data", data.with("request", same).with("state", JsonPrimitive("working")))
        )
        assertEquals(summary, machine.summary())
        assertEquals(missing, actions.requestDetails("s", summary))
        val connection = machine.state.value as MachineState.Connected
        assertTrue(actions.write(connection) { secret("s", summary, details, null) } is Failure)
        assertTrue(machine.calls("sessions.answer").isEmpty())
    }
}
