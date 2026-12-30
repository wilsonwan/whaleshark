package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionNews
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.protocol.ToolOutput
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.protocol.TurnOutcome
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val SECOND = 1000L
private const val DAY = 86_400_000L

/** Where a card stands in a chat. An item with the number 3 was written 3 seconds after nine. */
class MissionCardsTest {
    private val today = LocalDate.of(2026, 3, 10)
    private val start = today.atTime(9, 0).toInstant(ZoneOffset.UTC).toEpochMilli()

    private fun at(seq: Double) = start + (seq * SECOND).toLong()

    private fun item(seq: Int, content: ItemContent, time: Long = at(seq.toDouble())) =
        TimelineItem("i$seq", seq.toLong(), seq.toLong(), time, content, 0)

    private fun say(seq: Int, text: String = "Words", time: Long = at(seq.toDouble())) =
        item(seq, ItemContent.Agent("Agent", "model-${seq % 2}", text, false), time)

    /** A list of the threads that are open. */
    private fun list(
        seq: Int,
        vararg ids: String,
        streaming: Boolean = false,
        time: Long = at(seq.toDouble()),
    ): TimelineItem {
        val text = "Open: " + ids.joinToString { "[$it](thread:$it)" }
        return item(seq, ItemContent.Agent("Agent", "model-${seq % 2}", text, streaming), time)
    }

    private fun ask(seq: Int, time: Long = at(seq.toDouble())) =
        item(seq, ItemContent.User("Do it", startsTurn = true), time)

    /** What the person sent into a running turn. */
    private fun steer(seq: Int) = item(seq, ItemContent.User("Also this"))

    private fun reminder(seq: Int) =
        item(seq, ItemContent.User("Checks", automatic = "checks", startsTurn = true))

    private fun step(seq: Int) =
        item(
            seq,
            ItemContent.ToolRun(
                Tool.Command("true", ToolOutput(null, false), 0),
                ToolStatus.DONE,
                1,
            ),
        )

    private fun end(seq: Int) = item(seq, ItemContent.TurnEnd(TurnOutcome.STOPPED, null))

    private fun mention(id: String) = ThreadMention(id, null, "Thread $id")

    private fun line(seq: Int, act: String, vararg ids: String) =
        item(seq, ItemContent.Threads(act, ids.map(::mention)))

    private fun news(seq: Int, vararg ids: String, time: Long = at(seq.toDouble())) =
        item(
            seq,
            ItemContent.User(
                "It is done",
                news = MissionNews(ids.size.toLong(), 0, 0, ids.map(::mention)),
            ),
            time,
        )

    private fun of(thread: String, seq: Double, open: Boolean = true) =
        CardPlace("$thread?", at(seq), thread, open = open)

    private fun answered(thread: String, seq: Double, told: Long?) =
        of(thread, seq, open = false).copy(told = told)

    private fun stray(seq: Double) = CardPlace("stray?", at(seq))

    private fun wish(seq: Double, thread: String? = null) =
        CardPlace("ask?", at(seq), thread, ask = true)

    private class Page(
        val opened: Set<String> = emptySet(),
        val earlier: Boolean = true,
        val older: Boolean = false,
        val boundary: Long? = null,
        val newer: Boolean = false,
        val atRest: Boolean = true,
        val seen: Long? = null,
    )

    private fun rows(
        items: List<TimelineItem>,
        cards: List<CardPlace>,
        page: Page = Page(),
        reader: AnswerReader = AnswerReader(),
    ) =
        chat(items, page).let { (rows, all, view) ->
            val snapshot =
                TimelineSnapshot(items = items, pageBoundary = page.boundary, detached = page.newer)
            val answers = reader.read(snapshot, page.atRest)
            rows.withCards(cards, all, view, page.newer, answers)
        }

