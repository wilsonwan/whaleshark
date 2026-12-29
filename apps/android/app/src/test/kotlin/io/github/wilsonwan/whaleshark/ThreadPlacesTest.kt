package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionNews
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.protocol.ToolOutput
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.protocol.TurnOutcome
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** Where the lines about threads stand, and what else a chat puts between its messages. */
class ThreadPlacesTest {
    private val today = LocalDate.of(2026, 3, 10)
    private val zone = ZoneOffset.UTC

    private fun at(text: String) = LocalDateTime.parse(text).toInstant(zone).toEpochMilli()

    private val start = at("2026-03-10T09:00:00")

    private fun item(seq: Int, content: ItemContent, time: Long = start + seq * 1000L) =
        TimelineItem("i$seq", seq.toLong(), seq.toLong(), time, content, 0)

    private fun say(seq: Int, text: String = "Words", time: Long = start + seq * 1000L) =
        item(seq, ItemContent.Agent("Agent", null, text, false), time)

    private fun ask(seq: Int, time: Long = start + seq * 1000L) =
        item(seq, ItemContent.User("Do it", startsTurn = true), time)

    private fun push(seq: Int) = item(seq, ItemContent.User("And this"))

    private fun step(seq: Int, time: Long = start + seq * 1000L) =
        item(
            seq,
            ItemContent.ToolRun(
                Tool.Command("true", ToolOutput(null, false), 0),
                ToolStatus.DONE,
                1,
            ),
            time,
        )

    private fun end(seq: Int, outcome: TurnOutcome = TurnOutcome.STOPPED) =
        item(seq, ItemContent.TurnEnd(outcome, null))

    private fun mention(id: String) = ThreadMention(id, null, "Thread $id")

    private fun line(seq: Int, act: String, vararg ids: String, time: Long = start + seq * 1000L) =
        item(seq, ItemContent.Threads(act, ids.map(::mention)), time)

    private fun started(seq: Int, vararg ids: String) = line(seq, "started", *ids)

    private fun sent(seq: Int, vararg ids: String) = line(seq, "sent", *ids)

    private fun news(
        seq: Int,
        vararg ids: String,
        reported: Long = ids.size.toLong(),
        merged: Long = 0,
        time: Long = start + seq * 1000L,
    ) =
        item(
            seq,
            ItemContent.User(
                "It is done",
                news = MissionNews(reported, merged, 0, ids.map(::mention)),
            ),
            time,
        )

    private fun ThreadLine.name() = thread.id

    /** Such as "i2 below a,b", in the order of the page. */
    private fun List<ConversationRow>.places() = map { row ->
        listOfNotNull(
                row.lines.takeIf { it.isNotEmpty() && row.part != RowPart.ITEM },
                row.above.ifEmpty { null },
            )
            .joinToString("") { lines -> lines.joinToString(",") { it.name() } + " above " } +
            row.key +
            if (row.part == RowPart.ITEM && row.lines.isNotEmpty())
                row.lines.joinToString(",", " below ") { it.name() }
            else ""
    }

    private fun placed(vararg items: TimelineItem, first: Int = 0, boundary: Long? = null) =
        conversationRows(items.toList()).withThreadLines(emptySet(), boundary, first).places()

    private class Case(val name: String, val expected: List<String>, vararg val items: TimelineItem)

