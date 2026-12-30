package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionNews
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import java.time.LocalDate
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Test

class MissionNewsRowsTest {
    private val today = LocalDate.of(2026, 3, 10)

    private fun at(day: Int) =
        today.withDayOfMonth(day).atStartOfDay().toEpochSecond(ZoneOffset.UTC) * 1000

    private fun item(seq: Int, content: ItemContent, day: Int = 10) =
        TimelineItem("i$seq", seq.toLong(), seq.toLong(), at(day) + seq, content, 0)

    private fun told(seq: Int, day: Int = 10) =
        item(seq, ItemContent.User("It is done.", news = MissionNews(1, 0, 0)), day)

    private fun wrote(seq: Int, day: Int = 10) = item(seq, ItemContent.User("Go on"), day)

    private fun answered(seq: Int, day: Int = 10) =
        item(seq, ItemContent.Agent("Agent", null, "Yes", false), day)

    private fun rows(vararg items: TimelineItem) = items.map { ConversationRow(it) }

    private fun List<ConversationRow>.shown() = map { "${it.part} ${it.key}" }

    @Test
    fun whatComesBetweenTwoWordsOfTheCoordinatorIsOneLine() {
        val all =
            listOf(ConversationRow(wrote(1))) +
                ConversationRow(told(2)) +
                ConversationRow(item(3, ItemContent.Unknown), part = RowPart.STEPS) +
                ConversationRow(told(4)) +
                rows(answered(5), told(6))
        val closed = all.withNews(emptySet())
        assertEquals(listOf("ITEM i1", "NEWS news-i2", "ITEM i5", "NEWS news-i6"), closed.shown())
        assertEquals(listOf("i2", "i4"), closed[1].steps.map { it.id })
        assertEquals(
            listOf(
                "ITEM i1",
                "NEWS news-i2",
                "ITEM i2",
                "STEPS i3",
                "ITEM i4",
                "ITEM i5",
                "NEWS news-i6",
            ),
            all.withNews(setOf("news-i2")).shown(),
        )
    }

    private fun line(seq: Int, day: Int = 10) =
        item(seq, ItemContent.Threads("sent", listOf(ThreadMention("a", null, "Basket"))), day)

    @Test
    fun aLineAboutAThreadEndsARunOfNews() {
        val shown = rows(told(1), told(2), line(3), told(4)).withNews(emptySet()).shown()
        assertEquals(listOf("NEWS news-i1", "ITEM i3", "NEWS news-i4"), shown)
    }

    @Test
    fun newsAddedUpHasEachThreadOnceAsTheLatestCallsIt() {
        fun news(vararg threads: ThreadMention) = MissionNews(1, 0, 0, threads.toList())
        val renamed = ThreadMention("a", "two", "Cart")
        val till = ThreadMention("b", null, "Till")
        assertEquals(
            MissionNews(3, 0, 0, listOf(renamed, till)),
            news(ThreadMention("a", "one", "Basket"), till) + MissionNews(1, 0, 0) + news(renamed),
        )
    }

    @Test
    fun aChatWithoutNewsStaysAsItIs() {
        val all = rows(wrote(1), answered(2))
        assertEquals(all, all.withNews(emptySet()))
    }

    private fun List<ConversationRow>.folded(older: Boolean = false) =
        withFold(today, ZoneOffset.UTC, older)

    @Test
    fun newsDoesNotSwallowTheTurnControlOrIndividualSteps() {
        val step = item(2, ItemContent.Thinking("Check the result", false))
        for (mode in listOf(ReaderMode.MINIMAL, ReaderMode.FULL)) {
            val all =
                listOf(
                    ConversationRow(told(1)),
                    ConversationRow(
                        step,
                        part = RowPart.STEPS,
                        stepMode = mode,
                        steps = listOf(step),
                    ),
                    ConversationRow(answered(3)),
                )
            assertEquals(
                listOf("NEWS news-i1", "STEPS i2", "ITEM i3"),
                all.withNews(emptySet()).shown(),
            )
        }
    }

    @Test
    fun theStepsOfTodaysAnswerStayWithItAcrossMidnight() {
        val step = item(2, ItemContent.Thinking("Compare", false), day = 9)
        val work =
            ConversationRow(
                step,
                part = RowPart.STEPS,
                stepMode = ReaderMode.MINIMAL,
                steps = listOf(step),
            )
        val answer = ConversationRow(answered(3))
        val all = listOf(ConversationRow(wrote(1, day = 9)), work, answer)
        assertEquals(listOf(work, answer), all.folded().drop(1))
        val dated = all.withDays(false, ZoneOffset.UTC, today)
        assertEquals(RowPart.DAY, dated[1].part)
        assertEquals(listOf(work, answer), dated.takeLast(2))
    }