    private fun chat(
        items: List<TimelineItem>,
        page: Page,
    ): Triple<List<ConversationRow>, List<ConversationRow>, ChatView> {
        val all = conversationRows(items).withChanges()
        val view =
            ChatView(
                today,
                ZoneOffset.UTC,
                page.opened,
                page.earlier,
                page.seen,
                page.older,
                page.boundary,
            )
        return Triple(all.asChat(view, emptySet()), all, view)
    }

    private class Case(
        val name: String,
        val expected: List<String>,
        val cards: List<CardPlace>,
        val page: Page = Page(),
        vararg val items: TimelineItem,
    )

    private fun case(
        name: String,
        expected: String,
        card: CardPlace,
        vararg items: TimelineItem,
        page: Page = Page(),
    ) = Case(name, expected.split(' '), listOf(card), page, *items)

    private fun List<ConversationRow>.keys() = filterNot {
        it.part in setOf(RowPart.TIME, RowPart.NEW)
    }
        .map { it.key }

    private fun check(cases: List<Case>) {
        for (case in cases) {
            val items = case.items.toList()
            val rows = rows(items, case.cards, case.page)
            assertEquals(case.name, case.expected, rows.keys())
            assertEquals(
                "${case.name}: the other rows",
                chat(items, case.page).first,
                rows.filter { it.part != RowPart.CARD },
            )
        }
    }

    @Test
    fun aQuestionDoesNotSeparateSuggestionsFromTheirSentence() =
        check(
            listOf(
                case(
                    "the suggestion came first",
                    "i1 i3 i2 stray? i4",
                    stray(2.5),
                    ask(1),
                    line(2, SUGGESTED_ACT, "a"),
                    say(3),
                    ask(4),
                ),
                case(
                    "a question of the coordinator",
                    "i1 i2 i3 i4 ask? i5",
                    wish(2.5),
                    ask(1),
                    say(2),
                    line(3, SUGGESTED_ACT, "a"),
                    line(4, SUGGESTED_ACT, "b"),
                    ask(5),
                ),
            )
        )

    @Test
    fun theRequestOfAThread() =
        check(
            listOf(
                case("in an empty chat", "a?", of("a", 1.0)),
                case("no news yet", "i1 i2 a?", of("a", 2.5), ask(1), say(2)),
                case(
                    "messages after it",
                    "i1 i2 a? i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    say(4),
                ),
                case(
                    "news that leads to a sentence",
                    "i1 i2 news-i3 i4 a? i5",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    news(3, "a"),
                    say(4),
                    ask(5),
                ),
                case(
                    "news without a sentence",
                    "i1 i2 news-i3 a?",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    news(3, "a"),
                ),
                case(
                    "news about another thread",
                    "i1 i2 a? news-i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    news(3, "b"),
                    say(4),
                ),
                case(
                    "news from before the question",
                    "i1 news-i2 i3 a? i4",
                    of("a", 3.5),
                    ask(1),
                    news(2, "a"),
                    say(3),
                    ask(4),
                ),
                case(
                    "a sentence with several lines below it",
                    "i1 news-i3 i4 a?",
                    of("a", 1.5),
                    ask(1),
                    news(3, "a"),
                    say(4),
                    line(5, "started", "c", "d"),
                ),
                case(
                    "a message of the person between question and news",
                    "i1 i2 i3 i4 news-i5 i6 a?",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    say(4),
                    news(5, "a"),
                    say(6),
                ),
                case(
                    "a second question after the news of the first",
                    "i1 news-i2 i3 a? i5",
                    of("a", 4.0),
                    ask(1),
                    news(2, "a"),
                    say(3),
                    ask(5),
                ),
                case(
                    "two threads in one piece of news",
                    "i1 news-i2 i3 b?",
                    of("b", 1.5),
                    ask(1),
                    news(2, "a", "b"),
                    say(3),
                ),
                case(
                    "in the middle of a run of steps",
                    "i1 steps-i2 a? i5",
                    of("a", 3.5),
                    ask(1),
                    step(2),
                    step(3),
                    step(4),
                    say(5),
                ),
                case(
                    "between a line and its sentence",
                    "i1 i2 i3 a? i6",
                    of("a", 3.5),
                    ask(1),
                    line(2, "sent", "b"),
                    say(3),
                    ask(6),
                ),
                case(
                    "news that is opened",
                    "i1 news-i2 i2 i3 i4 a? i5",
                    of("a", 1.5),
                    ask(1),
                    news(2, "a"),
                    news(3, "b"),
                    say(4),
                    ask(5),
                    page = Page(opened = setOf("news-i2")),
                ),
                case("before the first message", "a? i2", of("a", 1.0), ask(2)),
            )
        )

