package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.*
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.yield
import org.junit.Assert.*
import org.junit.Test

class PromptQueueTest {
    private val queue = PromptQueue()
    private val trust =
        HostKeyQuestion("a", "first", Address("studio", 22), "ssh-ed25519", "SHA256:example")
    private val question = SignInQuestion("second", "Code", true, null)

    @Test
    fun repliesStayWithTheirCallers() = runTest {
        val first = async { queue.trustHostKey(trust) }
        val second = async { queue.answer(question) }
        yield()
        val (a, b) = queue.pending.value
        assertEquals(trust, (a as Prompt.Trust).question)
        assertEquals(question, (b as Prompt.Answer).question)
        b.reply.complete(null)
        assertNull(second.await())
        assertFalse(first.isCompleted)
        a.reply.complete(true)
        assertTrue(first.await())
        assertTrue(queue.pending.value.isEmpty())
    }

    @Test
    fun cancellationAndTimeoutRemoveOnlyTheMatchingQuestion() = runTest {
        val hidden = async { queue.answer(question) }
        val timeout = async { withTimeoutOrNull(120000) { queue.trustHostKey(trust) } }
        yield()
        val first = queue.pending.value.first() as Prompt.Answer
        hidden.cancelAndJoin()
        assertFalse(first.reply.isCompleted)
        val remaining = queue.pending.value.single() as Prompt.Trust
        assertNull(timeout.await())
        assertFalse(remaining.reply.isCompleted)
        assertTrue(queue.pending.value.isEmpty())
    }

    @Test
    fun noticeReturnsWithoutAnAnswer() {
        val notice = SignInNotice("machine", "Continue", null)
        queue.notice(notice)
        val pending = queue.pending.value.single() as Prompt.Notice
        assertEquals(notice, pending.notice)
        queue.dismiss(pending)
        assertTrue(queue.pending.value.isEmpty())
        assertTrue("é".repeat(2048).fits(4096))
        assertFalse("é".repeat(2049).fits(4096))
    }
}
