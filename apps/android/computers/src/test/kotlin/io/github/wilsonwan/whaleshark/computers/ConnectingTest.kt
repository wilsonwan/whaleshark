package io.github.wilsonwan.whaleshark.computers

import io.github.wilsonwan.whaleshark.protocol.Access
import io.github.wilsonwan.whaleshark.protocol.AccessOutcome
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ConnectingTest {
    private val links = FakeLinks()
    private val joins = mutableListOf<Pair<String, Boolean>>()
    private val results = mutableMapOf<String, ArrayDeque<JoinResult>>()
    private val joined = mutableListOf<Pair<String, ListedComputer>>()
    private var hasKey = true

    private val entrance =
        object : Entrance {
            override suspend fun device() =
                if (hasKey) Entrance.Device("Pixel 6", Access.random()) else null

            override suspend fun join(computer: ListedComputer, letIn: Boolean): JoinResult {
                joins += computer.name to letIn
                return results[computer.name]?.removeFirstOrNull() ?: JoinResult.NoAccess
            }
        }

    private fun answers(name: String, vararg all: JoinResult) {
        results[name] = ArrayDeque(all.toList())
    }

    private fun test(body: suspend TestScope.() -> Unit) =
        runTest(UnconfinedTestDispatcher()) { body() }

    private fun TestScope.connect(vararg computers: ListedComputer = arrayOf(kiln)) =
        Connecting(
            computers.toList(),
            links,
            entrance,
            backgroundScope,
            testScheduler::currentTime,
        ) { id, computer ->
            joined += id to computer
        }

    private val Connecting.step
        get() = state.value.step

    private val Connecting.end
        get() = (step as? ConnectStep.Ended)?.end

    /** A request whose carrying server says by itself that this device was let in. */
    private fun TestScope.letInByServer(
        done: List<String> = listOf(kiln.id)
    ): Pair<Connecting, FakeLink> {
        val link = links.add(lathe)
        val connecting = connect()
        links.offer(link)
        links.end(link, AccessOutcome(true, done))
        return connecting to link
    }

    private fun assertOnlyTried() = assertEquals(setOf(false), joins.map { it.second }.toSet())

    @Test
    fun aServerThatSaysLetInByItselfConnectsToNothingWhileThePersonSaysNo() = test {
        val (connecting) = letInByServer()
        assertTrue(connecting.step is ConnectStep.Comparing)
        connecting.compared(false)
        connecting.compared(true)
        assertEquals(Ending.NOT_SAME, connecting.end)
        assertEquals(listOf("Kiln"), connecting.state.value.waiting)
        assertOnlyTried()
    }

    @Test
    fun letInBeforeANumberWasShownIsIgnored() = test {
        val link = links.add(lathe)
        val connecting = connect()
        links.end(link, AccessOutcome(true, listOf(kiln.id)))
        connecting.compared(true)
        assertEquals(ConnectStep.Asking(), connecting.step)
        assertOnlyTried()
    }

    @Test
    fun letInAtAComputerThatWasNotAskedForConnectsToNothing() = test {
        val (connecting) = letInByServer(listOf(press.id))
        connecting.compared(true)
        assertEquals(Ending.PROBLEMS, connecting.end)
        assertEquals(
            listOf(ProblemAt("Kiln", Problem.NotConnected)),
            connecting.state.value.problems,
        )
        assertOnlyTried()
    }

    @Test
    fun closingALostConnectionAndFiveMinutesConnectToNothing() = test {
        val (lost, link) = letInByServer()
        links.drop(link)
        assertEquals(Ending.LOST, lost.end)
        val (late, second) = letInByServer()
        advanceTimeBy(Access.lifetime - 1.seconds)
        assertTrue(late.step is ConnectStep.Comparing)
        advanceTimeBy(2.seconds)
        assertEquals(Ending.EXPIRED, late.end)
        links.drop(second)
        val (closed) = letInByServer()
        closed.close()
        for (one in listOf(lost, late, closed)) one.compared(true)
        runCurrent()
        assertOnlyTried()
    }

    @Test
    fun connectsWithoutAQuestionWhereThisDeviceHasAccess() = test {
        links.add(lathe)
        answers("Kiln", JoinResult.Joined("m1"))
        val connecting = connect()
        assertEquals(Ending.CONNECTED, connecting.end)
        assertFalse(connecting.hasAsked)
        assertEquals(listOf("m1" to kiln), joined)
        assertEquals(emptyList<Call>(), links.calls)
    }

    @Test
    fun opensOnlyAfterAnotherDeviceGaveItsValueAndKeepsToTheFirst() = test {
        answers("Kiln", JoinResult.NoAccess, JoinResult.Joined("m1"))
        val link = links.add(lathe)
        val connecting = connect()
        assertEquals(ConnectStep.Asking(), connecting.step)
        assertEquals(emptyList<Call>(), links.of("access.open"))
        val value = links.offer(link)
        links.offer(link)
        val opened = links.of("access.open").single().params
        assertEquals(value, opened.getValue("value").jsonPrimitive.content)
        val number = (connecting.step as ConnectStep.Asking).number
        assertEquals(6, number?.length)
        links.end(link, AccessOutcome(true, listOf(kiln.id)))
        assertEquals(ConnectStep.Comparing(checkNotNull(number)), connecting.step)
        assertEquals(listOf("Kiln" to false), joins)
        connecting.compared(true)
        assertEquals(Ending.CONNECTED, connecting.end)
        assertEquals(listOf("Kiln" to false, "Kiln" to true), joins)
        assertEquals(emptyList<Call>(), links.of("access.cancel"))
    }

    @Test
    fun hearsAnotherDeviceThatAnswersBeforeTheReply() = test {
        val link = links.add(lathe)
        link.answers["access.ask"] = {
            links.offer(link)
            json("request" to requestId)
        }
        val connecting = connect()
        assertTrue((connecting.step as ConnectStep.Asking).number != null)
        assertEquals(1, links.of("access.open").size)
    }

    @Test
    fun saysByNameWhatTheOtherDeviceCouldNotDo() = test {
        answers("Kiln", JoinResult.NoAccess, JoinResult.Joined("m1"))
        val link = links.add(lathe)
        val connecting = connect(kiln, press)
        links.offer(link)
        links.end(
            link,
            AccessOutcome(
                true,
                listOf(kiln.id, lathe.id),
                listOf(AccessOutcome.Problem(press.id, AccessOutcome.FAILED)),
            ),
        )
        assertEquals(listOf("Kiln"), connecting.state.value.waiting)
        connecting.compared(true)
        assertEquals(Ending.PROBLEMS, connecting.end)
        assertEquals(listOf(kiln), connecting.state.value.connected)
        assertEquals(
            listOf(ProblemAt("Press", Problem.NotLetIn)),
            connecting.state.value.problems,
        )
        assertEquals(listOf("Kiln"), joins.filter { it.second }.map { it.first })
    }

    @Test
    fun anotherHostKeyAndNoAnswerAreSaidAndNotAskedFor() = test {
        links.add(lathe)
        answers("Kiln", JoinResult.OtherKey)
        answers("Press", JoinResult.Unreachable())
        val connecting = connect(kiln, press)
        assertEquals(
            listOf(
                ProblemAt("Kiln", Problem.OtherKey),
                ProblemAt("Press", Problem.Unreachable()),
            ),
            connecting.state.value.problems,
        )
        assertEquals(emptyList<Call>(), links.calls)
    }

    @Test
    fun saysWhyItCannotAsk() = test {
        assertEquals(Ending.NOT_CONNECTED, connect().end)
        links.old = true
        assertEquals(Ending.OLD_SERVERS, connect().end)
        hasKey = false
        assertEquals(Ending.NO_KEY, connect().end)
        hasKey = true
        links.add(lathe).answers["access.ask"] = { null }
        assertEquals(Ending.LOST, connect().end)
    }

    @Test
    fun aRefusalTheEndOfTheTimeAndALostConnectionEachEndIt() = test {
        val ends =
            mapOf<Ending, (FakeLink) -> Unit>(
                Ending.REFUSED to { links.end(it, AccessOutcome(false)) },
                Ending.EXPIRED to { links.end(it, AccessOutcome(null)) },
                Ending.LOST to {},
            )
        for ((end, act) in ends) {
            val link = links.add(lathe)
            val connecting = connect()
            links.offer(link)
            act(link)
            links.drop(link)
            assertEquals(end, connecting.end)
        }
    }

    @Test
    fun closingTakesTheRequestBack() = test {
        links.add(lathe)
        val connecting = connect()
        assertNull(links.of("access.cancel").firstOrNull())
        connecting.close()
        assertEquals(1, links.of("access.cancel").size)
    }

    @Test
    fun aRequestUsesOnlyItsOriginalConnections() = test {
        val first = links.add(lathe)
        links.add(press)
        connect()
        links.drop(first)
        links.add(lathe)
        assertEquals(2, links.of("access.ask").size)
    }

    @Test
    fun anUnansweredRequestExpiresAndIsTakenBack() = test {
        links.add(lathe)
        val connecting = connect()
        advanceTimeBy(Access.lifetime)
        runCurrent()
        assertEquals(Ending.EXPIRED, connecting.end)
        assertEquals(1, links.of("access.cancel").size)
    }

    @Test
    fun anAnswerAtTheDeadlineIsTooLateEvenBeforeTheTimerRuns() = test {
        val link = links.add(lathe)
        val connecting = connect()
        links.offer(link)
        advanceTimeBy(Access.lifetime)
        links.end(link, AccessOutcome(true, listOf(kiln.id)))
        assertEquals(Ending.EXPIRED, connecting.end)
    }

    @Test
    fun aFullServerDoesNotKeepAnExpiredRequestAlive() = test {
        links.add(press).answers["access.ask"] = { null }
        val carrier = links.add(lathe)
        val connecting = connect()
        assertEquals(ConnectStep.Asking(), connecting.step)
        links.end(carrier, AccessOutcome(null))
        assertEquals(Ending.EXPIRED, connecting.end)
    }

    @Test
    fun losingTheCarrierWhileAnotherServerIsOpenMeansAskAgain() = test {
        val carrier = links.add(lathe)
        val connecting = connect()
        links.add(press)
        links.drop(carrier)
        assertEquals(Ending.LOST, connecting.end)
    }
}
