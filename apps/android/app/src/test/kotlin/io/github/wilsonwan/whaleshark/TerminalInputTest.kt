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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
    fun bracketedLineBreaksAskForConfirmationEvenWithoutPrintableText() {
        for (text in listOf("\r", "\n", "\r\n", "\t\r\t", "\n\n")) {
            assertEquals(text, "\u001b[200~$text\u001b[201~".keyboardPaste())
        }
        assertNull("\r".keyboardPaste())
        assertNull("\n".keyboardPaste())
        assertNull("\u001b[200~\t\u001b[201~".keyboardPaste())
    }

    @Test
    fun aPasteCanBeSplitInsideACharacterOrABracket() {
        val text = "first\r🐋\rlast"
        for (output in listOf(text, "\u001b[200~$text\u001b[201~")) {
            val bytes = output.encodeToByteArray()
            for (at in 1 until bytes.size) {
                val paste = TerminalPaste(text)
                assertFalse(paste.take("other\rtext".encodeToByteArray()) { error(it) })
                assertTrue(paste.take(bytes.copyOf(at)) { error(it) })
                assertNull(paste.result)
                assertTrue(paste.take(bytes.copyOfRange(at, bytes.size)) { error(it) })
                assertEquals(output, paste.result)
            }
        }
    }

    @Test
    fun aKeyWithTheSameStartAsAPasteStillGoesFirst() {
        val text = "one\rtwo"
        for (key in listOf("o", "\u001b")) {
            val paste = TerminalPaste(text)
            assertTrue(paste.take(key.encodeToByteArray()) { sent += it })
            assertTrue(paste.take(text.encodeToByteArray()) { sent += it })
            assertEquals(text, paste.result)
        }
        assertEquals(listOf("o", "\u001b"), sent)
    }

    @Test
    fun theWholePasteFitsWithItsBracketsWhileAKeyIsOnTheWay() = runTest {
        val gate = CompletableDeferred<Unit>()
        answer = {
            gate.await()
            Success(Unit)
        }
        val input = input()
        input.push("a")
        runCurrent()
        val text = "\u001b[200~" + "🐋".repeat(MOST_INPUT / 4) + "\u001b[201~"
        input.push(text)
        gate.complete(Unit)
        advanceUntilIdle()
        assertEquals("a$text", sent.joinToString(""))
        assertTrue(reported.isEmpty())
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
