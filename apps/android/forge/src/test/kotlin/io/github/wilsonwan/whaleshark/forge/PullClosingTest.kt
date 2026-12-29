package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PullClosingTest {
    private val widget = ForgeRepository("github", "acme", "widget")

    private class Computer(
        time: TestScope,
        val name: String = "one",
        val work: ForgeWork = ForgeWork(),
    ) {
        val fake = FakeMachine(time.backgroundScope, listOf(FakeMachine.project("p")))
        val actions =
            SessionActions(
                fake,
                { name },
                time.backgroundScope,
                StandardTestDispatcher(time.testScheduler),
            )
        val refusals = mutableMapOf<Int, ReplyError>()
        val states = mutableMapOf<Int, String>()
        val sent
            get() =
                fake.calls
                    .filter { it.method == WRITE }
                    .map { it.params.jsonObject.getValue("number").jsonPrimitive.int }

        init {
            fake.sends(WRITE) { params ->
                refusals.remove(params.getValue("number").jsonPrimitive.int)
            }
            fake.answers(WRITE) { params ->
                val number = params.getValue("number")
                val state = states[number.jsonPrimitive.int] ?: "closed"
                val row = fake.forge.example("setPullRequestState").getValue("pullRequest")
                val pull =
                    row.jsonObject +
                        mapOf(
                            "number" to number,
                            "state" to JsonPrimitive(state),
                            AT to JsonPrimitive(9),
                        )
                JsonObject(mapOf("pullRequest" to JsonObject(pull)))
            }
        }
    }

    private fun Computer.toClose(number: Int, login: String? = "ada") =
        PullToClose(fake, actions, work, "p", widget, number, "Title $number", login)

    private fun TestScope.closing() = PullClosing(backgroundScope)

    private fun TestScope.flush() = testScheduler.runCurrent()

    private val PullClosing.end
        get() = state.value.ended.last()

    private fun PullClosing.Ended.words() = left.map { Triple(it.pull.number, it.how, it.again) }

    @Test
    fun closesInOrderAndOneAtATime() = runTest {
        val one = Computer(this)
        one.fake.connect()
        flush()
        val gates = List(3) { one.fake.hold(WRITE) }
        val closing = closing()
        closing.start(listOf(3, 1, 2).map { one.toClose(it) } + one.toClose(4, login = null))
        flush()
        assertEquals(PullClosing.Running(1, 3), closing.state.value.running)
        closing.start(listOf(one.toClose(9)))
        for ((index, gate) in gates.withIndex()) {
            assertEquals(listOf(3, 1, 2).take(index + 1), one.sent)
            assertEquals(index + 1, closing.state.value.running?.at)
            assertEquals(null, one.work.written.value["p"])
            gate.complete(Unit)
            flush()
        }
        assertNull(closing.state.value.running)
        assertEquals(3, closing.end.closed)
        assertTrue(closing.end.left.isEmpty())
        assertEquals(1, one.work.written.value["p"])
        val params = one.fake.calls.first { it.method == WRITE }.params.jsonObject
        assertEquals(JsonPrimitive("closed"), params["state"])
        assertEquals(JsonPrimitive("ada"), params["login"])
        assertTrue(closing.isOver(one.toClose(3).key, 9))
        assertFalse(closing.isOver(one.toClose(3).key, 10))
        assertFalse(closing.isOver(one.toClose(4).key, 9))
        closing.dismiss(closing.end.id)
        assertEquals(PullClosing.State(), closing.state.value)
    }

    @Test
    fun aRefusalDoesNotStopTheOthersAndCanBeTriedAgain() = runTest {
        val one = Computer(this)
        one.fake.connect()
        flush()
        one.refusals[2] = ReplyError("forge_no_permission", "You may not close this pull request.")
        one.states[4] = "merged"
        val closing = closing()
        closing.start((1..4).map { one.toClose(it) })
        flush()
        assertEquals(listOf(1, 2, 3, 4), one.sent)
        assertEquals(2, closing.end.closed)
        assertEquals(
            listOf(
                Triple(2, NotClosed.How.REFUSED, true),
                Triple(4, NotClosed.How.REFUSED, false),
            ),
            closing.end.words(),
        )
        assertEquals("You may not close this pull request.", closing.end.left[0].reason)
        assertEquals("It is already merged.", closing.end.left[1].reason)
        assertTrue(closing.isOver(one.toClose(4).key, 9))
        closing.start(listOf(one.toClose(2)))
        flush()
        assertEquals(listOf(1, 2, 3, 4, 2), one.sent)
        assertEquals(listOf(0, 2), listOf(closing.end.left.size, closing.state.value.ended.size))
        assertEquals(listOf(4), closing.state.value.ended.first().left.map { it.pull.number })
        assertEquals(2, one.work.written.value["p"])
    }

    @Test
    fun aLostAnswerMayBeClosedAndTheRestGoesOn() = runTest {
        val one = Computer(this)
        one.fake.connect()
        flush()
        one.refusals[2] =
            ReplyError(
                "forge_failed",
                "The change may have happened. Load the item again. GitHub did not answer.",
            )
        val held = one.fake.hold(WRITE)
        val closing = closing()
        closing.start((1..3).map { one.toClose(it) })
        flush()
        testScheduler.advanceTimeBy(45_001)
        flush()
        held.complete(Unit)
        flush()
        assertEquals(listOf(1, 2, 3), one.sent)
        assertEquals(1, closing.end.closed)
        assertEquals(
            listOf(1, 2).map { Triple(it, NotClosed.How.UNKNOWN, false) },
            closing.end.words(),
        )
        assertEquals("GitHub did not answer.", closing.end.left[1].reason)
    }

    @Test
    fun aRateLimitEndsTheRestOfItsComputerOnly() = runTest {
        val work = ForgeWork()
        val one = Computer(this, "one", work)
        val two = Computer(this, "two", work)
        one.fake.connect()
        two.fake.connect()
        flush()
        one.refusals[1] = ReplyError("forge_rate_limited", "Too many requests.")
        val closing = closing()
        closing.start(listOf(one.toClose(1), two.toClose(2), one.toClose(3), two.toClose(4)))
        flush()
        assertEquals(listOf(1), one.sent)
        assertEquals(listOf(2, 4), two.sent)
        assertEquals(2, closing.end.closed)
        assertEquals(
            listOf(
                Triple(1, NotClosed.How.REFUSED, true),
                Triple(3, NotClosed.How.UNTRIED, true),
            ),
            closing.end.words(),
        )
        assertEquals("Too many requests.", closing.end.left[1].reason)
        assertEquals(setOf(one.fake), work.cooldown.value)
    }

    @Test
    fun withoutGitHubTheRestOfItsComputerIsNotTried() = runTest {
        val noNetwork =
            "The computer with the server cannot reach GitHub: network is unreachable. " +
                "Check its internet connection, then try again."
        val noNames = "check your internet connection or https://githubstatus.com"
        val down = "GitHub has a problem of its own (HTTP 502). Try again in a few minutes."
        val mayHave = "The change may have happened. Load the item again. "
        for ((said, how) in
            listOf(
                noNetwork to NotClosed.How.REFUSED,
                noNames to NotClosed.How.REFUSED,
                mayHave + noNetwork to NotClosed.How.UNKNOWN,
                mayHave + noNames to NotClosed.How.UNKNOWN,
                mayHave + down to NotClosed.How.UNKNOWN,
            )) {
            val one = Computer(this, "one")
            val two = Computer(this, "two")
            one.fake.connect()
            two.fake.connect()
            flush()
            for (number in listOf(1, 3, 5)) one.refusals[number] = ReplyError("forge_failed", said)
            val closing = closing()
            closing.start(
                listOf(one.toClose(1), two.toClose(2), one.toClose(3), two.toClose(4)) +
                    one.toClose(5)
            )
            flush()
            assertEquals(said, listOf(1), one.sent)
            assertEquals(listOf(2, 4), two.sent)
            assertEquals(2, closing.end.closed)
            assertEquals(
                listOf(
                    Triple(1, how, how == NotClosed.How.REFUSED),
                    Triple(3, NotClosed.How.UNTRIED, true),
                    Triple(5, NotClosed.How.UNTRIED, true),
                ),
                closing.end.words(),
            )
            assertEquals(
                List(3) { said.removePrefix(mayHave) },
                closing.end.left.map { it.reason },
            )
        }
    }

    @Test
    fun stopLetsTheRequestUnderWayEnd() = runTest {
        val one = Computer(this)
        one.fake.connect()
        flush()
        val held = one.fake.hold(WRITE)
        val closing = closing()
        closing.start((1..3).map { one.toClose(it) })
        flush()
        closing.stop()
        flush()
        assertTrue(closing.state.value.running!!.stopping)
        held.complete(Unit)
        flush()
        assertEquals(listOf(1), one.sent)
        assertEquals(1, closing.end.closed)
        assertEquals(
            listOf(2, 3).map { Triple(it, NotClosed.How.UNTRIED, true) },
            closing.end.words(),
        )
    }

    @Test
    fun aLostConnectionEndsItAndAReconnectDoesNotGoOn() = runTest {
        val one = Computer(this)
        one.fake.connect()
        flush()
        one.fake.hold(WRITE)
        val closing = closing()
        closing.start((1..3).map { one.toClose(it) })
        flush()
        one.fake.drop()
        one.fake.connect()
        flush()
        assertEquals(listOf(1), one.sent)
        assertEquals(0, closing.end.closed)
        assertEquals(
            listOf(
                Triple(1, NotClosed.How.UNKNOWN, false),
                Triple(2, NotClosed.How.UNTRIED, true),
                Triple(3, NotClosed.How.UNTRIED, true),
            ),
            closing.end.words(),
        )
    }

    @Test
    fun openStoresReadAgainAndKeepWhatWasWritten() = runTest {
        val one = Computer(this)
        one.fake.connect()
        flush()
        fun open(item: String) =
            ForgeStore(one.fake, one.actions, backgroundScope, "p", ForgeTab.PULLS, item, one.work)
                .also { flush() }
        val shown = open("42")
        val other = open("43")
        fun ForgeStore.write(text: String) {
            begin(ForgeOperation.COMMENT, state.value)
            val form = checkNotNull(state.value.form)
            update(form, form.copy(body = text))
        }
        shown.write("Not sent yet")
        other.write("Nor this")
        val repository = checkNotNull(shown.state.value.repository)
        fun reads() =
            one.fake.calls
                .filter { it.method == "forge.pullRequest" }
                .map { it.params.jsonObject.getValue("number").jsonPrimitive.int }
        assertEquals(listOf(42, 43), reads())
        val held = CompletableDeferred<Unit>()
        one.fake.sends(WRITE) {
            held.await()
            null
        }
        val closing = closing()
        closing.start(
            listOf(41, 42).map {
                one.toClose(it).copy(repository = repository, shownBy = setOf("p", "q"))
            }
        )
        flush()
        assertEquals(listOf(42, 43), reads())
        assertFalse(other.state.value.stale)
        held.complete(Unit)
        flush()
        assertEquals(listOf(42, 43, 42), reads())
        assertFalse(shown.state.value.stale)
        assertTrue(other.state.value.stale)
        assertEquals("Not sent yet", shown.state.value.form?.body)
        assertEquals("Nor this", other.state.value.form?.body)
        assertEquals(mapOf("p" to 1, "q" to 1), one.work.written.value)
    }

    private companion object {
        const val WRITE = "forge.setPullRequestState"
        const val AT = "updatedAt"
    }
}
