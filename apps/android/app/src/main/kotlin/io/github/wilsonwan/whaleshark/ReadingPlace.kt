package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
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
    setOf(RowPart.TIME, RowPart.NEW, RowPart.THREADS, ItemContent.Threads::class)

/**
 * Keeps what is read in the [list] at its place when the first row on the page is gone or moves
 * away from it. The list itself only follows its first row.
 */
@Composable
internal fun KeepReadingPlace(
    list: LazyListState,
    rows: List<ConversationRow>,
    atEnd: () -> Boolean,
) {
    SideEffect(list, rows) {
        Snapshot.withoutReadObservation {
            val first = list.firstVisibleItemIndex
            val seen = list.layoutInfo.visibleItemsInfo.filter { it.index >= first }
            val top = seen.firstOrNull()
            if (top == null || atEnd()) return@withoutReadObservation
            val places = HashMap<Any, Int>()
            rows.forEachIndexed { index, row -> places[row.key] = index }
            val staying = seen.filter { it.key in places }
            val read =
                staying.firstOrNull { it.contentType !in movingKinds }
                    ?: staying.firstOrNull()
                    ?: return@withoutReadObservation
            val place = places.getValue(read.key)
            if (places[top.key]?.let { place - it } == read.index - top.index)
                return@withoutReadObservation
            list.requestScrollToItem(place, -read.offset)
        }
    }
}