    @Test
    fun aSessionWithoutAThreadLooksAtNoNews() =
        check(
            listOf(
                case(
                    "news comes after it",
                    "i1 stray? news-i2 i3",
                    stray(1.5),
                    ask(1),
                    news(2, "a"),
                    say(3),
                )
            )
        )

    @Test
    fun whatTheCoordinatorAsks() =
        check(
            listOf(
                case(
                    "after its sentence",
                    "i1 i2 ask? i4",
                    wish(3.0),
                    ask(1),
                    say(2),
                    ask(4),
                ),
                case("before its sentence", "i1 i3 ask?", wish(2.0), ask(1), say(3)),
                case(
                    "before its sentence with steps between",
                    "i1 steps-i2 i4 ask?",
                    wish(2.5),
                    ask(1),
                    step(2),
                    step(3),
                    say(4),
                ),
                case("without a sentence", "i1 ask? i2 i3", wish(1.5), ask(1), end(2), ask(3)),
                case(
                    "after the lines of the sentence",
                    "i1 i2 ask?",
                    wish(3.5),
                    ask(1),
                    say(2),
                    line(3, "started", "a"),
                ),
                case(
                    "news about its thread moves it nowhere",
                    "i1 i2 ask? news-i4 i5",
                    wish(3.0, "a"),
                    ask(1),
                    say(2),
                    news(4, "a"),
                    say(5),
                ),
            )
        )

    private val yesterday = start - DAY

    @Test
    fun aPlaceThatIsNotOnThePage() =
        check(
            listOf(
                case(
                    "in the folded days",
                    "earlier a? i3 i4",
                    of("a", -80_000.0),
                    ask(1, yesterday),
                    say(2, time = yesterday + SECOND),
                    ask(3),
                    say(4),
                    page = Page(earlier = false),
                ),
                case(
                    "the folded days open",
                    "i1 i2 a? i3 i4",
                    of("a", -80_000.0),
                    ask(1, yesterday),
                    say(2, time = yesterday + SECOND),
                    ask(3),
                    say(4),
                ),
                case(
                    "answered in the folded days",
                    "earlier i3 i4",
                    of("a", -80_000.0, open = false),
                    ask(1, yesterday),
                    say(2, time = yesterday + SECOND),
                    ask(3),
                    say(4),
                    page = Page(earlier = false),
                ),
                case(
                    "asked there with the news of today",
                    "earlier news-i3 i4 a?",
                    of("a", -80_000.0),
                    ask(1, yesterday),
                    say(2, time = yesterday + SECOND),
                    news(3, "a"),
                    say(4),
                    page = Page(earlier = false),
                ),
                case(
                    "on an older page",
                    "a? i5 i6",
                    of("a", 2.0),
                    ask(5),
                    say(6),
                    page = Page(older = true, boundary = 5),
                ),
                case(
                    "answered on an older page",
                    "i5 i6",
                    of("a", 2.0, open = false),
                    ask(5),
                    say(6),
                    page = Page(older = true, boundary = 5),
                ),
                case(
                    "in a gap",
                    "i1 a? i5 i6",
                    of("a", 3.0),
                    ask(1),
                    ask(5),
                    say(6),
                    page = Page(older = true, boundary = 5),
                ),
                case(
                    "answered in a gap",
                    "i1 i5 i6",
                    of("a", 3.0, open = false),
                    ask(1),
                    ask(5),
                    say(6),
                    page = Page(older = true, boundary = 5),
                ),
                case(
                    "after what is loaded",
                    "i1 i2",
                    of("a", 9.0),
                    ask(1),
                    say(2),
                    page = Page(newer = true),
                ),
                case(
                    "an ask after what is loaded",
                    "i1 i2",
                    wish(9.0),
                    ask(1),
                    say(2),
                    page = Page(newer = true),
                ),
                case(
                    "an ask within what is loaded of a part from before",
                    "i1 i2 ask? i4",
                    wish(3.0),
                    ask(1),
                    say(2),
                    ask(4),
                    page = Page(newer = true),
                ),
                case(
                    "within what is loaded of a part from before",
                    "i1 a? i2",
                    of("a", 1.5),
                    ask(1),
                    say(2),
                    page = Page(newer = true),
                ),
            )
        )

