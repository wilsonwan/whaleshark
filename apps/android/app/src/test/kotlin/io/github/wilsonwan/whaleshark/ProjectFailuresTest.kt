package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ChangeKind
import io.github.wilsonwan.whaleshark.protocol.FileChange
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionNews
import io.github.wilsonwan.whaleshark.protocol.NewsFile
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.protocol.ToolOutput
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.protocol.TurnOutcome
import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Test

private const val HOUR = 3_600_000L

/** Which rows of the chat with a coordinator are steps, and what it says of those that failed. */
class ProjectFailuresTest {
    private val today = LocalDate.of(2026, 3, 10)
    private val start = today.atTime(9, 0).toInstant(ZoneOffset.UTC).toEpochMilli()
    private val asks = ItemContent.User("Ask", startsTurn = true)
    private val steers = ItemContent.User("Also")
    private val noOutput = ToolOutput(null, false)
    private val threadLost = "A thread could not be started."
    private val editLost = "A file could not be changed."

    private fun says(text: String) = ItemContent.Agent("Agent", null, text, false)

    private fun ends(outcome: TurnOutcome = TurnOutcome.STOPPED) =
        ItemContent.TurnEnd(outcome, null)

    private fun call(tool: Tool, status: ToolStatus) = ItemContent.ToolRun(tool, status, 1)

    private fun command(status: ToolStatus = ToolStatus.DONE, code: Long = 0) =
        call(Tool.Command("true", noOutput, code), status)

    private fun uses(name: String, status: ToolStatus = ToolStatus.FAILED, app: String? = null) =
        call(Tool.Other(name, null, "{}", noOutput, app), status)

    private fun starts(status: ToolStatus) = uses("mcp__whaleshark__mission_start_session", status)

    private fun edits(status: ToolStatus, vararg paths: String) =
        call(
            Tool.Edit(
                paths.map { FileChange(ChangeKind.MODIFIED, it, null, false, emptyList(), 0) },
                0,
            ),
            status,
        )

    private fun mention(id: String) = ThreadMention(id, null, id)

    private fun about(act: String, id: String) = ItemContent.Threads(act, listOf(mention(id)))

    private fun news(id: String, vararg files: String) =
        ItemContent.User(
            "News",
            startsTurn = true,
            news =
                MissionNews(
                    1,
                    0,
                    0,
                    listOf(mention(id)),
                    files.map { NewsFile(id, id, it, ChangeKind.ADDED, 1, null) },
                ),
        )

    private fun items(vararg contents: ItemContent, gap: Long = 1000, from: Int = 1) =
        contents.mapIndexed { index, content ->
            val seq = (from + index).toLong()
            TimelineItem("i$seq", seq, seq, start + seq * gap, content, 0)
        }

    private fun rows(
        items: List<TimelineItem>,
        steps: Boolean = false,
        active: Boolean = false,
        newer: Boolean = false,
        opened: Set<String> = emptySet(),
        cards: List<CardPlace> = emptyList(),
        boundary: Long? = null,
        earlier: Boolean = true,
        seen: Long? = 3,
    ): List<ConversationRow> {
        val all = conversationRows(items).withChanges()
        val view =
            ChatView(
                today,
                ZoneOffset.UTC,
                opened,
                earlier,
                seen,
                boundary != null,
                boundary,
                steps,
            )
        val made = items.madeFiles(boundary) { !active && !newer }
        val placed =
            all.asChat(view, emptySet()).withMade(made, opened).withCards(cards, all, view, newer)
        return if (steps) placed else placed.withFailures(items, boundary, active, newer)
    }

    private fun List<ConversationRow>.shown() = map {
        when (it.part) {
            RowPart.FAILED -> it.words
            RowPart.ITEM ->
                when (val content = it.item.content) {
                    is ItemContent.Agent -> content.text
                    is ItemContent.User -> content.text
                    else -> it.key
                }
            else -> it.part.name.lowercase()
        }
    }

    private fun told(
        vararg contents: ItemContent,
        active: Boolean = false,
        newer: Boolean = false,
    ) =
        rows(items(*contents), active = active, newer = newer)
            .filter { it.part == RowPart.FAILED }
            .map { it.words }

    @Test
    fun onlyStepsGoWhateverBecameOfThem() {
        val steps =
            ToolStatus.entries.map(::command) +
                listOf(
                    ItemContent.Thinking("Hm", false),
                    call(Tool.Read("a.kt", null), ToolStatus.DONE),
                    uses("look", ToolStatus.DONE),
                )
        val items =
            items(
                asks,
                *steps.toTypedArray(),
                uses("chart", ToolStatus.DONE, "ui://chart"),
                edits(ToolStatus.DONE, "a.kt"),
                says("Done."),
                command(),
                ends(TurnOutcome.FAILED),
            )
        val with = rows(items, steps = true)
        val without = rows(items)
        assertEquals(with.filterNot { it.isOnlySteps }, without)
        assertEquals(
            listOf("time", "Ask", "steps", "new", "Done.", "changes", "i14"),
            without.shown(),
        )
    }