    @Test
    fun aLineStandsAtTheSentenceItBelongsTo() {
        val cases =
            listOf(
                Case(
                    "the sentence is first",
                    listOf("i1", "i2 below a", "i4"),
                    ask(1),
                    say(2),
                    started(3, "a"),
                    end(4),
                ),
                Case(
                    "the start is first",
                    listOf("i1", "i3 below a"),
                    ask(1),
                    started(2, "a"),
                    say(3),
                ),
                Case(
                    "several starts",
                    listOf("i1", "i2 below a,b", "i5 below c"),
                    ask(1),
                    say(2),
                    started(3, "a"),
                    started(4, "b"),
                    say(5),
                    started(6, "c"),
                ),
                Case(
                    "before and after a message into the running turn",
                    listOf("i1", "i2 below a,b", "i4", "i6"),
                    ask(1),
                    say(2),
                    started(3, "a"),
                    push(4),
                    started(5, "b"),
                    say(6),
                ),
                Case(
                    "after a message into the running turn that was answered",
                    listOf("i1", "i2", "i3", "i4 below a"),
                    ask(1),
                    say(2),
                    push(3),
                    say(4),
                    started(5, "a"),
                ),
                Case(
                    "in the next turn",
                    listOf("i1", "i2", "i3", "i4", "i6 below a"),
                    ask(1),
                    say(2),
                    end(3),
                    ask(4),
                    started(5, "a"),
                    say(6),
                ),
                Case(
                    "no sentence at all",
                    listOf("i1", "i2", "i3", "i4", "i5"),
                    ask(1),
                    started(2, "a"),
                    end(3),
                    ask(4),
                    say(5),
                ),
                Case(
                    "an empty message is no sentence",
                    listOf("i1", "i2", "i3"),
                    ask(1),
                    started(2, "a"),
                    say(3, ""),
                ),
                Case(
                    "wrote after the sentence",
                    listOf("i1", "a above i2", "i4"),
                    ask(1),
                    say(2),
                    sent(3, "a"),
                    say(4),
                ),
                Case(
                    "wrote before the sentence",
                    listOf("i1", "a above i3"),
                    ask(1),
                    sent(2, "a"),
                    say(3),
                ),
                Case(
                    "a message stands between the sentence and what was written",
                    listOf("i1", "i2", "i3", "a above i5"),
                    ask(1),
                    say(2),
                    push(3),
                    sent(4, "a"),
                    say(5),
                ),
                Case(
                    "the sentence is about news",
                    listOf("i1", "steps-i2", "i3", "b above i5"),
                    news(1, "a"),
                    step(2),
                    say(3),
                    sent(4, "b"),
                    say(5),
                ),
                Case(
                    "the only sentence is about news",
                    listOf("i1", "i2", "i3"),
                    news(1, "a"),
                    say(2),
                    sent(3, "b"),
                ),
                Case(
                    "only passed on",
                    listOf("i1", "i2", "i3"),
                    ask(1),
                    sent(2, "a"),
                    end(3),
                ),
                Case(
                    "another act",
                    listOf("i1", "i2", "i3", "i4"),
                    ask(1),
                    say(2),
                    line(3, "paused", "a"),
                    say(4),
                ),
                Case(
                    "several threads in one item",
                    listOf("i1", "i2 below a,b,c"),
                    ask(1),
                    say(2),
                    started(3, "a", "b", "c"),
                ),
                Case(
                    "the same thread twice",
                    listOf("i1", "i2 below a,b"),
                    ask(1),
                    say(2),
                    started(3, "a", "b"),
                    started(4, "a"),
                ),
                Case(
                    "a turn that failed in between",
                    listOf("i1", "i2", "i3", "i4", "i5", "i6"),
                    ask(1),
                    say(2),
                    end(3, TurnOutcome.FAILED),
                    started(4, "a"),
                    ask(5),
                    say(6),
                ),
            )
        for (case in cases) assertEquals(case.name, case.expected, placed(*case.items))
    }

    @Test
    fun theLatestNameOfAThreadIsKept() {
        val again = ItemContent.Threads("started", listOf(ThreadMention("a", "s", "New name")))
        val rows =
            conversationRows(listOf(ask(1), say(2), started(3, "a"), item(4, again)))
                .withThreadLines(emptySet())
        assertEquals(listOf("New name"), rows.last().lines.map { it.thread.title })
    }

    @Test
    fun aSentenceThatIsNotOnThePageDoesNotCount() {
        val items = arrayOf(ask(1), say(2), ask(3), say(4), started(5, "a"), say(6))
        assertEquals(listOf("i1", "i2", "i3", "i4 below a", "i6"), placed(*items))
        assertEquals("the next one counts", listOf("i6 below a"), placed(*items, first = 4))
        val last = arrayOf(ask(1), say(2), started(3, "a"))
        assertEquals("none is left", listOf("i3"), placed(*last, first = 2))
        assertEquals(
            "what stands in the folded days stays there",
            listOf("i4"),
            placed(ask(1), say(2), started(3, "a"), say(4), first = 3),
        )
        assertEquals(
            "older pages are missing in between",
            listOf("i1", "i2", "i9 below a"),
            placed(ask(1), say(2), started(8, "a"), say(9), boundary = 8),
        )
        assertEquals(
            "a turn that began before the first loaded message",
            listOf("i8 below a"),
            placed(say(8), started(9, "a"), boundary = 8),
        )
    }

