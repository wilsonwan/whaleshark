package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import io.github.wilsonwan.whaleshark.protocol.ItemContent

/**
 * Where the conversation of the [session] is read in the [list], as its first row that is an item.
 * A line above that row, such as the time, is part of the place.
 */
internal fun List<ConversationRow>.readingPlace(
    list: LazyListState,
    session: String,
): SessionPlace? {
    val first = list.firstVisibleItemIndex
    for (seen in list.layoutInfo.visibleItemsInfo) {
        if (seen.index < first) continue
        val row = getOrNull(seen.index)?.takeIf { it.key == seen.key } ?: continue
        if (row.part in writtenParts)
            return SessionPlace(session, row.item.id, row.item.seq, -seen.offset)
    }
    return getOrNull(first)?.run { SessionPlace(session, item.id, item.seq, 0) }
}

/** What sort of row it is, which the list knows of each row on the page. */
internal val ConversationRow.kind: Any
    get() = if (part == RowPart.ITEM) item.content::class else part

/** The rows that are about another one and move to it, with the key they have. */
private val movingKinds =
    setOf(
        RowPart.TIME,
        RowPart.NEW,
        RowPart.MODEL,
        RowPart.THREADS,
        RowPart.CARD,
        RowPart.MADE,
        RowPart.SUGGESTED,
        ItemContent.Threads::class,
    )

/**
 * Keeps what is read in the [list] at its place when the first row on the page is gone or moves
 * away from it. The list itself only follows its first row, and loses it when about a hundred rows
 * come or go above it. When the [steps] go or come and the first row goes with them, the next one
 * takes its place.
 */
@Composable
internal fun KeepReadingPlace(
    list: LazyListState,
    rows: List<ConversationRow>,
    steps: Boolean,
    atEnd: () -> Boolean,
) {
    val shown = remember(list) { ShownBefore(rows) }
    var stood by remember(list) { mutableStateOf(steps) }
    SideEffect(list, rows, steps) {
        val old = shown.rows
        shown.rows = rows
        Snapshot.withoutReadObservation {
            val changed = stood != steps
            stood = steps
            val first = list.firstVisibleItemIndex
            val seen = list.layoutInfo.visibleItemsInfo.filter { it.index >= first }
            val top = seen.firstOrNull()
            if (top == null || atEnd()) return@withoutReadObservation
            val places = HashMap<Any, Int>()
            rows.forEachIndexed { index, row -> places[row.key] = index }
            val left = rows.wentBelowAnswers(old)
            if (top.key in left && seen.all { it.key in left || it.key !in places }) {
                val card = seen.last { it.key in left }
                val next = old.after(card.key).firstOrNull { it.key in places }
                if (next != null)
                    list.requestScrollToItem(
                        places.getValue(next.key),
                        -card.offset - card.size,
                    )
                return@withoutReadObservation
            }
            val staying = seen.filter { it.key in places && it.key !in left }
            if (changed) {
                val next = staying.firstOrNull() ?: return@withoutReadObservation
                val offset = if (next === top) top.offset else maxOf(top.offset, 0)
                list.requestScrollToItem(places.getValue(next.key), -offset)
                return@withoutReadObservation
            }
            val read =
                staying.firstOrNull {
                    if (it.contentType != RowPart.REPORTS) it.contentType !in movingKinds
                    else {
                        val firstReport = rows[places.getValue(it.key)].item.id
                        firstReport == old.getOrNull(it.index)?.item?.id
                    }
                } ?: staying.firstOrNull() ?: return@withoutReadObservation
            val card = staying.find {
                it.contentType == RowPart.CARD && rows.movesFrom(read, it, seen, places)
            }
            if (card != null) {
                list.requestScrollToItem(places.getValue(card.key), -card.offset)
                return@withoutReadObservation
            }
            val place = places.getValue(read.key)
            if (places[top.key]?.let { place - it } == read.index - top.index)
                return@withoutReadObservation
            list.requestScrollToItem(place, -read.offset)
        }
    }
}

private class ShownBefore(var rows: List<ConversationRow>)

/** The keys of the cards that stood elsewhere in the [old] rows and stand below an answer now. */
private fun List<ConversationRow>.wentBelowAnswers(old: List<ConversationRow>): Set<Any> {
    val now = filter { it.stand?.answer == true }
    if (now.isEmpty()) return emptySet()
    val before = old.filter { it.part == RowPart.CARD }.associate { it.key to it.stand }
    return now.filter { it.key in before && before[it.key]?.told != it.stand?.told }
        .mapTo(HashSet()) { it.key }
}

private fun List<ConversationRow>.after(key: Any) =
    drop(indexOfFirst { it.key == key } + 1).filter { it.part != RowPart.CARD }

/** Whether other messages stand between what is [read] and the [card] than before. */
private fun List<ConversationRow>.movesFrom(
    read: LazyListItemInfo,
    card: LazyListItemInfo,
    seen: List<LazyListItemInfo>,
    places: Map<Any, Int>,
): Boolean {
    if (read === card) return false
    val before = seen.count {
        it.contentType != RowPart.CARD &&
            it.index in minOf(read.index, card.index)..maxOf(read.index, card.index)
    }
    val (from, to) = listOf(read, card).map { places.getValue(it.key) }.sorted()
    val now = (from..to).count { this[it].part != RowPart.CARD }
    return before != now || (read.index < card.index) != (places.getValue(read.key) == from)
}