    @Test
    fun newsOpensToTheReportsAlone() {
        val items = items(news("A"), command(), news("B"), command(), says("One."))
        val closed = rows(items).filterNot { it.part == RowPart.TIME || it.part == RowPart.NEW }
        assertEquals(listOf("news", "One."), closed.shown())
        val opened =
            rows(items, opened = setOf("news-i1")).filterNot {
                it.part == RowPart.TIME || it.part == RowPart.NEW
            }
        assertEquals(listOf("news", "News", "News", "One."), opened.shown())
    }

    @Test
    fun linesAndCardsStayAtTheirMessages() {
        val items =
            items(
                asks,
                command(),
                says("One."),
                command(),
                about(STARTED, "A"),
                command(),
                about(SENT, "B"),
                command(),
                says("Two."),
                command(),
                ends(),
            )
        val cards =
            listOf(
                CardPlace("A?", start + 2500, "A"),
                CardPlace("ask?", start + 8500, ask = true),
                CardPlace("C?", start + 10_500, "C"),
            )
        assertEquals(
            rows(items, steps = true, cards = cards).filterNot { it.isOnlySteps }.map { it.key },
            rows(items, cards = cards).map { it.key },
        )
    }

    @Test
    fun aToolIsKnownByTheEndOfItsName() {
        val words =
            mapOf(
                "mission_start_session" to threadLost,
                "mission_follow_up" to "A message did not reach its thread.",
                "mission_suggest" to "Threads could not be suggested.",
                "mission_ask" to "A question for you could not be shown.",
                "mission_decide" to "A decision could not be written down.",
                "mission_remember" to "The memory of the project could not be changed.",
            )
        for ((name, sentence) in words) {
            for (before in
                listOf("", "mcp__whaleshark__", "whalesharkea4f4526726fe428c105-")) assertEquals(
                listOf(sentence),
                told(asks, uses(before + name)),
            )
            for (other in
                listOf("x$name", "7$name", "\u00e9$name", "${name}s", "${name}_2")) assertEquals(
                other,
                emptyList<String>(),
                told(asks, uses(other)),
            )
        }
    }

    @Test
    fun otherFailuresAreNotTold() {
        assertEquals(listOf(editLost), told(asks, edits(ToolStatus.FAILED, "a.kt")))
        assertEquals(listOf(editLost), told(asks, edits(ToolStatus.FAILED)))
        assertEquals(
            emptyList<String>(),
            told(
                asks,
                command(code = 1),
                command(ToolStatus.FAILED),
                uses("mission_resolve"),
                uses("mission_part"),
                uses("mission_reached"),
                starts(ToolStatus.DECLINED),
                starts(ToolStatus.CANCELLED),
                starts(ToolStatus.RUNNING),
            ),
        )
    }

    @Test
    fun aLaterSuccessMakesTheNearestFailureGood() {
        val failed = starts(ToolStatus.FAILED)
        val done = starts(ToolStatus.DONE)
        val lost = listOf(threadLost)
        assertEquals(emptyList<String>(), told(asks, failed, says("Again."), done))
        assertEquals(lost, told(asks, done, failed))
        assertEquals(lost, told(asks, failed, ends(), asks, done))
        assertEquals(lost, told(asks, failed, uses("mission_ask", ToolStatus.DONE)))
        assertEquals(lost, told(asks, failed, starts(ToolStatus.DECLINED)))
        val items = items(asks, failed, failed, done)
        assertEquals(listOf(items[1]), rows(items).last().steps)
    }

    @Test
    fun anEditIsMadeGoodForEachFileByItself() {
        val both = edits(ToolStatus.FAILED, "a", "b")
        val first = edits(ToolStatus.DONE, "a")
        assertEquals(listOf(editLost), told(asks, both, first))
        assertEquals(emptyList<String>(), told(asks, both, first, edits(ToolStatus.DONE, "b")))
    }

    @Test
    fun aTurnHasOneLineThatSaysEachThingOnce() =
        assertEquals(
            listOf("$threadLost $editLost"),
            told(
                asks,
                starts(ToolStatus.FAILED),
                edits(ToolStatus.FAILED, "a"),
                starts(ToolStatus.FAILED),
                edits(ToolStatus.FAILED, "b"),
            ),
        )

