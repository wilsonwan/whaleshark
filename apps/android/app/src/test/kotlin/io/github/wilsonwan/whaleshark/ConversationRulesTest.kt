package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextDecoration
import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class ConversationRulesTest {
    @Test
    fun githubBlocksAndInlineFormatting() = runTest {
        val body =
            parseMarkdown(
                """
                # Hello

                *a* **b** ~~c~~ `d` <i>literal</i>

                > quote

                1. one
                   - [x] two
                   - [ ] three

                ---

                | A | B |
                |---|---|
                | x | y |

                ```kt
                val a = 1

                ```

                    indented
                """
                    .trimIndent()
            )
        val heading = body.first() as MarkdownBlock.Prose
        assertTrue(heading.heading)
        assertEquals("Hello", heading.text.text.trim())
        val prose = (body[1] as MarkdownBlock.Prose).text
        assertEquals("a b c d <i>literal</i>", prose.text)
        val styles = prose.spanStyles.map { it.item }
        assertEquals(FontStyle.Italic, styles[0].fontStyle)
        assertEquals(FontWeight.Bold, styles[1].fontWeight)
        assertEquals(TextDecoration.LineThrough, styles[2].textDecoration)
        assertEquals(FontFamily.Monospace, styles[3].fontFamily)
        assertEquals("│", (body[2] as MarkdownBlock.Indented).marker)
        val list = body[3] as MarkdownBlock.Indented
        assertEquals("1.", list.marker)
        assertEquals(
            listOf("☑", "☐"),
            list.body.filterIsInstance<MarkdownBlock.Indented>().map { it.marker },
        )
        assertEquals(MarkdownBlock.Rule, body[4])
        assertEquals(
            listOf(listOf("A", "B"), listOf("x", "y")),
            (body[5] as MarkdownBlock.Table).rows.map { row -> row.map { it.text.trim() } },
        )
        assertEquals(MarkdownBlock.Code("kt", "val a = 1\n"), body[6])
        assertEquals(MarkdownBlock.Code(null, "indented"), body[7])
    }

    @Test
    fun linksImagesAndUnsupportedSchemes() = runTest {
        val body =
            parseMarkdown(
                "[x](http://a.b) ![whale](https://a.b/c) [bad](javascript:alert(1)) [file](file:///x) <https://a.b>"
            )
        val text = (body.single() as MarkdownBlock.Prose).text
        assertEquals(
            "x whale https://a.b/c bad javascript:alert(1) file file:///x https://a.b",
            text.text,
        )
        assertEquals(
            listOf("http://a.b", "https://a.b/c", "https://a.b"),
            text.getStringAnnotations("address", 0, text.length).map { it.item },
        )
    }

    private fun source(i: Int, rev: Long = 1) =
        MarkdownSource("$i", listOf("$i" to rev), "body $i", true)

    @Test
    fun shortCompletedProseMatchesMarkdownAndUncertainTextWaitsForTheParser() = runTest {
        val finished = source(1).copy(streaming = false)
        for (body in
            listOf(
                "Ready.",
                "It’s done (2 tests).\n\nThe next step is a re-check.",
                "Café: number 42, ready!",
                "A".repeat(1024),
                List(8) { "Short." }.joinToString("\n\n"),
            )) assertEquals(parseMarkdown(body), finished.copy(text = body).plain)
        assertNull(source(1).plain)
        assertNull(finished.copy(reveal = true).plain)
        for (body in
            listOf(
                "",
                "A".repeat(1025),
                List(9) { "Short." }.joinToString("\n\n"),
                "    code",
                "A line  \nbreak",
                "Heading\n---",
                "1. numbered",
                "Before\n\n- list",
                "A **strong** opinion",
                "A `command`",
                "A [link](https://example.org)",
                "An address https://example.org",
                "Hidden \u202etext",
            )) assertNull(body.take(40), finished.copy(text = body).plain)
    }

    @Test
    fun cachedRepliesMatchTheIdAndAllJoinedRevisions() = runTest {
        val joined =
            source(1)
                .copy(
                    revisions = listOf("a" to 1L, "b" to 2L),
                    text = "**together**",
                    streaming = false,
                )
        val cache = MarkdownCache()
        assertNull(cache.cached(joined))
        val parsed = cache.read(joined)
        assertSame(parsed, cache.cached(joined.copy()))
        assertNull(cache.cached(joined.copy(id = "other")))
        assertNull(cache.cached(joined.copy(revisions = listOf("a" to 1L, "b" to 3L))))
        assertNull(cache.cached(joined.copy(revisions = joined.revisions.drop(1))))
    }

    @Test
    fun parsingThrottlesNewRevisionsAndEvictsTheLeastRecentlyUsed() = runTest {
        val calls = mutableListOf<String>()
        val cache =
            MarkdownCache(
                {
                    calls.add(it)
                    emptyList()
                },
                { 0L },
                StandardTestDispatcher(testScheduler),
            )
        repeat(200) { cache.read(source(it)) }
        cache.read(source(0))
        assertEquals(200, calls.size)
        cache.read(source(200))
        cache.read(source(0))
        cache.read(source(1))
        assertEquals(listOf("body 200", "body 1"), calls.drop(200))
        for (rev in 2L..3L) {
            assertNull(kotlinx.coroutines.withTimeoutOrNull(249) { cache.read(source(0, rev)) })
            assertNotNull(kotlinx.coroutines.withTimeoutOrNull(251) { cache.read(source(0, rev)) })
        }
        assertEquals(204, calls.size)
    }

    @Test
    fun parsesALargeStreamingReplyOffTheCallingThread() = runTest {
        val caller = Thread.currentThread()
        val cache =
            MarkdownCache(
                parse = {
                    assertNotSame(caller, Thread.currentThread())
                    parseMarkdown(it)
                }
            )
        val body = "a".repeat(1024 * 1024 - 256)
        val reply = source(1).copy(text = "**$body**")
        val text = (cache.read(reply).single() as MarkdownBlock.Prose).text
        assertEquals(body, text.text)
        assertEquals(FontWeight.Bold, text.spanStyles.single().item.fontWeight)
    }

    @Test
    fun unplaceableTextFallsBackToSource() = runTest {
        val cache = MarkdownCache(parse = { error("unplaced") })
        assertEquals(listOf(MarkdownBlock.Prose(AnnotatedString("body 1"))), cache.read(source(1)))
    }

    @Test
    fun splitReplyKeepsItsRevisionsAndFormattingAcrossTheJoin() = runTest {
        fun item(i: Int, text: String, model: String? = null, author: String = "Agent") =
            TimelineItem(
                "a$i",
                i.toLong(),
                10L + i,
                1,
                ItemContent.Agent(author, model, text, i == 2),
                1,
            )
        val rows =
            conversationRows(
                listOf(
                    item(1, "**bo"),
                    item(2, "ld**"),
                    item(3, "other", "model"),
                    item(4, "another", "model", "Someone"),
                )
            )
        assertEquals(3, rows.size)
        val reply = checkNotNull(rows.first().markdown)
        assertEquals(listOf("a1" to 11L, "a2" to 12L), reply.revisions)
        assertTrue(reply.streaming)
        val text = (parseMarkdown(reply.text).single() as MarkdownBlock.Prose).text
        assertEquals("bold", text.text)
        assertEquals(FontWeight.Bold, text.spanStyles.single().item.fontWeight)
    }

    @Test
    fun toolWordsForEachStatusAndKind() {
        val output = ToolOutput(null, false)
        fun edit(kind: ChangeKind) =
            Tool.Edit(
                listOf(
                    FileChange(
                        kind,
                        "f",
                        if (kind == ChangeKind.RENAMED) "g" else null,
                        true,
                        null,
                        0,
                    )
                ),
                0,
            )
        val cases =
            listOf(
                Triple(Tool.Command("test", output, 3), "Running test", "Ran test"),
                Triple(Tool.Read("f", Lines(2, 4)), "Reading f lines 2–4", "Read f lines 2–4"),
                Triple(
                    Tool.Search("q\r\nmore", "p\nmore", 2, output),
                    "Searching q in p",
                    "Searched q in p",
                ),
                Triple(Tool.Fetch("url", output), "Fetching url", "Fetched url"),
                Triple(Tool.Other("tool", "detail", null, output), "tool detail", "tool detail"),
                Triple(edit(ChangeKind.ADDED), "Creating f", "Created f"),
                Triple(edit(ChangeKind.MODIFIED), "Editing f", "Edited f"),
                Triple(edit(ChangeKind.DELETED), "Deleting f", "Deleted f"),
                Triple(edit(ChangeKind.RENAMED), "Renaming g → f", "Renamed g → f"),
            )
        for ((tool, running, past) in cases) for (status in ToolStatus.entries) {
            val live = status == ToolStatus.RUNNING
            val line = ItemContent.ToolRun(tool, status, if (live) null else 65999).line()
            val extra =
                when (tool) {
                    is Tool.Command -> ", Exit 3"
                    is Tool.Search -> ", 2 results"
                    else -> ""
                }
            assertEquals(
                (if (live) running else past) +
                    ", " +
                    status.name.lowercase() +
                    extra +
                    if (live) "" else ", 1m 05s",
                line.name,
            )
        }
        assertEquals(
            listOf("0.0s", "9.9s", "10s", "59s", "1m 00s"),
            listOf(0L, 9999, 10000, 59999, 60000).map(::duration),
        )
    }

    @Test
    fun outputHandlesRewritesEscapesAndLimits() {
        val raw =
            "start\rgo\r\n\u001b[31mred\u001b[0m\u001b]title\u0007\u009b1m!\b\nX🐋\bY\u009dtitle\u009c\n"
        assertEquals(OutputLines("go\nred\nXY", 0), cleanOutput(raw))
        val lines = (1..2003).map(Int::toString)
        assertEquals(
            OutputLines(lines.drop(3).joinToString("\n"), 3),
            cleanOutput(lines.joinToString("\n")),
        )
        val large = "x".repeat(1024 * 1024 - 175)
        assertEquals(OutputLines(large, 0), cleanOutput(large))
    }

    @Test
    fun aWideLineNeverSplitsASurrogatePair() {
        val prefix = "x".repeat(1023)
        assertEquals(listOf(prefix, "🐋tail"), lineChunks(prefix + "🐋tail"))
        assertEquals(listOf(""), lineChunks(""))
    }

    @Test
    fun listItemsAndQuotesIndentEightLevelsThenKeepLiteralSource() = runTest {
        for (prefix in listOf("> ", "- ")) {
            for (depth in listOf(8, 9, 250, 3000)) {
                val body = prefix.repeat(depth) + "**end**"
                val cache = MarkdownCache()
                var block = cache.read(source(1).copy(text = body)).single()
                var count = 0
                while (block is MarkdownBlock.Indented) {
                    count++
                    block = block.body.single()
                }
                val text = (block as MarkdownBlock.Prose).text.text
                if (depth == 8) {
                    assertEquals(8, count)
                    assertEquals("end", text)
                } else {
                    if (depth == 9) assertEquals(8, count)
                    assertTrue(count <= 8)
                    assertEquals(prefix.repeat(depth - count) + "**end**", text)
                }
            }
        }
    }

    @Test
    fun onlyAsciiHttpAndHttpsSchemesBecomeLinks() = runTest {
        val allowed = listOf("http", "HtTp", "https", "HTTPS", "HTTPs")
        for (scheme in allowed + listOf("http\u017f", "ftp")) {
            val url = "$scheme://example.org/path"
            val text = (parseMarkdown("[visit]($url)").single() as MarkdownBlock.Prose).text
            val addresses = text.getStringAnnotations("address", 0, text.length).map { it.item }
            assertEquals(
                url,
                if (scheme in allowed) listOf(url) else emptyList<String>(),
                addresses,
            )
        }
        val bare = (parseMarkdown("www.example.org").single() as MarkdownBlock.Prose).text
        assertTrue(bare.getStringAnnotations("address", 0, bare.length).isEmpty())
    }

    @Test
    fun indentedCodeKeepsWhitespaceInsideItsContainer() = runTest {
        val quote = parseMarkdown(">     x\n>       y").single() as MarkdownBlock.Indented
        assertEquals(MarkdownBlock.Code(null, "x\n  y"), quote.body.single())
        val list = parseMarkdown("-     x\n      y").single() as MarkdownBlock.Indented
        assertEquals(MarkdownBlock.Code(null, "x\ny"), list.body.single())
    }

    private fun rowsOf(vararg parts: ItemContent) =
        conversationRows(
            parts.mapIndexed { i, part -> TimelineItem("i$i", i.toLong(), 1, 1, part, 1) }
        )

    @Test
    fun onlyLongRunsOfFinishedStepsAreGrouped() {
        val none = ToolOutput(null, false)
        fun run(tool: Tool, status: ToolStatus = ToolStatus.DONE) =
            ItemContent.ToolRun(tool, status, null)
        val command = run(Tool.Command("a", none, 0))
        val read = run(Tool.Read("f", null))
        val change = FileChange(ChangeKind.MODIFIED, "f", null, false, null, 0)
        val edit = run(Tool.Edit(listOf(change, change.copy(path = "g")), 1))
        val thought = ItemContent.Thinking("x", false)
        val user = ItemContent.User("hello")
        fun keys(vararg parts: ItemContent) = groupSteps(rowsOf(*parts)).map { it.key }
        assertEquals(
            listOf("i0", "i1", "i2", "i3"),
            keys(command, command, command, thought),
        )
        assertEquals(
            listOf("i0", "steps-i1", "i6", "i7"),
            keys(
                user,
                thought,
                command,
                read,
                read,
                edit,
                run(command.tool, ToolStatus.RUNNING),
                user,
            ),
        )
        val failed = run(Tool.Search("q", null, null, none), ToolStatus.FAILED)
        val group = groupSteps(rowsOf(command, command, read, read, edit, failed)).single()
        assertEquals(
            "Ran 2 commands, edited 3 files, read 1 file, searched 1 time, 1 failed",
            stepsLine(group.steps).name,
        )
    }

    @Test
    fun aGroupKeepsItsKeyWhenOlderStepsJoinIt() {
        val step = ItemContent.ToolRun(Tool.Read("f", null), ToolStatus.DONE, null)
        val rows = rowsOf(step, step, step, step, step, step)
        val before = groupSteps(rows.drop(2)).single().key
        assertEquals("steps-i2", before)
        assertEquals(before, groupSteps(rows, setOf(before)).single().key)
    }

    @Test
    fun aReplyIsNamedOnlyWhenItsAuthorOrModelChanges() {
        fun reply(model: String) = ItemContent.Agent("Agent", model, "text", false)
        val user = ItemContent.User("hello")
        assertEquals(
            listOf(true, true, false, true, true),
            rowsOf(reply("a"), user, reply("a"), user, reply("b")).map { it.named },
        )
    }
}