    @Test
    fun theDaysBeforeAreOneLineThatCountsMessages() {
        val near = rows(wrote(1, 8), answered(2, 8), told(3, 9), wrote(4), answered(5))
        val folded = near.folded()
        assertEquals(listOf("EARLIER earlier", "ITEM i4", "ITEM i5"), folded.shown())
        assertEquals("Yesterday and before · 2 messages", folded.first().words)
        assertEquals("Yesterday and before", near.folded(older = true).first().words)
        val lines = rows(wrote(1, 8), answered(2, 8), line(3, 9), wrote(4), answered(5))
        assertEquals("Yesterday and before · 2 messages", lines.folded().first().words)
    }

    @Test
    fun whatThePersonWroteLastAndItsAnswerStay() {
        val near = rows(wrote(1, 7), answered(2, 7), wrote(3, 8), answered(4, 8))
        assertEquals(listOf("EARLIER earlier", "ITEM i3", "ITEM i4"), near.folded().shown())
        val alone = rows(wrote(1, 7), answered(2, 7))
        assertEquals(alone, alone.folded())
        val now = rows(wrote(1), answered(2))
        assertEquals(now, now.folded())
    }

    private fun TimelineItem.after(minutes: Int) = copy(time = at(10) + minutes * 60_000L)

    private val evening = arrayOf(wrote(1).after(-300), answered(2).after(-299))
    private val question = arrayOf(wrote(3).after(-25), answered(4).after(-24))

    @Test
    fun aConversationOverMidnightKeepsTheLastQuestionAndItsAnswer() {
        val news = rows(*evening, *question, told(5).after(5)).folded()
        assertEquals(listOf("EARLIER earlier", "ITEM i3", "ITEM i4", "ITEM i5"), news.shown())
        assertEquals("Yesterday and before · 2 messages", news.first().words)
        val again = rows(*evening, *question, wrote(5).after(5), answered(6).after(6))
        assertEquals(
            listOf("EARLIER earlier", "ITEM i3", "ITEM i4", "ITEM i5", "ITEM i6"),
            again.folded().shown(),
        )
        val alone = rows(*question, told(5).after(5))
        assertEquals(alone, alone.folded())
    }

    @Test
    fun aPauseOfAnHourOverMidnightFoldsTheDaysBefore() {
        fun shown(minutes: Int) =
            rows(*evening, *question, answered(5).after(minutes)).folded().shown()
        assertEquals(listOf("EARLIER earlier", "ITEM i3", "ITEM i4", "ITEM i5"), shown(35))
        assertEquals(listOf("EARLIER earlier", "ITEM i5"), shown(36))
        val before = rows(wrote(1).after(-90), answered(2).after(-30), told(3).after(5))
        assertEquals(listOf("EARLIER earlier", "ITEM i3"), before.folded().shown())
    }

    @Test
    fun withNothingWrittenByThePersonMidnightFoldsTheDaysBefore() {
        val all = rows(told(1).after(-10), answered(2).after(-5), answered(3).after(5))
        assertEquals(listOf("EARLIER earlier", "ITEM i3"), all.folded().shown())
    }

    @Test
    fun workOverMidnightIsNoPause() {
        val steps =
            listOf(-80, -30, 20).mapIndexed { index, minutes ->
                item(index + 4, ItemContent.Unknown).after(minutes)
            }
        val asked = ConversationRow(wrote(3).after(-85))
        val work = ConversationRow(steps[0], key = "steps", part = RowPart.STEPS, steps = steps)
        val changes = work.copy(key = "changes", part = RowPart.CHANGES)
        val day = ConversationRow(told(7).after(70), key = "day", part = RowPart.DAY)
        val all = rows(*evening) + asked + work + changes + day + rows(told(7).after(70))
        assertEquals(
            listOf("EARLIER earlier", "ITEM i3", "STEPS steps", "CHANGES changes", "DAY day"),
            all.folded().shown().dropLast(1),
        )
        val unknown = ConversationRow(answered(5).copy(time = 0))
        val timeless = rows(*evening, *question) + unknown + rows(told(6).after(5))
        assertEquals("ITEM i3", timeless.folded().shown()[1])
    }

    @Test
    fun inMinimalTheAnswerCountsForAPauseOverMidnight() {
        val step = item(4, ItemContent.Thinking("Compare", false)).after(-10)
        val work =
            ConversationRow(
                step,
                key = "work",
                part = RowPart.STEPS,
                stepMode = ReaderMode.MINIMAL,
                steps = listOf(step),
            )
        fun shown(minutes: Int) =
            (rows(*evening, wrote(3).after(-25)) + work + rows(answered(5).after(minutes)))
                .folded()
                .shown()
        assertEquals(listOf("EARLIER earlier", "ITEM i3", "STEPS work", "ITEM i5"), shown(5))
        assertEquals(listOf("EARLIER earlier", "STEPS work", "ITEM i5"), shown(50))
    }
}
