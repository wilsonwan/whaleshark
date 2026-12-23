package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ApprovalChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NamedInputsTest {
    private fun listed(input: String) = namedInputs(input)?.map { it.name to it.value }

    @Test
    fun everyInputIsListedByItsNameWithWhatTheToolWorksOnFirst() {
        val input =
            """{"dryRun":false,"limit":5,"note":"","label":null,"file_path":"/x/a.txt",""" +
                """"metadata":{"url":"https://x","tags":["a","b"],"edits":[{"old":"1"},{}]}}"""
        assertEquals(
            listOf(
                "File path" to "/x/a.txt",
                "Dry run" to "false",
                "Limit" to "5",
                "Note" to "(empty)",
                "Label" to "null",
                "Metadata › url" to "https://x",
                "Metadata › tags" to "a\nb",
                "Metadata › edits › 1 › old" to "1",
                "Metadata › edits › 2" to "{}",
            ),
            listed(input),
        )
    }

    @Test
    fun nothingBelowTheDeepestLevelIsLeftOut() {
        val deep = """{"a":""".repeat(8) + """{"end":1}""" + "}".repeat(8)
        assertEquals(listOf("A" + " › a".repeat(7) to """{"end":1}"""), listed(deep))
    }

    @Test
    fun whatIsNotAListOfNamesIsShownAsItCame() {
        for (input in
            listOf(
                "rm -rf x",
                """["a"]""",
                "\"a\"",
                """{"cut": "of""",
                "{".repeat(9999),
            )) assertNull(
            input,
            namedInputs(input),
        )
        assertNull(namedInputs((0..100).joinToString(",", "{", "}") { "\"k$it\":$it" }))
    }

    @Test
    fun aButtonDoesNotSayTheSameTwiceUnlessTwoWouldReadTheSame() {
        fun labels(vararg given: Pair<String, Boolean>) =
            given
                .mapIndexed { i, (label, allows) -> ApprovalChoice("$i", label, allows) }
                .inWords()
                .map { it.label }
        assertEquals(
            listOf("Allow once", "Deny"),
            labels("Allow — Allow once" to true, "Deny — Deny" to false),
        )
        val more = "Allow — Yes, and accept all edits from now on"
        assertEquals(listOf(more, "Deny"), labels(more to true, "Deny" to false))
        val twice = listOf("Allow — Yes", "Allow — Once", "Allow — Yes, and tests")
        assertEquals(twice, labels(*twice.map { it to true }.toTypedArray()))
        assertEquals(
            listOf("Allow — Deny", "Deny — Allow"),
            labels("Allow — Deny" to true, "Deny — Allow" to false),
        )
    }
}