    @Test
    fun aLineThatMovedAwayCutsNothingInTwo() {
        val run = listOf(ask(1), say(2), step(3), step(4), started(5, "a"), step(6))
        val rows = conversationRows(run).withThreadLines(emptySet())
        assertEquals(listOf("i1", "i2 below a", "steps-i3"), rows.places())
        assertEquals(listOf("i3", "i4", "i6"), rows.last().steps.map { it.id })
        assertEquals(
            "a message between two others keeps them apart",
            listOf("i1", "i2 below a", "i4"),
            placed(ask(1), say(2), started(3, "a"), say(4)),
        )
        assertEquals(
            "a line that stands alone stays between the steps",
            listOf("i1", "steps-i2", "i3", "steps-i4"),
            placed(ask(1), step(2), started(3, "a"), step(4)),
        )
        val older = conversationRows(run, setOf("steps-i6"))
        assertEquals(
            "the run keeps the key it had",
            "steps-i6",
            older.withThreadLines(setOf("steps-i6")).last().key,
        )
    }

    private fun suggested(seq: Int, vararg ids: String) = line(seq, "suggested", *ids)

    @Test
    fun aCardOfSuggestionsStandsBelowTheSentenceThatAnnouncesIt() {
        val card = "SUGGESTED i3"
        val cases =
            listOf(
                Triple(
                    "the sentence is first",
                    listOf("ITEM i1", "ITEM i2", card),
                    arrayOf(say(2), suggested(3, "a", "b")),
                ),
                Triple(
                    "the card is first",
                    listOf("ITEM i1", "ITEM i5", card),
                    arrayOf(suggested(3, "a"), say(5)),
                ),
                Triple("no sentence yet", listOf("ITEM i1", card), arrayOf(suggested(3, "a"))),
                Triple(
                    "lines of the same sentence stand above it",
                    listOf("ITEM i1", "ITEM i2", card, "ITEM i5"),
                    arrayOf(say(2), suggested(3, "a"), started(4, "b"), ask(5)),
                ),
            )
        for ((name, expected, items) in cases) {
            val rows =
                chat(ask(1), *items).filter { it.part != RowPart.DAY && it.part != RowPart.TIME }
            assertEquals(name, expected, rows.shown())
        }
    }

    private fun later(rows: List<ConversationRow>) =
        rows.filter { it.part == RowPart.SUGGESTED }.map { it.later?.taken to it.later?.mayMiss }

    @Test
    fun aCardKnowsWhichThreadsALaterOneHas() {
        val items =
            arrayOf(ask(1), say(2), suggested(3, "a", "b"), say(4), suggested(5, "b"), say(6))
        assertEquals(
            listOf(setOf("b") to false, emptySet<String>() to false),
            later(chat(*items)),
        )
        assertEquals(
            "messages after it are not here",
            listOf(setOf("b") to true, emptySet<String>() to true),
            later(chat(*items, newer = true)),
        )
    }

    @Test
    fun loadingTheEndChangesWhatTheCardKnowsWithoutMovingItOrTheSteps() {
        val items = arrayOf(ask(1), suggested(2, "cart"), step(3), say(4))
        val page = view(boundary = 1)
        val before = chat(*items, view = page, newer = true)
        val after = chat(*items, view = page)
        assertEquals(listOf("ITEM i1", "STEPS steps-i3", "ITEM i4", "SUGGESTED i2"), before.shown())
        assertEquals(before.shown(), after.shown())
        assertEquals(true, before.last().later?.mayMiss)
        assertEquals(false, after.last().later?.mayMiss)
    }

