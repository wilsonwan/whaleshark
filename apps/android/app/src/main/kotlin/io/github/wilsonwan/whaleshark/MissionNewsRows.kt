package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionNews
import java.time.LocalDate
import java.time.ZoneId

internal val quietParts = setOf(RowPart.STEPS, RowPart.TOGETHER, RowPart.SUBAGENTS, RowPart.CHANGES)

internal val ConversationRow.news: MissionNews?
    get() = (item.content as? ItemContent.User)?.news?.takeIf { part == RowPart.ITEM }

internal val ConversationRow.isNews
    get() = news != null

private fun newsKey(id: String) = "news-$id"

/**
 * Puts each run of what a coordinator was told, with the work it did about it up to its next words,
 * behind one row. The rows of those in [opened] come after theirs. A row that names threads and
 * leads to a sentence takes in the lines above it, which have a row of their own otherwise.
 */
internal fun List<ConversationRow>.withNews(opened: Set<String>): List<ConversationRow> {
    if (none { it.isNews || it.above.isNotEmpty() }) return this
    return buildList {
        var index = 0
        while (index < this@withNews.size) {
            val first = this@withNews[index]
            if (!first.isNews) {
                addSentence(first, opened)
                index++
                continue
            }
            val start = index
            while (index < this@withNews.size) {
                val row = this@withNews[index]
                if (!row.isNews && (row.part !in quietParts || row.stepMode != ReaderMode.BALANCED))
                    break
                index++
            }
            val within = this@withNews.subList(start, index).toList()
            val key = newsKey(first.item.id)
            val threads = within.flatMap(ConversationRow::reportedOn)
            val next =
                this@withNews.getOrNull(index)?.takeIf { threads.isNotEmpty() && it.isSentence }
            add(
                ConversationRow(
                    first.item,
                    key = key,
                    part = RowPart.NEWS,
                    steps = within.news(),
                    lines = (threads + next?.above.orEmpty()).eachOnce(),
                    opened = key in opened,
                    leads = next != null,
                )
            )
            if (key in opened) addAll(within)
            if (next != null) {
                addSentence(next.copy(above = emptyList()), opened)
                index++
            }
        }
    }
}

private fun MutableList<ConversationRow>.addSentence(row: ConversationRow, opened: Set<String>) {
    if (row.above.isNotEmpty()) {
        val key = row.above.first().item
        add(
            ConversationRow(
                row.item.placeOnly(),
                key = key,
                part = RowPart.THREADS,
                lines = row.above,
                opened = key in opened,
                leads = true,
            )
        )
    }
    add(row.copy(above = emptyList()))
}

private fun ConversationRow.reportedOn() =
    news?.threads.orEmpty().map { ThreadLine(REPORTED, it, item.id) }

private fun List<ConversationRow>.news() = filter { it.isNews }.map { it.item }

/** What all the news behind the row says together. */
internal fun ConversationRow.newsTogether() =
    steps.mapNotNull { (it.content as? ItemContent.User)?.news }.reduceOrNull(MissionNews::plus)

/** What the sessions reported, as the coordinator got it. */
@Composable
internal fun NewsText(text: String) =
    Text(
        remember(text) { revealHidden(text.withThreadTitles()) },
        Modifier.fillMaxWidth().padding(start = 12.dp, bottom = 8.dp).testTag("news-text"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        style = quietText,
    )

/** Which threads the coordinator started or wrote to, where their state is not known. */
@Composable
internal fun ThreadsLine(threads: ItemContent.Threads) {
    val words = remember(threads) { revealHidden(threads.words()) }
    Text(
        words,
        Modifier.padding(vertical = 4.dp).semantics { contentDescription = words.text },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        style = quietText,
    )
}

internal const val FOLDED_DAYS = "earlier"

/**
 * Folds what [foldedUntil] says of the days before [today] into one row. With [older] there are
 * more messages that were not loaded. The rows from a place on are what [near] makes of them.
 */
internal fun List<ConversationRow>.withFold(
    today: LocalDate,
    zone: ZoneId,
    older: Boolean,
    near: (Int) -> List<ConversationRow> = ::drop,
): List<ConversationRow> {
    val start = today.startsAt(zone)
    val from = foldedUntil(today, zone)
    val folded = take(from).filter { it.part != RowPart.DAY }
    if (folded.isEmpty()) return near(0)
    val messages = folded.count { it.isAnswer || it.isWrittenByPerson }
    val latest = folded.last().item
    val words = earlierWords(latest.time, start, messages, older)
    return listOf(
        ConversationRow(latest, key = FOLDED_DAYS, part = RowPart.EARLIER, words = words)
    ) + near(from)
}

private fun LocalDate.startsAt(zone: ZoneId) = atStartOfDay(zone).toInstant().toEpochMilli()

/**
 * The place of the first row that is not in the folded days. Without a row of [today] that is the
 * last thing the person wrote, or the very first row. With one, it is the last thing the person
 * wrote before today if no two neighbouring items from there up to and including the first of today
 * are [LONG_PAUSE] or more apart. Otherwise it is the first row of today.
 */
internal fun List<ConversationRow>.foldedUntil(today: LocalDate, zone: ZoneId): Int {
    val start = today.startsAt(zone)
    val ofToday = indices.indexOfFirst { itemForDay(it).time >= start }
    if (ofToday < 0) return maxOf(indexOfLast { it.isWrittenByPerson }, 0)
    val written = take(ofToday).indexOfLast { it.isWrittenByPerson }
    val goesOn = written >= 0 && !pausesBetween(written, ofToday, start)
    return if (goesOn) written else ofToday
}

/**
 * Whether two neighbouring items of the rows [from] to [to], up to the first from [start] on, are
 * [LONG_PAUSE] or more apart. Rows without a time of their own repeat that of an item, or have
 * none.
 */
private fun List<ConversationRow>.pausesBetween(from: Int, to: Int, start: Long): Boolean {
    val within = subList(from, to + 1).flatMap { row -> row.steps + row.item } + itemForDay(to)
    val (before, after) = within.map { it.time }.filter { it > 0 }.sorted().partition { it < start }
    return (before + after.take(1)).zipWithNext().any { (one, next) -> next - one >= LONG_PAUSE }
}

private val ConversationRow.isWrittenByPerson
    get() = part == RowPart.ITEM && item.content is ItemContent.User && news == null
