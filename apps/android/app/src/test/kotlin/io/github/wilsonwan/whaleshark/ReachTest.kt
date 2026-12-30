package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import org.junit.Assert.*
import org.junit.Test

class ReachTest {
    private val deny = ApprovalChoice("no", "Deny", false)

    private fun allow(label: String, reach: ChoiceReach? = null, words: String? = null) =
        ApprovalChoice(label, label, true, reach, words)

    private fun said(vararg choices: ApprovalChoice) =
        (choices.toList() + deny).reaches()?.map { it.words to it.button }

    @Test
    fun eachReachSaysHowFarItGoesAndWhatTheButtonDoes() {
        assertEquals(
            listOf(
                "Only this time" to "Allow",
                "Only for this turn" to "Allow",
                "For the rest of this session" to "Allow for now",
                "Always: In this folder" to "Always allow",
                "Always" to "Always allow",
            ),
            said(
                allow("a", ChoiceReach.ONCE),
                allow("b", ChoiceReach.TURN),
                allow("c", ChoiceReach.SESSION, "for this session"),
                allow("d", ChoiceReach.ALWAYS, "In this folder"),
                allow("e", ChoiceReach.ALWAYS),
            ),
        )
    }

    @Test
    fun aSessionRuleStaysWithItsChoiceAndTheShortestReachComesFirst() {
        val session =
            ApprovalChoice(
                "allow-session",
                "Allow ls * for this session",
                true,
                ChoiceReach.SESSION,
                "ls *",
            )
        val once = allow("Allow once", ChoiceReach.ONCE)
        val reaches = listOf(session, deny, once).reaches()!!
        assertEquals(once, reaches.first().choice)
        val picked = reaches.last()
        assertEquals("For the rest of this session: ls *", picked.words)
        assertEquals("Allow for now", picked.button)
        assertEquals("allow-session", picked.choice.id)
        assertEquals(
            "Only for this turn",
            listOf(session, allow("Allow for this turn"), deny).reaches()!!.first().words,
        )
    }

    @Test
    fun aDurationByItselfIsNotRepeatedButTheEntireRuleIsKept() {
        for (words in
            listOf(
                "For this session",
                "Allow for the rest of this session",
                "In this session",
            )) assertEquals(
            "For the rest of this session",
            said(allow("Yes", ChoiceReach.SESSION, words))!!.single().first,
        )
        val rule = "Read(" + "src/".repeat(20) + "**)"
        assertEquals(
            "For the rest of this session: $rule",
            said(allow("Yes", ChoiceReach.SESSION, rule))!!.single().first,
        )
    }

    @Test
    fun anOlderServerIsUnderstoodOnlyByTheExactWords() {
        assertEquals(
            listOf("Only this time" to "Allow", "For the rest of this session" to "Allow for now"),
            said(allow("Allow once"), allow("allow for this session")),
        )
        for (label in
            listOf("Allow", "Allow once and more", "Yes, always", "Approve edits")) assertNull(
            label,
            said(allow("Allow once"), allow(label)),
        )
    }

    @Test
    fun choicesThatWouldReadTheSameKeepTheirOwnLabels() =
        assertEquals(
            listOf("Only this time", "one", "two"),
            said(
                    allow("one", ChoiceReach.ALWAYS),
                    allow("two", ChoiceReach.ALWAYS),
                    allow("three", ChoiceReach.ONCE),
                )
                ?.map { it.first },
        )

    @Test
    fun theLineIsShownWhenThereIsSomethingToSay() {
        fun shown(vararg choices: ApprovalChoice) = choices.toList().reaches()!!.show()
        assertFalse(shown(allow("a", ChoiceReach.ONCE)))
        assertTrue(shown(allow("a", ChoiceReach.ALWAYS)))
        assertTrue(shown(allow("a", ChoiceReach.ONCE), allow("b", ChoiceReach.SESSION)))
    }
}