    @Test
    fun itIsToldOnceTheTurnIsOver() {
        val failed = starts(ToolStatus.FAILED)
        val lost = listOf(threadLost)
        assertEquals(emptyList<String>(), told(asks, failed, says("One."), active = true))
        assertEquals(emptyList<String>(), told(asks, failed, steers, says("One."), active = true))
        assertEquals(lost, told(asks, failed, ends(), active = true))
        assertEquals(lost, told(asks, failed, asks, active = true))
        assertEquals(emptyList<String>(), told(asks, failed, says("One."), newer = true))
        assertEquals(lost, told(asks, failed, asks, newer = true))
        assertEquals(emptyList<String>(), told(asks, failed, steers, starts(ToolStatus.DONE)))
    }

    @Test
    fun itIsTheLastThingOfItsTurn() {
        val items =
            items(
                asks,
                starts(ToolStatus.FAILED),
                edits(ToolStatus.DONE, "a"),
                about(STARTED, "A"),
                says("One."),
                ends(TurnOutcome.FAILED),
                asks,
                says("Two."),
            )
        val shown = rows(items, cards = listOf(CardPlace("X?", start + 6500, "X"))).shown()
        assertEquals(
            listOf("One.", "changes", "i6", "card", threadLost, "Ask", "Two."),
            shown.takeLast(7),
        )
    }

    @Test
    fun itStandsBelowTheFilesOfItsTurn() {
        val turn = arrayOf(news("A", "a.md"), starts(ToolStatus.FAILED), says("One."))
        val cards = listOf(CardPlace("A?", start + 1500, "A"))
        val told = listOf("news", "One.", "made", "card", threadLost)
        assertEquals(told, rows(items(*turn), cards = cards).shown().filterNot { it == "time" })
        assertEquals(
            told + "Ask",
            rows(items(*turn, asks), cards = cards).shown().filterNot { it == "time" },
        )
    }

    @Test
    fun theLinesOfTurnsWhoseNewsIsOneLineStandAfterTheLastOfThem() {
        val items =
            items(
                news("A"),
                starts(ToolStatus.FAILED),
                news("B"),
                edits(ToolStatus.FAILED, "a"),
                news("C"),
                says("One."),
                asks,
            )
        fun shown(items: List<TimelineItem>, newer: Boolean = false, opened: Boolean = false) =
            rows(
                    items,
                    newer = newer,
                    opened = if (opened) setOf("news-i1") else emptySet(),
                    seen = null,
                )
                .filterNot { it.part == RowPart.TIME }
                .shown()
        assertEquals(listOf("news", "One.", threadLost, editLost, "Ask"), shown(items))
        assertEquals(
            listOf("news", "News", "News", "News", "One.", threadLost, editLost, "Ask"),
            shown(items, opened = true),
        )
        assertEquals(listOf("news"), shown(items.take(5), newer = true))
    }

    @Test
    fun itMovesNoMarkAndIsNoPlaceToGoTo() {
        val items =
            items(asks, starts(ToolStatus.FAILED), says("One."), asks, says("Two."), gap = HOUR)
        val rows = rows(items)
        assertEquals(
            rows(items, steps = true).filterNot { it.isOnlySteps },
            rows.filterNot { it.part == RowPart.FAILED },
        )
        assertEquals("i3", rows[rows.indexOf("i3", 3)].key)
        assertEquals("the last row before a hidden step", "i1", rows[rows.indexOf("i2", 2)].key)
    }

    @Test
    fun unreadNewsKeepsItsFailureInTheFoldedDays() {
        val yesterday =
            items(news("A"), starts(ToolStatus.FAILED), says("One.")).map {
                it.copy(time = it.time - 24 * HOUR)
            }
        val all = yesterday + items(asks, says("Two."), from = 4)
        val folded = rows(all, earlier = false, seen = 0)
        assertEquals(
            listOf("new", "earlier", "Ask", "Two."),
            folded.filterNot { it.part == RowPart.TIME }.shown(),
        )
        assertEquals(listOf(threadLost), rows(all, seen = 0).shown().filter { it == threadLost })
    }

    @Test
    fun foldedDaysAndItemsThatStandAloneHaveNoLine() {
        val before = start - 24 * HOUR
        val yesterday =
            items(asks, starts(ToolStatus.FAILED), says("One.")).map {
                it.copy(time = before + it.seq)
            }
        val now = items(asks, says("Two."), from = 4)
        assertEquals(
            listOf("earlier", "Ask", "Two."),
            rows(yesterday + now, earlier = false)
                .filterNot { it.part == RowPart.TIME || it.part == RowPart.NEW }
                .shown(),
        )
        val alone = items(starts(ToolStatus.FAILED)) + now
        assertEquals(
            emptyList<String>(),
            rows(alone, boundary = 4).shown().filter { it == threadLost },
        )
    }
}