    @Test
    fun aKeptPlaceIsNotFoundInACardThatMoved() {
        val rows = chat(ask(1), suggested(2, "a"), step(3), say(5), ask(6))
        assertEquals(rows.indexOfFirst { it.key == "i2" }, rows.indexOf("i2", 2))
        assertTrue(rows[rows.indexOf("missing", 5)].key != "i2")
    }

    @Test
    fun timesAndTheNewLineFollowTheWordsWhenACardMoves() {
        val page = view(seen = 1, older = false)
        val moved =
            chat(ask(1), suggested(2, "cart"), say(3, time = start + 61 * MINUTE), view = page)
        assertEquals(
            listOf("TIME time-i1", "ITEM i1", "TIME time-i3", "NEW new", "ITEM i3", "SUGGESTED i2"),
            moved.shown(),
        )
        val fresh = chat(ask(1), say(2), suggested(3, "cart"), view = page.copy(seen = 2))
        assertEquals(listOf("ITEM i2", "NEW new", "SUGGESTED i3"), fresh.shown().takeLast(3))
        assertEquals("i2", fresh[fresh.indexOf("missing", 3)].key)
        val old = at("2026-03-09T10:00:00")
        val folded =
            chat(
                ask(1, old),
                say(2, time = old),
                line(3, SUGGESTED_ACT, "cart", time = old),
                ask(4),
                say(5),
                view = page.copy(seen = 2, showsEarlier = false),
            )
        assertEquals(
            listOf("NEW new", "EARLIER earlier", "TIME time-i4", "ITEM i4", "ITEM i5"),
            folded.shown(),
        )
    }

    @Test
    fun aCardDoesNotCrossAGapAndHasItsRowsAgainAfterGoingBack() {
        val old = suggested(1, "pay", "mail")
        val latest = suggested(4, "pay")
        val gap = chat(old, say(3), latest, view = view(boundary = 3))
        assertEquals(listOf("SUGGESTED i1", "ITEM i3", "SUGGESTED i4"), gap.shown())
        assertEquals(listOf(setOf("pay") to true, emptySet<String>() to false), later(gap))
        val whole = chat(old, say(2), say(3), latest)
        assertEquals(setOf("pay"), later(whole).first().first)
        val back = chat(old, say(2))
        assertEquals(listOf("ITEM i2", "SUGGESTED i1"), back.shown())
        assertEquals(listOf(emptySet<String>() to false), later(back))
    }

    @Test
    fun theLineForAStartFromACardComesAfterTheCard() {
        val rows = chat(ask(1), say(2), suggested(3, "a"), started(4, "a"))
        assertEquals(listOf("ITEM i1", "ITEM i2", "SUGGESTED i3", "ITEM i4"), rows.shown())
    }

    @Test
    fun theKeysStayWhileASentenceGrows() {
        fun rows(text: String) =
            conversationRows(listOf(ask(1), step(2), started(3, "a"), step(4), say(5, text)))
                .asChat(view(), emptySet())
        assertEquals(rows("One").map { it.key }, rows("One and two").map { it.key })
        assertEquals(rows("One").dropLast(1), rows("One and two").dropLast(1))
    }

    private fun view(
        opened: Set<String> = emptySet(),
        showsEarlier: Boolean = true,
        seen: Long? = null,
        older: Boolean = true,
        boundary: Long? = null,
        today: LocalDate = this.today,
    ) = ChatView(today, zone, opened, showsEarlier, seen, older, boundary)

    private fun chat(vararg items: TimelineItem, view: ChatView = view(), newer: Boolean = false) =
        conversationRows(items.toList()).asChat(view, emptySet(), newer)

    private fun List<ConversationRow>.shown() = map { "${it.part} ${it.key}" }

