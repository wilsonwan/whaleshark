package io.github.wilsonwan.whaleshark

import java.net.URLDecoder
import org.junit.Assert.*
import org.junit.Test

class ProblemReportTest {
    private val facts =
        ReportFacts(
            "1.2.3",
            "Android 16",
            listOf("connection 1: server 0.7.0", "connection 2: Not connected"),
            listOf("connection 1: Fake agent 2.1"),
        )

    private fun part(url: String, name: String) =
        URLDecoder.decode(Regex("[?&]$name=([^&]*)").find(url)!!.groupValues[1], "UTF-8")

    @Test
    fun theDetailsNameConnectionsByNumber() {
        val expected =
            """
            App: 1.2.3
            System: Android 16
            Connections: 2
            - connection 1: server 0.7.0
            - connection 2: Not connected
            Agents:
            - connection 1: Fake agent 2.1
            """
                .trimIndent()
        assertEquals(expected, facts.text())
        assertEquals(
            "App: 1.2.3\nSystem: Android 16\nConnections: 0\nAgents: none listed",
            facts.copy(connections = emptyList(), agents = emptyList()).text(),
        )
    }

    @Test
    fun aShortReportFitsInTheLink() {
        val report = Report(" It & I broke\nat 100%", "To work +1", facts)
        val (url, clipboard) = report.issueLink()
        assertNull(clipboard)
        assertTrue(url.startsWith("$REPOSITORY/issues/new?title="))
        assertEquals("It & I broke", part(url, "title"))
        assertEquals(
            "### What happened\nIt & I broke\nat 100%\n\n### What you expected\nTo work +1\n\n### Details\n```\n${facts.text()}\n```",
            part(url, "body"),
        )
        assertEquals(
            "### What happened\nOnly this",
            part(Report("Only this", " ", null).issueLink().url, "body"),
        )
    }

    @Test
    fun aLongTitleIsCutBetweenCharacters() {
        fun title(text: String) = part(Report(text, "", null).issueLink().url, "title")
        assertEquals("🐋".repeat(80), title("🐋".repeat(80)))
        assertEquals("🐋".repeat(79) + "…", title("🐋".repeat(81)))
    }

    @Test
    fun whatTheLinkCannotCarryGoesToTheClipboard() {
        val many = facts.copy(agents = List(400) { "connection 1: Fake agent $it" })
        val details = Report("It broke", "", many).issueLink()
        assertEquals(many.text(), details.clipboard)
        assertTrue(
            part(details.url, "body")
                .endsWith(
                    "### Details\n```\nThe details are on the clipboard. Paste them here.\n```"
                )
        )
        val long = Report("It broke\n" + "a".repeat(LINK_LIMIT), "", facts)
        val whole = long.issueLink()
        assertEquals(long.text(), whole.clipboard)
        assertEquals("The report is on the clipboard. Paste it here.", part(whole.url, "body"))
        for (link in listOf(details, whole)) assertTrue(link.url.length <= LINK_LIMIT)
    }
}
