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

    private fun ask(seq: Int, time: Long = at(seq.toDouble())) =
        item(seq, ItemContent.User("Do it", startsTurn = true), time)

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

    private fun stray(seq: Double) = CardPlace("stray?", at(seq))

    private fun wish(seq: Double, thread: String? = null) =
        CardPlace("ask?", at(seq), thread, ask = true)

    private class Page(
        val opened: Set<String> = emptySet(),
        val earlier: Boolean = true,
        val older: Boolean = false,
        val boundary: Long? = null,
        val newer: Boolean = false,
    )

    private fun rows(items: List<TimelineItem>, cards: List<CardPlace>, page: Page = Page()) =
        chat(items, page).let { (rows, all, view) ->
            rows.withCards(cards, all, view, page.newer)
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
                null,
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
