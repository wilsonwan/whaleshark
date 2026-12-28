package io.github.wilsonwan.whaleshark.protocol

import org.junit.Assert.*
import org.junit.Test

class SubagentWordTest {
    private fun word(text: String, from: String? = "child") =
        QueueEntry("e", "follow-up", text, 1, emptyList(), from).subagentWord()

    @Test
    fun aReportAndAQuestionAreToldByTheirFirstLine() {
        assertEquals(
            SubagentWord("Say \"hi\" (soon)", question = false),
            word("Subagent \"Say \"hi\" (soon)\" (child) ended its turn: done. The following"),
        )
        assertEquals(
            SubagentWord("Hours", question = true),
            word("Subagent \"Hours\" (child) is waiting for an answer to question q1. Use"),
        )
        assertEquals(
            SubagentWord("Hours", question = false),
            word("Session \"Hours\" (child) ended its turn: failed: no. The following"),
        )
    }

    @Test
    fun everyOtherMessageStaysAsItIs() {
        val text = "Subagent \"Hours\" (child) ended its turn: done."
        assertNull(word(text, from = null))
        assertNull(word(text, from = "other"))
        assertNull(word("See: $text"))
        assertNull(word("Subagent \"Hours\" (child) says hello"))
    }
}
