package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.MAX_TERMINAL_INPUT_BYTES
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TerminalInputTest {
    private val sent = mutableListOf<String>()
    private val reported = mutableListOf<String>()
    private var answer: suspend () -> SessionResult<Unit> = { Success(Unit) }

    private fun TestScope.input() =
        TerminalInput(
            this,
            {
                sent += it
                answer()
            },
            { reported += it.message },
        )

    @Test
    fun keysGoInOrderAndWhatWaitsGoesTogether() = runTest {
        val gate = CompletableDeferred<Unit>()
        answer = {
            gate.await()
            Success(Unit)
        }
        val input = input()
        input.push("a")
        runCurrent()
        input.push("b")
        input.push("c")
        runCurrent()
        assertEquals(listOf("a"), sent)
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals(listOf("a", "bc"), sent)
    }

    @Test
    fun aLongPasteIsCutBetweenCharacters() = runTest {
        val text = "x" + "🐋".repeat(MAX_TERMINAL_INPUT_BYTES / 4)
        input().push(text)
        advanceUntilIdle()
        assertEquals(2, sent.size)
        assertEquals(text, sent.joinToString(""))
        assertTrue(sent.all { it.encodeToByteArray().size <= MAX_TERMINAL_INPUT_BYTES })
    }

    @Test
    fun aBusyTerminalIsAskedAgainAndThenGivenUp() = runTest {
        answer = { Failure("busy", "terminal_busy") }
        val input = input()
        input.push("a")
        advanceUntilIdle()
        assertEquals(listOf("a", "a", "a", "a"), sent)
        assertEquals(listOf("The terminal is not reading input"), reported)
        answer = { Success(Unit) }
        input.push("b")
        advanceUntilIdle()
        assertEquals("b", sent.last())
    }

    @Test
    fun moreThanCanWaitIsRefused() = runTest {
        val input = input()
        input.push("x".repeat(MOST_INPUT))
        input.push("y".repeat(20))
        advanceUntilIdle()
        assertEquals(listOf("Too much input is waiting for the terminal."), reported)
        assertTrue(sent.none { 'y' in it })
    }
}