    @Test
    fun newsThatTouchesASentenceNamesItsThreadsAboveIt() {
        val waits = chat(news(1, "a", "b"), step(2))
        assertEquals(listOf("NEWS news-i1"), waits.shown())
        assertEquals(false, waits.single().leads)
        val told = arrayOf(news(1, "a", "b"), step(2), sent(3, "b", "c"), say(4))
        val closed = chat(*told)
        assertEquals(listOf("NEWS news-i1", "ITEM i4"), closed.shown())
        assertEquals(true, closed.first().leads)
        assertEquals(listOf("a", "b", "c"), closed.first().lines.map { it.name() })
        val opened = chat(*told, view = view(setOf("news-i1")))
        assertEquals(
            listOf("NEWS news-i1", "ITEM i1", "STEPS steps-i2", "ITEM i4"),
            opened.shown(),
        )
        assertEquals(true, opened.first().opened)
        assertEquals(
            "news about no thread stays apart from them",
            listOf("NEWS news-i1", "THREADS i2", "ITEM i3"),
            chat(news(1), sent(2, "c"), say(3)).shown(),
        )
    }

    @Test
    fun onlyALineThatStandsAloneEndsARunOfNews() {
        val moves = chat(news(1, "a"), say(2), news(3, "a"), sent(4, "b"), news(5, "b"), say(6))
        assertEquals(
            "each news begins a turn, so what was written stands alone",
            listOf("NEWS news-i1", "ITEM i2", "NEWS news-i3", "ITEM i4", "NEWS news-i5", "ITEM i6"),
            moves.shown(),
        )
        val stays = chat(news(1, "a"), started(2, "b"), step(3), say(4))
        assertEquals(listOf("NEWS news-i1", "ITEM i4"), stays.shown())
        assertEquals(listOf("b"), stays.last().lines.map { it.name() })
    }

    @Test
    fun theCountIsOfThreadsAndOwnsUpToTheLimit() {
        fun row(vararg items: TimelineItem) = chat(*items).first()
        assertEquals("1 thread", row(news(1, "a")).threadsNamed())
        assertEquals("3 threads", row(news(1, "a", "b"), news(2, "b", "c")).threadsNamed())
        val many = Array(20) { "t$it" }
        val full = row(news(1, *many, merged = 2))
        assertEquals("20 or more threads", full.threadsNamed())
        assertEquals(
            "20 or more threads reported · 2 parts merged",
            full.newsTogether()?.words(full.threadsNamed()),
        )
        val one = row(news(1, "a", reported = 4))
        assertEquals("1 thread reported", one.newsTogether()?.words(one.threadsNamed()))
        assertEquals("4 sessions reported", one.newsTogether()?.words())
    }

    @Test
    fun aTimeStandsAboveTheFirstMessageADayAndALongPause() {
        fun times(vararg items: TimelineItem, older: Boolean = false, boundary: Long? = null) =
            chat(*items, view = view(older = older, boundary = boundary))
                .filter { it.part == RowPart.TIME }
                .map { it.key }
        val nine = start
        assertEquals(listOf("time-i1"), times(ask(1, nine), say(2, time = nine + 59 * MINUTE)))
        assertEquals(
            listOf("time-i1", "time-i2"),
            times(ask(1, nine), say(2, time = nine + 60 * MINUTE)),
        )
        val late = at("2026-03-09T23:59:00")
        assertEquals(
            listOf("time-i1", "time-i2"),
            times(ask(1, late), say(2, time = late + 2 * MINUTE)),
        )
        assertEquals(
            "it is not known before the beginning is loaded",
            listOf("time-i3"),
            times(ask(2, late), say(3, time = nine), older = true),
        )
        assertEquals(
            "a step and a line about a thread are no messages",
            listOf("time-i1", "time-i4"),
            times(
                ask(1, nine),
                step(2),
                line(3, "paused", "a", time = nine + 90 * MINUTE),
                news(4, "a", time = nine + 100 * MINUTE),
            ),
        )
        assertEquals(
            "nothing is known about what is missing in between",
            emptyList<String>(),
            times(ask(1, late), say(9, time = nine), older = true, boundary = 9),
        )
    }

