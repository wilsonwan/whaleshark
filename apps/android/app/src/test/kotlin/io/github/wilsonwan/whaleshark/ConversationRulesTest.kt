package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextDecoration
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import java.net.URI
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class ConversationRulesTest {
    @Test
    fun formulasKeepTheirDelimitersAndWaitForTheEnd() = runTest {
        suspend fun words(text: String): AnnotatedString {
            val source = MarkdownSource("answer", emptyList(), text, streaming = true)
            return (parseMarkdown(text, answer = source).single() as MarkdownBlock.Prose).text
        }
        fun math(text: AnnotatedString) = text.getStringAnnotations(FORMULA, 0, text.length)
        for (literal in
            listOf(
                "From $5 to $10",
                "\$HOME/bin:\$PATH",
                "ssh \$USER@\$HOST",
                "\\\$x$",
                "$ x$ and \$x $ and \$x$2",
                "Keep $$" + "x$$ and \\[x\\] inside",
                "Use `\$x$ \\(a\\)`",
            )) assertTrue(literal, math(words(literal)).isEmpty())
        val code = parseMarkdown("```tex\n\$x$\n```").single() as MarkdownBlock.Code
        assertFalse(code.words.hasStringAnnotations(FORMULA, 0, code.words.length))
        for ((start, end) in
            listOf(
                "\$x *a* + y" to "$",
                "\\(x_1^2" to "\\)",
                "$$\n\\frac{1}{2}" to "\n$$",
                "\\[\\sqrt{x}" to "\\]",
            )) {
            val partial = words(start)
            assertEquals(start, partial.text)
            assertTrue(math(partial).isEmpty())
            val complete = words(start + end)
            assertEquals(start + end, math(complete).single().item)
            assertEquals(start + end, complete.text)
            assertNotNull(formulaLayout(complete.text) { _, size -> size })
        }
    }

    @Test
    fun displayMathKeepsItsSourceInsideQuotesAndLists() = runTest {
        val display = "$$\nx > y\n$$"
        val power = "\$\$x^2$$"
        for ((markdown, expected) in
            listOf(
                "> $$\n> x > y\n> $$" to display,
                "- $power" to power,
                "1. \\[x^2\\]" to "\\[x^2\\]",
            )) {
            val block = parseMarkdown(markdown).single() as MarkdownBlock.Indented
            val words = (block.body.single() as MarkdownBlock.Prose).text
            assertEquals(expected, words.text)
            assertEquals(
                expected,
                words.getStringAnnotations(FORMULA, 0, words.length).single().item,
            )
            assertEquals(
                expected,
                selectionText(listOf(words.withFormulaPictures(setOf(expected)))),
            )
        }
    }

    @Test
    fun commonMathCommandsDrawTheirSymbolsAndKeepTextSpaces() {
        for ((body, expected) in
            listOf(
                "x \\leq 5" to "x≤5",
                "x \\geq 5" to "x≥5",
                "\\left(x\\right)" to "(x)",
                "\\text{a word}" to "a word",
                "\\Delta x" to "Δx",
                "a \\to b" to "a→b",
                "a \\approx b" to "a≈b",
                "\\partial x" to "∂x",
            )) {
            val glyphs = StringBuilder()
            val box =
                formulaLayout("$" + body + "$") { text, size ->
                    glyphs.append(text)
                    text.length * size
                }
            assertNotNull(body, box)
            assertEquals(body, expected, glyphs.toString())
        }
    }

    @Test
    fun unsupportedOrBrokenMathStaysSource() = runTest {
        for (body in
            listOf(
                "\\input{a}",
                "\\href{a}{b}",
                "\\frac{x}",
                "x^{",
                "x__2",
                "\\left(x",
                "x\\right)",
                "\\text{a",
                "\\text{\\input{a}}",
            )) {
            val source = "$" + body + "$"
            val words = (parseMarkdown(source).single() as MarkdownBlock.Prose).text
            assertEquals(source, words.text)
            assertNull(formulaLayout(source) { _, size -> size })
        }
    }

    @Test
    fun fencesShareTheFileColoursAndKeepOffsetsAcrossLines() {
        val code = "/* start\n end */ const n = 12"
        val spans = fencedColours("js", code)
        assertEquals(spans, fencedColours("JavaScript", code))
        assertEquals(
            listOf("/* start", " end */", "const", "12"),
            spans.map { code.substring(it.start, it.end) },
        )
        for ((name, short) in listOf("python" to "py", "kotlin" to "kt", "typescript" to "ts")) {
            val coloured = fencedColours(name, "return 5")
            assertTrue(coloured.isNotEmpty())
            assertEquals(coloured, fencedColours(short, "return 5"))
        }
        assertTrue(fencedColours("unknown", code).isEmpty())
    }

    @Test
    fun tabSeparatedCellsPreserveTabsQuotesAndNewlines() {
        assertEquals(
            "A\tB\tC\n\t\"a\tb\"\t\"say \"\"hi\"\"\nagain\"",
            tabSeparated(listOf(listOf("A", "B", "C"), listOf("", "a\tb", "say \"hi\"\nagain"))),
        )
    }

    @Test
    fun aGuideJoinsItsWrappedLinesWithOneSpace() = runTest {
        fun texts(blocks: List<MarkdownBlock>): List<String> = blocks.flatMap {
            when (it) {
                is MarkdownBlock.Prose -> listOf(it.text.text)
                is MarkdownBlock.Indented -> texts(it.body)
                else -> emptyList()
            }
        }
        val source =
            "one\ntwo\n\n1. three\n   **four**\n   five\n   - six\n     seven\n\n> eight\n> nine\n\nten  \neleven"
        assertEquals(
            listOf("one two", "three four five", "six seven", "eight nine", "ten\neleven"),
            texts(parseMarkdown(source, guide = URI("https://example.org/"))),
        )
    }

    @Test
    fun revealedTableWordsKeepTheTableAndTheirAnswerPart() = runTest {
        val table = "| Name | Count |\n| --- | --- |\n| Oak\u200btree | 3 |"
        val answer =
            MarkdownSource(
                "a",
                listOf("a" to 1L, "b" to 1L),
                table,
                streaming = false,
                ends = listOf(table.indexOf("Oak"), table.length),
            )
        val block = parseMarkdown(table, answer = answer).single() as MarkdownBlock.Table
        val cell = markedText(block.rows.last().first())
        val tree = cell.subSequence(cell.length - 4, cell.length)
        assertEquals("tree", tree.text)
        assertEquals(table, tree.getStringAnnotations(TABLE_SOURCE, 0, tree.length).single().item)
        assertEquals("b", tree.getStringAnnotations(ANSWER_PART, 0, tree.length).single().item)
    }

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

    @Test
    fun aLinkToAThreadShowsItsWordsAlone() = runTest {
        val link = "[Blue \\[big\\] a\\\\b, **bold**](thread:766izfh9qBxFkaLASMFc1w)"
        val body = parseMarkdown("Look at $link.")
        val text = (body.single() as MarkdownBlock.Prose).text
        assertEquals("Look at Blue [big] a\\b, bold.", text.text)
        assertEquals(0, text.getStringAnnotations("address", 0, text.length).size)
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
            val word =
                when {
                    status == ToolStatus.CANCELLED -> "stopped"
                    status == ToolStatus.DONE && tool is Tool.Command -> "failed"
                    else -> status.name.lowercase()
                }
            assertEquals(word == "failed", line.problem)
            val ended = status == ToolStatus.DECLINED || status == ToolStatus.CANCELLED
            val words =
                when {
                    live -> "$running, $word"
                    ended && tool !is Tool.Other ->
                        word.replaceFirstChar(Char::uppercase) + " " + past.substringAfter(' ')
                    else -> "$past, $word"
                }
            assertEquals(words + extra + if (live) "" else ", 1m 05s", line.name)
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

    private val none = ToolOutput(null, false)

    private fun run(tool: Tool, status: ToolStatus = ToolStatus.DONE) =
        ItemContent.ToolRun(tool, status, null)

    private fun edit(vararg paths: String, lines: List<DiffLine>? = null, omitted: Long = 0) =
        run(
            Tool.Edit(
                paths.map { path ->
                    val hunks = lines?.let { listOf(Hunk(1, 1, it)) }
                    FileChange(ChangeKind.MODIFIED, path, null, false, hunks, 0)
                },
                omitted,
            )
        )

    private val command = run(Tool.Command("a", none, 0))
    private val read = run(Tool.Read("f", null))
    private val thought = ItemContent.Thinking("x", false)
    private val user = ItemContent.User("hello", startsTurn = true)
    private val reply = ItemContent.Agent("Agent", null, "text", false)

    private fun line(vararg parts: ItemContent) = stepsLine(rowsOf(*parts).single().steps).name

    private fun snapshot(vararg parts: ItemContent) =
        TimelineSnapshot(
            items =
                parts.mapIndexed { i, part ->
                    TimelineItem("i$i", i.toLong(), 10L + i, i * 100L, part, 1)
                }
        )

    private val watch =
        user.copy(automatic = "watch", automaticId = "42", turn = TurnModel(null, null))
    private val report =
        user.copy(
            text = "Subagent \"Build\" (child) ended its turn: done.",
            from = "child",
            turn = TurnModel(null, null),
        )

    @Test
    fun earlierReportsKeepTheirWorkAndTheNewestAnswerStaysOutside() {
        val source = snapshot(report, command, reply, watch, reply, report, reply)
        for (mode in ReaderMode.entries) {
            val page = ConversationPage(source, mode = mode, foldReports = true)
            val rows = page.shown(connected = true, works = false)
            val closed = rows.withReports(page.reports, emptySet(), null)
            if (mode == ReaderMode.FULL) {
                assertEquals(rows, closed)
                continue
            }
            assertEquals("2 earlier reports", closed.first().words)
            assertEquals(listOf("reports-i0", "i5", "i6"), closed.map { it.key })
            val opened = rows.withReports(page.reports, setOf("reports-i0"), null)
            assertTrue(opened.first().opened)
            assertEquals(rows, opened.drop(1))
            assertEquals(opened, rows.withReports(page.reports, emptySet(), 4L))
        }
        assertTrue(ConversationPage(source).reports.isEmpty())
        assertTrue(
            ConversationPage(source, coordinator = true, foldReports = true).reports.isEmpty()
        )
    }

    @Test
    fun loadingOlderReportsKeepsTheGroupOpenAndTheSameAnswerVisible() {
        val source = snapshot(watch, reply, report, reply, watch, reply, report, reply)
        val recent = source.copy(items = source.items.drop(2), pageBoundary = 2)
        val page = ConversationPage(recent, foldReports = true)
        val rows = page.shown(connected = true, works = false)
        val button = rows.withReports(page.reports, emptySet(), null).first()
        assertEquals("2 earlier reports", button.words)
        val opened = setOf(button.key)
        assertEquals(rows, rows.withReports(page.reports, opened, null).drop(1))

        val loaded = ConversationPage(source, page.keys, foldReports = true)
        val all = loaded.shown(connected = true, works = false)
        val shown = all.withReports(loaded.reports, opened, null)
        assertEquals("3 earlier reports", shown.first().words)
        assertTrue(shown.first().opened)
        assertEquals(all, shown.drop(1))
        val closed = all.withReports(loaded.reports, opened - shown.first().key, null)
        assertEquals(listOf("i6", "i7"), closed.drop(1).map { it.key })
    }

    @Test
    fun theLimitCountsCodePointsAcrossPartsAndACompleteLongAnswerCanReplaceAShortOne() {
        val first = reply.copy(text = "  " + "🐟".repeat(199))
        val last = reply.copy(text = "a ")
        val long = reply.copy(text = "🐟".repeat(200))
        val source = snapshot(watch, first, last, report, long, last, watch, reply)
        assertEquals(
            listOf(ReportFold(source.items.first(), 3, listOf("reports-i0"))),
            source.reportFolds(false),
        )
    }

    @Test
    fun reportsNeverCrossUncertainHistoryOrHidePersonalAnswersAndAction() {
        val correction = user.copy(startsTurn = false, continuesTurn = true)
        val question =
            report.copy(text = "Subagent \"Build\" (child) is waiting for an answer to question q")
        val independent = report.copy(text = report.text.replace("Subagent", "Session"))
        for (middle in
            listOf(
                listOf(user.copy(turn = TurnModel(null, null)), reply, command, reply),
                listOf(watch, reply, correction, reply),
                listOf(question, reply),
                listOf(independent, reply),
                listOf(report.copy(from = "wrong"), reply),
                listOf(watch.copy(automaticId = "01"), reply),
                listOf(watch.copy(turn = null), reply),
                listOf(ItemContent.Notice(report.text, startsTurn = true), reply),
                listOf(watch, reply.copy(streaming = true)),
                listOf(watch, reply.copy(text = "  ")),
                listOf(watch, reply, thought),
                listOf(watch, asks(ApprovalSubject.Command("a")), reply),
                listOf(watch, run(command.tool, ToolStatus.FAILED), reply),
                listOf(
                    ItemContent.AgentSwitch(SwitchedAgent("a", "A"), SwitchedAgent("b", "B"), 0)
                ),
                listOf(
                    ItemContent.SessionMove(
                        MoveDirection.TO,
                        NamedComputer("desk", "Desk"),
                        "b",
                        false,
                    )
                ),
            ) + TurnOutcome.entries.map { listOf(watch, reply, ItemContent.TurnEnd(it, null)) }) {
            val source = snapshot(report, reply, *middle.toTypedArray(), watch, reply)
            assertTrue(middle.toString(), source.reportFolds(false).isEmpty())
        }
        val away =
            report.copy(
                from = "away-for:12345678-1234-1234-1234-123456789012:child",
                text = report.text.replace("ended", "on Desk ended"),
            )
        val source = snapshot(away, reply, watch, reply)
        assertTrue(source.copy(pageBoundary = 2).reportFolds(false).isEmpty())
        assertTrue(source.copy(detached = true).reportFolds(false).isEmpty())
        assertTrue(source.reportFolds(true).isEmpty())
        assertEquals(1, source.reportFolds(false).single().count)
    }

    @Test
    fun aCommandCanOpenItsOwnTurnOnlyWithSavedComparisons() {
        val source =
            snapshot(
                reply,
                user,
                command,
                user.copy(startsTurn = false),
                reply,
                user,
                edit("a"),
                reply,
            )
        for (mode in ReaderMode.entries) {
            val rows =
                ConversationPage(source, mode = mode, savedTurns = true)
                    .shown(connected = true, works = false)
            assertEquals(listOf(1L, 5L), rows.mapNotNull { it.reviewTurn })
        }
        val older = ConversationPage(source).shown(connected = true, works = false)
        assertEquals(1, older.count { it.part == RowPart.CHANGES })
        assertTrue(older.none { it.reviewTurn != null })
    }

    @Test
    fun theThreeModesReadTheSameItemsAndOnlyBalancedGroupsAdjacentCalls() {
        val progress = reply.copy(text = "Checking")
        val done = reply.copy(text = "Complete")
        val source = snapshot(user, progress, thought, command, edit("a"), done)
        fun rows(mode: ReaderMode) =
            ConversationPage(source, mode = mode).shown(connected = true, works = false)
        val balanced = rows(ReaderMode.BALANCED)
        assertEquals(listOf("i0", "i1", "steps-i2", "i5", "changes-i4"), balanced.map { it.key })
        assertEquals(source.items.subList(2, 5), balanced[2].steps)
        val full = rows(ReaderMode.FULL)
        assertEquals(source.items, full.filter { it.part != RowPart.CHANGES }.map { it.item })
        for (index in 2..4) {
            assertEquals(ReaderMode.FULL, full[index].stepMode)
            assertSame(source.items[index], full[index].steps.single())
        }
        val minimal = rows(ReaderMode.MINIMAL)
        assertEquals(listOf(RowPart.ITEM, RowPart.STEPS, RowPart.ITEM), minimal.map { it.part })
        assertEquals("Complete", minimal.last().markdown?.text)
        assertEquals(listOf("i5" to 15L), minimal.last().markdown?.revisions)
        assertEquals(source.items.subList(2, 5), minimal[1].steps)
        assertEquals(progress, source.items[1].content)
        assertEquals(balanced, rows(ReaderMode.BALANCED))
    }

    @Test
    fun revealingAnUpdateKeepsThePartsOnEitherSideOfHiddenWorkSeparate() {
        val source =
            snapshot(
                user,
                reply.copy(text = "Looking "),
                reply.copy(text = "closer"),
                command,
                reply.copy(text = "One "),
                reply.copy(text = "answer"),
            )
        val page = ConversationPage(source, mode = ReaderMode.MINIMAL)
        val answer = page.shown(true, false).last().markdown
        assertEquals("One answer", answer?.text)
        assertEquals(listOf("i4" to 14L, "i5" to 15L), answer?.revisions)
        val rows = page.shown(true, false, revealed = "i2")
        assertEquals("Looking closer", rows[1].markdown?.text)
        assertEquals(listOf("i1" to 11L, "i2" to 12L), rows[1].markdown?.revisions)
        assertEquals(1, rows.indexOf("i2", 2))
        assertEquals(listOf(source.items[3]), rows[2].steps)
        assertSame(answer, rows.last().markdown)
    }

    @Test
    fun minimalKeepsSeparateTurnsEvenWhenTheAgentStartsOneOrNeverAnswers() {
        val started = ItemContent.Notice("Scheduled work", startsTurn = true)
        val failed = run(Tool.Read("missing", null), ToolStatus.FAILED)
        val end = ItemContent.TurnEnd(TurnOutcome.INTERRUPTED, "Lost connection")
        val source = snapshot(user, command, reply, started, reply, failed, end, user, reply)
        val page = ConversationPage(source, mode = ReaderMode.MINIMAL)
        val shown = page.shown(true, false)
        assertEquals(
            listOf("i0", "i1", "i2", "i3", "i5", "i6", "i7", "i8"),
            shown.map { it.item.id },
        )
        assertEquals(listOf(source.items[5]), shown[4].failures)
        assertEquals(listOf(source.items[5]), page.opened(shown[4].key, shown)?.steps)
        assertEquals(listOf(source.items[1]), page.opened(shown[1].key, shown)?.steps)
        assertEquals(listOf("i2", "i8"), shown.filter { it.isAnswer }.map { it.key })
        assertNull(page.steps)
        val revealed = page.shown(true, false, revealed = "i4")
        assertEquals(4, revealed.indexOf("i4", 4))
        assertEquals(listOf("i4" to 14L), revealed[4].markdown?.revisions)
        assertEquals(2, revealed.count { it.part == RowPart.STEPS })
    }

    @Test
    fun eachSideChatQuestionStartsItsOwnWorkAndClearsThePreviousUpdate() {
        val first = ItemContent.User("How many rows?")
        val second = ItemContent.User("How many columns?")
        val source = snapshot(first, command, reply, second)
        val active = ConversationPage(source, mode = ReaderMode.MINIMAL, side = true)
        assertNull(active.update)
        assertNull(active.steps)
        assertEquals(source.items.last().time, active.working?.since)
        assertEquals(listOf("i0", "i1", "i2", "i3"), active.shown(true, true).map { it.item.id })

        val done =
            ConversationPage(
                snapshot(first, command, reply, second, read, reply.copy(text = "Three")),
                active.keys,
                ReaderMode.MINIMAL,
                side = true,
            )
        val rows = done.shown(true, false)
        assertEquals(listOf("i2", "i5"), rows.filter { it.isAnswer }.map { it.key })
        assertEquals(listOf("i1"), done.opened(rows[1].key, rows)?.steps?.map { it.id })
        assertEquals(listOf("i4"), done.opened(rows[4].key, rows)?.steps?.map { it.id })
    }

    @Test
    fun importedAnswersKeepTheirOwnStepsWhenTheNextTurnIsSteered() {
        val imported = ItemContent.User("Earlier question")
        val steer = ItemContent.User("Include totals", continuesTurn = true)
        val history =
            snapshot(
                imported,
                command,
                reply,
                imported,
                read,
                reply,
                user,
                command,
                reply,
                steer,
                read,
            )
        val page = ConversationPage(history, mode = ReaderMode.MINIMAL)
        val rows = page.shown(true, true)
        assertEquals(listOf("i2", "i5"), rows.filter { it.isAnswer }.map { it.key })
        assertEquals(
            listOf("i1", "i4"),
            rows.filter { it.part == RowPart.STEPS }.map { it.steps.single().id },
        )
        assertEquals(listOf("i7", "i10"), page.steps?.steps?.map { it.id })
        assertEquals(history.items[6].time, page.working?.since)
        val older = history.copy(items = history.items.take(6), older = true)
        val importedPage = ConversationPage(older, mode = ReaderMode.MINIMAL)
        assertEquals(
            listOf("i2", "i5"),
            importedPage.shown(true, false).filter { it.isAnswer }.map { it.key },
        )
        val short = snapshot(command, reply, imported, reply).copy(older = true)
        val shortPage = ConversationPage(short, mode = ReaderMode.MINIMAL)
        assertEquals(
            listOf("i1", "i3"),
            shortPage.shown(true, false).filter { it.isAnswer }.map { it.key },
        )
        val tail = history.copy(items = history.items.drop(7), older = true, pageBoundary = 7)
        val live = ConversationPage(tail, mode = ReaderMode.MINIMAL)
        assertEquals("text", live.update)
        assertEquals(listOf("i7", "i10"), live.steps?.steps?.map { it.id })
    }

    @Test
    fun importedCorrectionKeepsBothCommandsEvenBeforeTheOpeningQuestionLoads() {
        val correction = ItemContent.User("Skip the header", continuesTurn = true)
        val source =
            snapshot(
                user.copy(text = "Count the rows"),
                command,
                reply.copy(text = "Checking the total."),
                correction,
                run(Tool.Command("count data", none, 0)),
                reply.copy(text = "Twelve rows"),
                user.copy(text = "How many columns?"),
                read,
                reply.copy(text = "Three columns"),
            )
        val tail = source.copy(items = source.items.drop(1), older = true, pageBoundary = 1)
        val partial = ConversationPage(tail, mode = ReaderMode.MINIMAL)
        val visible = partial.shown(true, false)
        assertEquals(listOf("i3", "i1", "i5", "i6", "i7", "i8"), visible.map { it.item.id })
        val key = visible[1].key
        val commands = listOf(source.items[1], source.items[4])
        assertEquals(commands, partial.opened(key, visible)?.steps)
        val question = source.items.first()
        val notice = question.copy(content = ItemContent.Notice("Earlier messages were left out."))
        for (opening in listOf(question, notice)) {
            val history = source.copy(items = listOf(opening) + tail.items)
            val complete = ConversationPage(history, partial.keys, ReaderMode.MINIMAL)
            val rows = complete.shown(true, false)
            assertEquals(listOf("i0") + visible.map { it.item.id }, rows.map { it.item.id })
            assertEquals(commands, complete.opened(key, rows)?.steps)
            assertEquals(listOf(source.items[7]), complete.opened(rows[5].key, rows)?.steps)
        }
    }

    @Test
    fun importedAnswersWithCommandsStaySeparateAsTheOpeningQuestionLoads() {
        val source =
            snapshot(
                ItemContent.User("Count rows"),
                read,
                command,
                reply.copy(text = "Twelve rows"),
                ItemContent.User("Count columns"),
                run(Tool.Command("count columns", none, 0)),
                reply.copy(text = "Three columns"),
            )
        val tail = source.copy(items = source.items.drop(2), older = true, pageBoundary = 2)
        val partial = ConversationPage(tail, mode = ReaderMode.MINIMAL)
        val shown = partial.shown(true, false)
        assertEquals(listOf("i2", "i3", "i4", "i5", "i6"), shown.map { it.item.id })
        val key = shown[3].key
        assertEquals(listOf(source.items[5]), partial.opened(key, shown)?.steps)
        val complete = ConversationPage(source, partial.keys, ReaderMode.MINIMAL)
        val rows = complete.shown(true, false)
        assertEquals(listOf("i0", "i2", "i3", "i4", "i5", "i6"), rows.map { it.item.id })
        assertEquals(listOf(source.items[5]), complete.opened(key, rows)?.steps)
        assertEquals(source.items.subList(1, 3), complete.opened(rows[1].key, rows)?.steps)
    }

    @Test
    fun anImportedCorrectionKeepsItsStepsWithOrWithoutAnotherQuestion() {
        val history =
            snapshot(
                ItemContent.User("Count the rows"),
                read,
                command,
                reply.copy(text = "Checking the total."),
                ItemContent.User("Skip the header", continuesTurn = true),
                run(Tool.Command("count data", none, 0)),
                reply.copy(text = "Twelve rows"),
                ItemContent.User("How many columns?"),
                reply.copy(text = "Three"),
            )
        for (later in listOf(false, true)) {
            val source = if (later) history else history.copy(items = history.items.take(7))
            val tail = source.copy(items = source.items.drop(2), older = true, pageBoundary = 2)
            val partial = ConversationPage(tail, mode = ReaderMode.MINIMAL)
            val visible = partial.shown(true, false)
            val expected = listOf("i4", "i2", "i6") + if (later) listOf("i7", "i8") else emptyList()
            assertEquals(expected, visible.map { it.item.id })
            val key = visible[1].key
            assertEquals(listOf("i2", "i5"), partial.opened(key, visible)?.steps?.map { it.id })
            val complete = ConversationPage(source, partial.keys, ReaderMode.MINIMAL)
            val rows = complete.shown(true, false)
            assertEquals(listOf("i0") + expected, rows.map { it.item.id })
            assertEquals(listOf("i1", "i2", "i5"), complete.opened(key, rows)?.steps?.map { it.id })
            val balanced = ConversationPage(source)
            val again = ConversationPage(source, balanced.keys, ReaderMode.MINIMAL)
            assertEquals(
                rows.filter { it.isAnswer }.map { it.key },
                again.shown(true, false).filter { it.isAnswer }.map { it.key },
            )
        }
    }

    @Test
    fun aCorrectionKeepsItsStepsAndTheNextRequestKeepsTheTitleAsAnAnswer() {
        val source =
            snapshot(
                ItemContent.User("Find the title"),
                command,
                reply.copy(text = "Reading the catalogue"),
                ItemContent.User("Exclude the preface", continuesTurn = true),
                read,
                reply.copy(text = "Crossing the river"),
                ItemContent.User("Find the author"),
                command,
                reply.copy(text = "Robin"),
            )
        val tail = source.copy(items = source.items.drop(1), older = true, pageBoundary = 1)
        for (history in listOf(tail, source)) {
            val page = ConversationPage(history, mode = ReaderMode.MINIMAL)
            val rows = page.shown(true, false)
            val opening = if (history.older) emptyList() else listOf("i0")
            assertEquals(
                opening + listOf("i3", "i1", "i5", "i6", "i7", "i8"),
                rows.map { it.item.id },
            )
            assertEquals(
                listOf(listOf("i1", "i4"), listOf("i7")),
                rows.filter { it.part == RowPart.STEPS }.map { it.steps.map { step -> step.id } },
            )
        }
    }

    @Test
    fun withoutAContinuationMarkEachUserMessageKeepsThePreviousAnswer() {
        val history =
            snapshot(
                user,
                command,
                reply.copy(text = "Checking the total"),
                ItemContent.User("Skip the header"),
                read,
                reply.copy(text = "Twelve"),
            )
        val tail = history.copy(items = history.items.drop(1), older = true, pageBoundary = 1)
        for (source in listOf(tail, history)) {
            val page = ConversationPage(source, mode = ReaderMode.MINIMAL)
            val rows = page.shown(true, false)
            assertEquals(listOf("i2", "i5"), rows.filter { it.isAnswer }.map { it.key })
            assertEquals(
                listOf("i1", "i4"),
                rows.filter { it.part == RowPart.STEPS }.map { it.steps.single().id },
            )
        }
    }

    @Test
    fun steeringKeepsTheLatestUpdateAndAllWorkUntilTheTurnEnds() {
        val steer = ItemContent.User("Include the last page", continuesTurn = true)
        val source = snapshot(user, command, reply, steer, read)
        val page = ConversationPage(source, mode = ReaderMode.MINIMAL)
        assertEquals("text", page.update)
        assertEquals(source.items.first().time, page.working?.since)
        assertEquals(listOf("i0", "i3"), page.shown(true, true).map { it.key })
        val steps = listOf(source.items[1], source.items[4])
        assertEquals(steps, page.steps?.steps)
        val done =
            ConversationPage(
                snapshot(user, command, reply, steer, read, reply.copy(text = "Done")),
                page.keys,
                ReaderMode.MINIMAL,
            )
        val rows = done.shown(true, false)
        assertEquals(listOf("i0", "i3", "i1", "i5"), rows.map { it.item.id })
        assertEquals(steps, done.opened(checkNotNull(page.steps).key, rows)?.steps)
        assertEquals("Done", rows.last().markdown?.text)
    }

    @Test
    fun stoppingJustAfterSteeringLeavesTheWorkAfterTheMessageWithoutAnAnswer() {
        val steer = ItemContent.User("Include the last page", continuesTurn = true)
        val end = ItemContent.TurnEnd(TurnOutcome.INTERRUPTED, "Lost connection")
        val page =
            ConversationPage(snapshot(user, command, reply, steer, end), mode = ReaderMode.MINIMAL)
        assertEquals(listOf("i0", "i3", "i1", "i4"), page.shown(true, false).map { it.item.id })
    }

    @Test
    fun minimalCountsOnlyVisibleFailuresAndTheSheetCountsTheWholeTurn() {
        val broken = run(Tool.Command("compare", none, 3))
        val source = snapshot(user, command, reply, command, broken, reply, command, command, reply)
        val page = ConversationPage(source, mode = ReaderMode.MINIMAL)
        val shown = page.shown(true, false)
        val work = shown.single { it.part == RowPart.STEPS }
        assertEquals(listOf(source.items[4]), work.failures)
        assertEquals("Ran a command, 1 failed", stepsLine(work.failures).name)
        assertEquals("Ran compare, failed, Exit 3", broken.line().name)
        val all = checkNotNull(page.opened(work.key, shown))
        assertEquals(listOf("i1", "i3", "i4", "i6", "i7"), all.steps.map { it.id })
        assertEquals(StepsSummary("5 commands", 1, null), stepsSummary(all.steps))
        assertEquals(listOf("i8"), shown.filter { it.isAnswer }.map { it.key })
        val running = page.shown(true, true)
        assertTrue(running.none { it.isAnswer })
        assertTrue(running.single { it.part == RowPart.STEPS }.live)
        assertEquals(all.steps, page.steps?.steps)
    }

    @Test
    fun minimalKeepsWaitingCallsAndCardsAndOnlyAsksOnce() {
        val waits = run(command.tool, ToolStatus.RUNNING)
        val other = run(Tool.Command("other", none, null), ToolStatus.RUNNING)
        val approval = asks(ApprovalSubject.Command("a"))
        val question =
            approval.copy(
                request = "q",
                details =
                    RequestDetails.Questions(
                        listOf(Question("Which?", null, emptyList(), false, true))
                    ),
            )
        val app = run(Tool.Other("preview", null, null, none, "card"))
        val source = snapshot(user, app, waits, other, approval, question)
        val page = ConversationPage(source, mode = ReaderMode.MINIMAL)
        val shown = page.shown(connected = true, works = true)
        assertEquals(
            listOf(user, app),
            shown.filter { it.part == RowPart.ITEM }.map { it.item.content },
        )
        assertEquals("i3", page.working?.stepId)
        assertEquals(setOf("i2"), shown.single { it.part == RowPart.STEPS }.waiting)
        assertEquals(listOf(app, waits, other), page.steps?.steps?.map { it.content })
        val offline = page.shown(connected = false, works = false, running = true)
        assertEquals(
            listOf(approval, question),
            offline.mapNotNull { it.item.content as? ItemContent.Request },
        )
        assertFalse(offline.single { it.part == RowPart.STEPS }.live)
        val answered = approval.copy(outcome = RequestOutcome.CANCELLED)
        val closed = ConversationPage(snapshot(user, answered), mode = ReaderMode.MINIMAL)
        assertEquals(listOf(user, answered), closed.shown(true, false).map { it.item.content })
    }

    @Test
    fun minimalGrowsAnOpenTurnWhenHistoryLoadsAndKeepsLiveWorkOnItsOwnPage() {
        val source = snapshot(user, read, reply, user, thought, reply, command, reply)
        val tail = source.copy(items = source.items.drop(6), older = true, pageBoundary = 6)
        val late = ConversationPage(tail, mode = ReaderMode.MINIMAL)
        val key = late.shown(true, false).first().key
        val earlier = ConversationPage(source, late.keys, ReaderMode.MINIMAL)
        val rows = earlier.shown(true, false)
        assertEquals(2, rows.count { it.part == RowPart.STEPS })
        assertEquals(listOf("i4", "i6"), earlier.opened(key, rows)?.steps?.map { it.id })
        assertEquals(listOf("i2", "i7"), rows.filter { it.isAnswer }.map { it.key })
        val detached =
            ConversationPage(
                source.copy(
                    items = source.items.take(3),
                    detached = true,
                    liveTurn = source.items.drop(3),
                ),
                mode = ReaderMode.MINIMAL,
            )
        val history = detached.shown(true, true)
        assertEquals("i2", history.last().key)
        assertEquals(listOf(read), history[1].steps.map { it.content })
        assertEquals(listOf(thought, command), detached.steps?.steps?.map { it.content })
    }

    @Test
    fun anIsolatedRevisionCannotBecomeTheUpdateOfALaterTurn() {
        val source = snapshot(reply, user, command, command.copy(status = ToolStatus.RUNNING))
        val history =
            source.copy(
                items = listOf(source.items.first(), source.items.last()),
                older = true,
                pageBoundary = 3,
            )
        val page = ConversationPage(history, mode = ReaderMode.MINIMAL)
        assertNull(page.update)
        assertEquals(listOf("i0"), page.shown(true, true).map { it.key })
        assertEquals(listOf(source.items.last()), page.steps?.steps)
    }

    @Test
    fun minimalReplacesTheLiveUpdateAndDoesNotOfferEmptySteps() {
        val latest = reply.copy(text = "Second\nupdate")
        val source =
            snapshot(user, reply, command, latest, command.copy(status = ToolStatus.RUNNING))
        val page = ConversationPage(source, mode = ReaderMode.MINIMAL)
        assertEquals("Second update", page.update)
        val prefix = "x".repeat(199) + "🌊"
        val long = snapshot(user, reply.copy(text = prefix + "more"))
        assertEquals(prefix + "…", ConversationPage(long, mode = ReaderMode.MINIMAL).update)
        val line = page.working.line(ReaderMode.MINIMAL, page.update, null, 100)
        assertEquals("Working · Second update", line.words)
        assertTrue(line.compact)
        assertNull(line.stepSince)
        assertEquals(listOf("i0"), page.shown(true, true).map { it.key })
        assertEquals(2, page.steps?.steps?.size)
        val another =
            ConversationPage(
                snapshot(reply, user, thought.copy(text = "")),
                mode = ReaderMode.MINIMAL,
            )
        assertNull(another.update)
        assertNull(another.steps)
        assertEquals(listOf("i0", "i1"), another.shown(true, false).map { it.key })
    }

    @Test
    fun aLineAboutAThreadStandsBetweenTheStepsAroundIt() {
        val line = ItemContent.Threads("sent", listOf(ThreadMention("a", null, "Basket")))
        val parts = rowsOf(command, thought, line, command, thought).map { it.part }
        assertEquals(listOf(RowPart.STEPS, RowPart.ITEM, RowPart.STEPS), parts)
    }

    @Test
    fun appStepsStandAloneOnlyAfterTheyFinish() {
        val tool = Tool.Other("places", null, null, none, "app")
        assertEquals(listOf(1, 1, 1), rowsOf(command, run(tool), thought).map { it.steps.size })
        assertEquals(3, rowsOf(command, run(tool, ToolStatus.RUNNING), thought).single().steps.size)
        assertEquals(3, rowsOf(command, run(tool.copy(app = null)), thought).single().steps.size)
    }

    @Test
    fun everyRunOfStepsIsOneLine() {
        fun keys(vararg parts: ItemContent) = rowsOf(*parts).map { it.key }
        assertEquals(listOf("steps-i0"), keys(command))
        assertEquals(
            listOf("i0", "steps-i1", "i7", "steps-i8", "i9"),
            keys(
                user,
                thought,
                command,
                read,
                read,
                edit("f"),
                run(command.tool, ToolStatus.RUNNING),
                reply,
                command,
                user,
            ),
        )
        val failed = run(Tool.Search("q", null, null, none), ToolStatus.FAILED)
        assertEquals(
            "Ran 2 commands, read a file, edited 3 files, 1 failed",
            line(command, read, command, read, edit("f", "g", omitted = 1), failed),
        )
        assertEquals("1 step failed", line(failed))
        assertEquals("Ran a command, 2 failed", line(failed, command, failed))
        val refused = command.copy(status = ToolStatus.FAILED)
        assertEquals("Ran 2 commands, 1 failed", line(command, refused))
        assertEquals("Ran a command, 1 failed", line(refused))
        val broken = run(Tool.Command("a", none, 1))
        assertEquals("Ran 2 commands, 1 failed", line(command, broken))
        val stopped = command.copy(status = ToolStatus.CANCELLED)
        val steps = stepsLine(rowsOf(command, stopped).single().steps)
        assertEquals("Ran a command, 1 step stopped", steps.name)
        assertFalse(steps.problem)
        assertEquals("Edited a file, ran a command", line(edit("f"), command, edit("f")))
        assertEquals("Ran a command", line(command, run(read.tool, ToolStatus.RUNNING)))
        assertEquals("Thought", line(thought))
        val helper = run(Tool.Other("Agent", null, null, none))
        assertEquals("Used Agent 2 times", line(helper, helper))
        assertEquals(
            "Used 2 other tools",
            line(helper, run(Tool.Other("Plan", null, null, none))),
        )
    }

    private fun asks(
        subject: ApprovalSubject,
        outcome: RequestOutcome = RequestOutcome.OPEN,
    ) =
        ItemContent.Request(
            "r",
            RequestDetails.Approval("Run a tool", null, subject, emptyList()),
            outcome,
            null,
            null,
            null,
        )

    @Test
    fun aStepThatWaitsSaysWhatTheAgentWants() {
        fun words(vararg parts: ItemContent) =
            rowsOf(*parts).first().let { stepsLine(it.steps, it.waiting).name }
        val waits = run(command.tool, ToolStatus.RUNNING)
        val other = run(Tool.Command("b", none, null), ToolStatus.RUNNING)
        val request = asks(ApprovalSubject.Command("a"))
        assertEquals("Wants to run a", words(waits, request))
        assertEquals("Read a file, wants to run a", words(read, waits, other, request))
        assertEquals("Running b and 1 more", words(waits, other))
        assertEquals("Running b", words(other, asks(edit("f").tool as Tool.Edit)))
        assertEquals(
            "Wants to edit f",
            words(edit("f").copy(status = ToolStatus.RUNNING), asks(edit("f").tool as Tool.Edit)),
        )
        assertEquals(
            "Running a",
            words(waits, asks(ApprovalSubject.Command("a"), RequestOutcome.CANCELLED)),
        )
        val row = rowsOf(waits, other, request).first()
        assertEquals(setOf("i0"), row.waiting)
        val sheet = waits.line(waits = true)
        assertEquals("Wants to run a, waiting for you", sheet.name)
    }

    @Test
    fun aParallelCommandKeepsTheApprovalVisible() {
        val waits = run(command.tool, ToolStatus.RUNNING)
        val other = run(Tool.Command("b", none, null), ToolStatus.RUNNING)
        val rows = rowsOf(waits, other, asks(ApprovalSubject.Command("a")))
        val row = rows.shown(connected = true, works = true).single()
        assertEquals("Wants to run a", stepsLine(row.steps, row.waiting).name)
    }

    @Test
    fun aBackgroundApprovalLeavesTheForegroundCommandRunning() {
        val change =
            """{"session":"s","epoch":"e","previous":0,"seq":1,"items":[{
                "id":"r","seq":1,"rev":1,"time":1,"kind":"request","background":true,
                "request":"9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a","outcome":"open",
                "details":{"kind":"approval","title":"Run a command","reason":null,
                "subject":{"kind":"command","command":"make review"},
                "choices":[{"id":"yes","label":"Allow","allows":true},
                {"id":"no","label":"Deny","allows":false}]}}]}"""
        val request =
            readTimelineChange(Json.parseToJsonElement(change).jsonObject).items.single().content
                as ItemContent.Request
        assertEquals(RequestOutcome.OPEN, request.outcome)
        for (text in listOf("pnpm test", "make review")) {
            val step = run(Tool.Command(text, none, null), ToolStatus.RUNNING)
            val row = rowsOf(step, request).first()
            assertEquals("Running $text", stepsLine(row.steps, row.waiting).name)
        }
    }

    @Test
    fun aDeniedStepIsNotToldAsDone() {
        val declined = run(command.tool, ToolStatus.DECLINED)
        assertEquals("1 step declined", line(declined))
        assertEquals(
            "Read a file, 2 steps declined, 1 step stopped",
            line(read, declined, declined, run(command.tool, ToolStatus.CANCELLED)),
        )
    }

    @Test
    fun aRunKeepsItsKeyWhenOlderStepsJoinIt() {
        val step = run(Tool.Read("f", null))
        val items = List(6) { TimelineItem("i$it", it.toLong(), 1, 1, step, 1) }
        val before = conversationRows(items.drop(2)).single().key
        assertEquals("steps-i2", before)
        assertEquals(before, conversationRows(items, setOf(before)).single().key)
    }

    @Test
    fun aTurnThatChangedFilesEndsWithTheirNumberAfterItsLastAnswer() {
        fun keys(vararg parts: ItemContent) = rowsOf(*parts).withChanges().map { it.key }
        assertEquals(
            listOf("i0", "steps-i1", "i2", "changes-i1", "i3", "steps-i4", "i5"),
            keys(user, edit("f"), reply, user, command, reply),
        )
        assertEquals(
            listOf("i0", "i1", "steps-i2", "changes-i2"),
            keys(user, reply, edit("f")),
        )
        assertEquals(
            listOf("i0", "steps-i1", "i2", "changes-i1", "i3", "i4"),
            keys(user, edit("f"), reply, ItemContent.Notice("Ended", startsTurn = true), reply),
        )
        val refused = ItemContent.ToolRun(edit("f").tool, ToolStatus.DECLINED, null)
        assertEquals(listOf("steps-i0", "i1"), keys(refused, reply))
        val lines =
            listOf(
                DiffLine(LineKind.ADDED, "a"),
                DiffLine(LineKind.ADDED, "b"),
                DiffLine(LineKind.REMOVED, "c"),
                DiffLine(LineKind.CONTEXT, "d"),
            )
        fun changed(vararg parts: ItemContent) =
            changedFiles(rowsOf(*parts).withChanges().last().steps)
        val twice = changed(edit("f", lines = lines), edit("f", "g", lines = lines))
        assertEquals("2 files changed", twice.title)
        assertEquals(LineCounts(6, 3), twice.lines)
        val cut = changed(edit("f", lines = lines, omitted = 1), edit("g"))
        assertEquals("3 files changed", cut.title)
        assertNull(cut.lines)
    }

    @Test
    fun undatedMessagesDoNotStartADay() {
        val rows =
            conversationRows(
                listOf(0L, 86400000L, 0L, 86400001L).mapIndexed { i, time ->
                    TimelineItem("i$i", i.toLong(), 1, time, user, 1)
                }
            )
        val dated = rows.withDays(true, java.time.ZoneOffset.UTC, java.time.LocalDate.ofEpochDay(2))
        assertEquals(listOf("i0", "day-1970-01-02", "i1", "i2", "i3"), dated.map { it.key })
    }

    @Test
    fun aDateStandsBetweenTwoDaysAndAboveAnOldBeginning() {
        val zone = java.time.ZoneOffset.UTC
        val day = 86_400_000L
        val rows =
            conversationRows(
                listOf(1L, 2L, day, day + 1, 3 * day).mapIndexed { i, time ->
                    TimelineItem("i$i", i.toLong(), 1, time, user, 1)
                }
            )
        fun keys(start: Boolean, today: Long) =
            rows.withDays(start, zone, java.time.LocalDate.ofEpochDay(today)).map { it.key }
        val between = listOf("i0", "i1", "day-1970-01-02", "i2", "i3", "day-1970-01-04", "i4")
        assertEquals(between, keys(start = false, today = 3))
        assertEquals(between, keys(start = true, today = 0))
        assertEquals(listOf("day-1970-01-01") + between, keys(start = true, today = 3))
    }

    @Test
    fun theLastLineTakesOverWhatRunsAndAPanelWhatIsAsked() {
        val running = run(command.tool, ToolStatus.RUNNING)
        val asked =
            ItemContent.Request(
                "r",
                RequestDetails.Trust("/f", null),
                RequestOutcome.OPEN,
                null,
                null,
                null,
            )
        fun keys(connected: Boolean, works: Boolean, vararg parts: ItemContent) =
            rowsOf(*parts).withChanges().shown(connected, works).map { it.key }
        assertEquals(listOf("i0"), keys(true, true, user, running))
        assertEquals(listOf("i0", "steps-i1"), keys(true, false, user, running))
        assertEquals(listOf("i0", "steps-i1"), keys(true, true, user, command, running))
        assertEquals(listOf("steps-i0", "i1"), keys(true, false, edit("f"), reply).dropLast(1))
        assertEquals(listOf("i0"), keys(true, false, user, asked))
        assertEquals(listOf("i0", "i1"), keys(false, false, user, asked))
    }

    @Test
    fun theLastLineSaysWhatTheAgentDoesSinceItWasAsked() {
        fun now(vararg parts: ItemContent) =
            working(
                parts.mapIndexed { i, part -> TimelineItem("i$i", i.toLong(), 1, i * 10L, part, 1) }
            )
        val running = run(command.tool, ToolStatus.RUNNING)
        assertNull(now())
        assertEquals("Running a", now(user, running)?.words)
        assertEquals("Running a", now(user, running, command)?.words)
        assertEquals("Thinking", now(user, ItemContent.Thinking("", true))?.words)
        assertEquals("Writing", now(user, reply.copy(streaming = true))?.words)
        assertEquals("Working", now(user, command)?.words)
        assertEquals("Working", now(user, running, asks(ApprovalSubject.Command("a")))?.words)
        assertEquals(20L, now(user, reply, user, command, running)?.since)
        assertEquals(10L, now(user, running)?.stepSince)
        assertEquals(17L, now(user, running.copy(waited = 7))?.stepSince)
        assertNull(now(user, ItemContent.Thinking("", true))?.stepSince)
        assertNull(now(user, command)?.stepSince)
        val began = ItemContent.Notice("Ended", startsTurn = true)
        assertEquals(20L, now(user, reply, began, command, running)?.since)
        assertEquals("0s", elapsed(-5))
        assertEquals("59s", elapsed(59_999))
        assertEquals("3m 05s", elapsed(185_000))
        assertEquals("2h 01m", elapsed(7_260_000))
    }
}