    private val works = Page(atRest = false)

    @Test
    fun anAnswerToThePerson() =
        check(
            listOf(
                case(
                    "an answer that names the thread",
                    "i1 i2 i3 i4 a?",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a"),
                ),
                case(
                    "an answer that names another thread",
                    "i1 i2 a? i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "ab"),
                ),
                case(
                    "the link is literal text and the message began when the question came up",
                    "i1 i2 i3 a?",
                    of("a", 1.5),
                    ask(1),
                    say(2, "](thread:a)", time = at(1.5)),
                    say(3),
                ),
                Case(
                    "an answer that names two that wait",
                    listOf("i1", "i2", "i3", "i4", "b?", "a?"),
                    listOf(of("a", 2.6), of("b", 2.5)),
                    Page(),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a", "b"),
                ),
                case(
                    "two answers that name it",
                    "i1 i2 i3 i4 i5 i6 a? i7 i8",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a"),
                    ask(5),
                    list(6, "a", "b"),
                    ask(7),
                    say(8),
                ),
                case(
                    "an answer to a message that was sent into a running turn",
                    "i1 steps-i2 i3 i4 a?",
                    of("a", 2.5),
                    ask(1),
                    step(2),
                    steer(3),
                    list(4, "a"),
                ),
                case(
                    "an answer that still streams",
                    "i1 i2 a? i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a", streaming = true),
                    page = works,
                ),
                case(
                    "an answer that still streams while the coordinator is not known to work",
                    "i1 i2 a? i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a", streaming = true),
                ),
                case(
                    "an answer that is complete while the coordinator still works",
                    "i1 i2 a? i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a"),
                    page = works,
                ),
                case(
                    "an answer that another item ends while the coordinator works again",
                    "i1 i2 i3 i4 a? i5",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a"),
                    steer(5),
                    page = works,
                ),
                case(
                    "a report after news of another thread that names it",
                    "i1 i2 a? news-i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    news(3, "b"),
                    list(4, "a", "b"),
                ),
                case(
                    "a report after an automatic message that names it",
                    "i1 i2 a? i3 i4",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    reminder(3),
                    list(4, "a"),
                ),
                case(
                    "a report after a message from a session that names it",
                    "i1 a? i2 i3",
                    of("a", 1.5),
                    ask(1),
                    item(2, ItemContent.User("Report", from = "another")),
                    list(3, "a"),
                ),
                case(
                    "a notice starts another turn",
                    "i1 i2 i3 a? i4 i5",
                    of("a", 1.5),
                    ask(1),
                    list(2, "a"),
                    say(3),
                    item(4, ItemContent.Notice("Started", startsTurn = true)),
                    list(5, "a"),
                    page = works,
                ),
                case(
                    "the turn ends after a sentence with lines",
                    "i1 i2 a? steps-i4 i5 i6",
                    of("a", 1.5),
                    ask(1),
                    list(2, "a"),
                    line(3, "started", "b"),
                    step(4),
                    end(5),
                    list(6, "a"),
                    page = works,
                ),
                case(
                    "an answer before news about the thread",
                    "i1 i2 i3 i4 news-i5 i6 a?",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a"),
                    news(5, "a"),
                    say(6),
                ),
                case(
                    "an answer after news about the thread",
                    "i1 i2 news-i3 i4 i5 i6 a?",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    news(3, "a"),
                    say(4),
                    ask(5),
                    list(6, "a"),
                ),
                case(
                    "an answer from before the question",
                    "i1 i2 i3 i4 a? i5 i6",
                    of("a", 4.5),
                    ask(1),
                    list(2, "a"),
                    ask(3),
                    say(4),
                    ask(5),
                    say(6),
                ),
                case(
                    "an answer of two messages of which the first names it",
                    "i1 i2 i3 i4 steps-i5 i6 a? steps-i7",
                    of("a", 2.5),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a"),
                    step(5),
                    say(6),
                    step(7),
                ),
                case(
                    "what the coordinator asks about the thread of an answer",
                    "i1 i2 ask? i3 i4",
                    wish(2.5, "a"),
                    ask(1),
                    say(2),
                    ask(3),
                    list(4, "a"),
                ),
            )
        )

    @Test
    fun anAnswerKeepsTheCardOnceItWasAtRestAlsoWhileTheCoordinatorWorksAgain() {
        val reader = AnswerReader()
        val cards = listOf(of("a", 2.5))
        val items =
            listOf(ask(1), say(2), ask(3), list(4, "a"), step(5), list(6, "a", streaming = true))
        fun shown(count: Int, page: Page) = rows(items.take(count), cards, page, reader).keys()
        val before = listOf("i1", "i2", "a?", "i3", "i4")
        val after = listOf("i1", "i2", "i3", "i4", "a?")
        assertEquals(before, shown(4, works))
        assertEquals(after, shown(4, Page()))
        assertEquals(after, shown(4, works))
        assertEquals(after + listOf("steps-i5", "i6"), shown(6, works))
        assertEquals(before, shown(4, Page(newer = true)))
        assertEquals(after, shown(4, works))
    }

    @Test
    fun anAnsweredQuestionStaysWhereItStood() =
        check(
            listOf(
                case(
                    "answered below an answer",
                    "i1 i2 i3 a? i4 i5 news-i6 i7",
                    answered("a", 1.5, told = 3),
                    ask(1),
                    ask(2),
                    list(3, "a"),
                    ask(4),
                    list(5, "a"),
                    news(6, "a"),
                    say(7),
                ),
                case(
                    "answered below its news",
                    "i1 news-i2 i3 a? i4 i5 news-i6",
                    answered("a", 1.5, told = 2),
                    ask(1),
                    news(2, "a"),
                    say(3),
                    ask(4),
                    list(5, "a"),
                    news(6, "a"),
                ),
                case(
                    "answered before a later message of the same answer",
                    "i1 i2 a? steps-i3 i4",
                    answered("a", 1.5, told = 2),
                    ask(1),
                    list(2, "a"),
                    step(3),
                    say(4),
                    page = works,
                ),
                case(
                    "answered where it came up",
                    "i1 a? i2 i3 news-i4 i5",
                    answered("a", 1.5, told = 0),
                    ask(1),
                    ask(2),
                    list(3, "a"),
                    news(4, "a"),
                    say(5),
                ),
                case(
                    "answered at a place that nobody kept",
                    "i1 i2 i3 news-i4 i5 a? i6 i7",
                    answered("a", 1.5, told = null),
                    ask(1),
                    ask(2),
                    list(3, "a"),
                    news(4, "a"),
                    say(5),
                    ask(6),
                    list(7, "a"),
                ),
                case(
                    "an answer that nobody kept",
                    "i1 a? i2 i3",
                    answered("a", 1.5, told = null),
                    ask(1),
                    ask(2),
                    list(3, "a"),
                ),
            )
        )

    @Test
    fun anAnswerThatIsNotWhollyOnThePage() {
        val old =
            arrayOf(
                ask(1, yesterday),
                ask(2, yesterday + 2 * SECOND),
                list(3, "a", time = yesterday + 3 * SECOND),
                ask(4),
                say(5),
            )
        val asked = of("a", -86_398.5)
        check(
            listOf(
                case(
                    "an answer whose question is on an older page",
                    "a? i5 i6 i7",
                    of("a", 2.0),
                    list(5, "a"),
                    ask(6),
                    say(7),
                    page = Page(older = true, boundary = 5),
                ),
                case(
                    "answered below an answer on an older page",
                    "i5 i6 i7",
                    answered("a", 2.0, told = 5),
                    list(5, "a"),
                    ask(6),
                    say(7),
                    page = Page(older = true, boundary = 5),
                ),
                case(
                    "an answer that may go on after the page",
                    "i1 a? i2 i3",
                    of("a", 1.5),
                    ask(1),
                    ask(2),
                    list(3, "a"),
                    page = Page(newer = true),
                ),
                case(
                    "an answer that may go on in a gap",
                    "i1 a? i2 i3 i6 i7",
                    of("a", 1.5),
                    ask(1),
                    ask(2),
                    list(3, "a"),
                    ask(6),
                    say(7),
                    page = Page(boundary = 6),
                ),
                case(
                    "an answer in the folded days",
                    "earlier a? i4 i5",
                    asked,
                    *old,
                    page = Page(earlier = false),
                ),
                case(
                    "a new line above the folded days",
                    "earlier a? i4 i5",
                    asked,
                    *old,
                    page = Page(earlier = false, seen = 1),
                ),
                case(
                    "the question is folded but the list is on the page",
                    "earlier a? i2 i3",
                    asked,
                    ask(1, yesterday),
                    list(2, "a"),
                    say(3),
                    page = Page(earlier = false, seen = 0),
                ),
                case("the folded days with the answer open", "i1 i2 i3 a? i4 i5", asked, *old),
            )
        )
    }

    private fun stand(card: CardPlace, vararg items: TimelineItem, older: Boolean = false) =
        rows(items.toList(), listOf(card), Page(older = older)).single { it.stand != null }.stand

    @Test
    fun aCardSaysWhichItemGaveItItsPlace() {
        val card = of("a", 1.5)
        assertEquals(CardStand("i1", 0, false), stand(card, ask(1), ask(2)))
        assertEquals(
            CardStand("i4", 3, false),
            stand(card, ask(1), news(2, "b"), news(3, "a"), say(4)),
        )
        assertEquals(CardStand(null, null, false), stand(card, ask(2), older = true))
        assertEquals(
            "two messages in one row",
            CardStand("i4", 6, true),
            stand(card, ask(1), ask(3), list(4, "a"), say(6)),
        )
    }

    @Test
    fun aCardInWhichThePersonWritesKeepsItsPlaceWhileThatIsThere() {
        val items = listOf(ask(1), say(2), ask(3), list(4, "a"))
        val (rows, all, view) = chat(items, Page())
        val card = of("a", 2.5)
        val before = rows(items.take(3), listOf(card)).single { it.card != null }.stand!!
        fun now(rows: List<ConversationRow>) =
            rows
                .withCards(
                    listOf(card),
                    all,
                    view,
                    answers = AnswerReader().read(TimelineSnapshot(items), atRest = true),
                    held = mapOf(card.key to before),
                )
                .single { it.card != null }
                .stand
        assertEquals(CardStand("i2", 0, false), now(rows))
        assertEquals(CardStand("i4", 4, true), now(rows.filter { it.key != "i2" }))
    }

    @Test
    fun aCardInWhichThePersonWritesStaysAboveThePageUntilItsPlaceIsThere() {
        val items = listOf(ask(1), ask(2), list(3, "a"), ask(4))
        val card = of("a", 1.5)
        fun now(from: Int): String? {
            val (rows, all, view) = chat(items.drop(from), Page(older = from > 0))
            val answers = AnswerReader().read(TimelineSnapshot(items.drop(from)), atRest = true)
            val held = mapOf(card.key to CardStand(null, null, false))
            return rows
                .withCards(listOf(card), all, view, answers = answers, held = held)
                .single { it.card != null }
                .stand!!
                .after
        }
        assertEquals(null, now(from = 1))
        assertEquals("i1", now(from = 0))
    }

    @Test
    fun aModelChangeStaysAfterTheCardsOfThePreviousAnswer() {
        val change = listOf(ModelChange("i4", 4, "Small"))
        val named = rows(listOf(ask(1), news(2, "a"), say(3), ask(4)), listOf(of("a", 1.5)))
        assertEquals(
            listOf("i3", "a?", "model-i4", "i4"),
            named.withModels(change).keys().takeLast(4),
        )

        val items = listOf(ask(1), line(2, SUGGESTED_ACT, "a"), say(3), ask(4))
        val (rows, all, view) = chat(items, Page())
        val placed = rows.withModels(change).withCards(listOf(wish(2.5)), all, view)
        assertEquals(rows.keys().dropLast(1) + listOf("ask?", "model-i4", "i4"), placed.keys())
    }

    @Test
    fun aModelChangeKeepsTheRequestAfterTheSentenceItsNewsLeadsTo() {
        val items = listOf(ask(1), news(2, "a"), news(3, "b"), say(4), ask(5))
        val changes = listOf(ModelChange("i4", 4, "Small"))
        val cards = listOf(of("a", 1.5), stray(2.5))
        for (opened in listOf(emptySet(), setOf("news-i2"))) {
            val (rows, all, view) = chat(items, Page(opened))
            val placed = rows.withModels(changes).withCards(cards, all, view)
            assertEquals(rows.withCards(cards, all, view).withModels(changes), placed)
            assertEquals(listOf("i4", "a?", "stray?", "i5"), placed.keys().takeLast(4))
        }
    }

    @Test
    fun theLongestWaitingIsFirst() {
        val cards = listOf(of("b", 2.7), of("c", 2.6), of("a", 2.8))
        val rows = rows(listOf(ask(1), say(2)), cards)
        assertEquals(listOf("i1", "i2", "c?", "b?", "a?"), rows.keys())
    }

    @Test
    fun theHeadIsLeftOutWhereTheRowAboveNamesTheThread() {
        fun named(card: CardPlace, vararg items: TimelineItem, opened: String = "") =
            rows(items.toList(), listOf(card), Page(setOf(opened), older = true))
                .single { it.part == RowPart.CARD }
                .leads

        assertEquals(false, named(of("a", 2.5), ask(1), say(2)))
        assertTrue(named(of("a", 3.5), ask(1), say(2), line(3, "started", "b", "a")))
        assertEquals(false, named(of("a", 3.5), ask(1), say(2), line(3, "started", "a", "b")))
        assertTrue(named(of("a", 1.5), ask(1), news(2, "a"), say(3)))
        assertEquals(false, named(of("a", 1.5), ask(1), news(2, "a", "b"), say(3)))
        val many = line(3, "started", "b", "c", "d", "e", "a")
        assertEquals(false, named(of("a", 3.5), ask(1), say(2), many))
        assertTrue(named(of("a", 3.5), ask(1), say(2), many, opened = "i2"))
    }

    @Test
    fun aCardIsNoPlaceInTheConversation() {
        val rows = rows(listOf(ask(1), say(2), ask(4)), listOf(of("a", 2.5)))
        assertEquals("i2", rows[rows.indexOf("gone", 3)].key)
    }
}