    @Test
    fun aLineStandsAboveWhatIsNew() {
        fun new(vararg items: TimelineItem, view: ChatView) =
            chat(*items, view = view).shown().let { rows ->
                rows.indexOf("NEW new").takeIf { it >= 0 }?.let { rows[it + 1] }
            }
        val items = arrayOf(ask(1), say(2), ask(3), step(4), say(5), say(6))
        assertEquals(null, new(*items, view = view(older = false)))
        assertEquals("ITEM i5", new(*items, view = view(seen = 2, older = false)))
        assertEquals(null, new(*items, view = view(seen = 6, older = false)))
        assertEquals("ITEM i5", new(*items, view = view(seen = 2, boundary = 3)))
        assertEquals(
            "one before it may be missing",
            null,
            new(*items, view = view(seen = 1, boundary = 3)),
        )
        assertEquals(
            "NEWS news-i2",
            new(ask(1), news(2, "a"), say(3), view = view(seen = 1, older = false)),
        )
        val alone = arrayOf(ask(1), sent(2, "a"), end(3))
        assertEquals("ITEM i2", new(*alone, view = view(seen = 1, older = false)))
        val hour = arrayOf(ask(1), say(2, time = start + 61 * MINUTE))
        assertEquals(
            "the time is first",
            listOf("TIME time-i1", "ITEM i1", "TIME time-i2", "NEW new", "ITEM i2"),
            chat(*hour, view = view(seen = 1, older = false)).shown(),
        )
    }

    @Test
    fun whatIsNewInTheFoldedDaysStandsAboveThem() {
        val before = at("2026-03-08T10:00:00")
        val items =
            arrayOf(
                ask(1, before),
                say(2, time = before),
                step(3, before),
                say(4, time = before),
                ask(5),
                say(6),
            )
        val folded = view(showsEarlier = false, seen = 2, older = false)
        assertEquals(
            listOf("NEW new", "EARLIER earlier", "TIME time-i5", "ITEM i5", "ITEM i6"),
            chat(*items, view = folded).shown(),
        )
        assertEquals(
            listOf("TIME time-i1", "ITEM i1", "ITEM i2", "STEPS steps-i3", "NEW new", "ITEM i4"),
            chat(*items, view = view(seen = 2, older = false)).shown().take(6),
        )
        val near = view(showsEarlier = false, seen = 5, older = false)
        assertEquals("NEW new", chat(*items, view = near).shown()[3])
    }

    @Test
    fun theFirstThreadsSinceTheLastMessageAreMarked() {
        fun marked(vararg items: TimelineItem, older: Boolean = false) =
            chat(*items, view = view(older = older))
                .filter { it.startedAfter != null }
                .map { it.key to it.startedAfter }
        val own = ask(1)
        val begun = arrayOf(own, say(2), started(3, "a"), say(4), started(5, "b"))
        assertEquals(listOf("i2" to own.time), marked(*begun))
        assertEquals(emptyList<Any>(), marked(*begun, push(6)))
        assertEquals("without a message", listOf("i2" to 0L), marked(say(2), started(3, "a")))
        assertEquals(emptyList<Any>(), marked(say(2), started(3, "a"), older = true))
    }

    @Test
    fun whatTheCoordinatorToldAThreadIsOneLine() {
        fun told(seq: Int, from: String?, automatic: String? = null) =
            item(seq, ItemContent.User("Do it", automatic = automatic, from = from))
        val items =
            listOf(told(1, "chat"), say(2), told(3, "chat"), told(4, "other"), told(5, null))
        fun words(older: Boolean) =
            conversationRows(items)
                .asThread(view(older = older), "chat")
                .map { it.words }
                .filter {
                    it.isNotEmpty()
                }
        assertEquals(listOf(TASK, TOLD), words(older = false))
        assertEquals(listOf(TOLD, TOLD), words(older = true))
        val byItself = listOf(told(1, "chat", "schedule"))
        assertEquals(
            listOf(""),
            conversationRows(byItself).asThread(view(), "chat").map { it.words },
        )
    }

    @Test
    fun aKeptPlaceIsFoundAlsoWhereItsLineStandsElsewhere() {
        val rows = chat(ask(1), say(2), step(3), started(4, "a"), sent(5, "b"), say(6))
        assertEquals(rows.indexOfFirst { it.key == "i2" }, rows.indexOf("i4", 4))
        assertEquals(rows.indexOfFirst { it.key == "i5" }, rows.indexOf("i5", 5))
    }
}
