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

private val quietParts = setOf(RowPart.STEPS, RowPart.TOGETHER, RowPart.SUBAGENTS, RowPart.CHANGES)

private val ConversationRow.news: MissionNews?
    get() = (item.content as? ItemContent.User)?.news?.takeIf { part == RowPart.ITEM }

private fun newsKey(id: String) = "news-$id"

/**
 * Puts each run of what a coordinator was told, with the work it did about it up to its next words,
 * behind one row. The rows of those in [opened] come after theirs.
 */
internal fun List<ConversationRow>.withNews(opened: Set<String>): List<ConversationRow> {
    if (none { it.news != null }) return this
    return buildList {
        var index = 0
        while (index < this@withNews.size) {
            val first = this@withNews[index]
            if (first.news == null) {
                add(first)
                index++
                continue
            }
            val start = index
            while (index < this@withNews.size) {
                val row = this@withNews[index]
                if (row.news == null && row.part !in quietParts) break
                index++
            }
            val within = this@withNews.subList(start, index).toList()
            val key = newsKey(first.item.id)
            add(ConversationRow(first.item, key = key, part = RowPart.NEWS, steps = within.news()))
            if (key in opened) addAll(within)
        }
    }
}

private fun List<ConversationRow>.news() = filter { it.news != null }.map { it.item }

@Composable
internal fun NewsLine(row: ConversationRow, toggle: () -> Unit) {
    val words =
        remember(row.steps) {
            row.steps
                .mapNotNull { (it.content as? ItemContent.User)?.news }
                .reduceOrNull(MissionNews::plus)
                ?.words()
                .orEmpty()
        }
    QuietLine(words, "news", hidden = false, open = toggle)
}

/** What the sessions reported, as the coordinator got it. */
@Composable
internal fun NewsText(text: String) =
    Text(
        remember(text) { revealHidden(text) },
        Modifier.fillMaxWidth().padding(start = 12.dp, bottom = 8.dp).testTag("news-text"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        style = quietText,
    )

/** Which threads the coordinator started or wrote to. */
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
 * Folds the days before [today] into one row, but never the last thing the person wrote and what
 * came after it. With [older] there are more messages that were not loaded.
 */
internal fun List<ConversationRow>.withFold(
    today: LocalDate,
    zone: ZoneId,
    older: Boolean,
): List<ConversationRow> {
    val start = today.atStartOfDay(zone).toInstant().toEpochMilli()
    val ofToday = indexOfFirst { it.item.time >= start }
    val written = indexOfLast { it.isWrittenByPerson }
    val from = if (ofToday < 0) maxOf(written, 0) else ofToday
    val folded = take(from).filter { it.part != RowPart.DAY }
    if (folded.isEmpty()) return this
    val messages = folded.count { it.isAnswer || it.isWrittenByPerson }
    val latest = folded.last().item
    val words = earlierWords(latest.time, start, messages, older)
    return listOf(
        ConversationRow(latest, key = FOLDED_DAYS, part = RowPart.EARLIER, words = words)
    ) + drop(from)
}

private val ConversationRow.isWrittenByPerson
    get() = part == RowPart.ITEM && item.content is ItemContent.User && news == null
