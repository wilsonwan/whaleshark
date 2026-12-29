package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem

/**
 * What a card in the chat of a project needs for its place: since when it waits, and the thread it
 * is about. An [ask] is of the coordinator itself. The key is the same from open to answered.
 */
@Immutable
internal data class CardPlace(
    val key: String,
    val at: Long,
    val thread: String? = null,
    val ask: Boolean = false,
    val open: Boolean = true,
)

private val longestWaiting = compareBy<CardPlace>({ it.at }, { it.key })

/** What keeps other rows directly above it, up to the row [end]. It [began] with its first item. */
private class Block(val end: Int, val began: Long)

/** Where a card stands. The place is not on the page when it is not [loaded]. */
private class Spot(val after: Int, val loaded: Boolean = true)

/**
 * Puts the [cards] into the rows of the chat, which were made of [all] for the [view]. With [newer]
 * there are messages after the last loaded one.
 *
 * The request of a thread stands after the first news about the thread since then, and after the
 * sentence that this news leads to with its files. An ask stands where a line about a thread that
 * was started then would stand. Everything else stands after the last row that began before it. An
 * open card whose place is not there yet stands above the first row, and an answered one is left
 * out.
 */
internal fun List<ConversationRow>.withCards(
    cards: List<CardPlace>,
    all: List<ConversationRow>,
    view: ChatView,
    newer: Boolean = false,
): List<ConversationRow> {
    if (cards.isEmpty()) return this
    val spots = Spots(this, all, view, newer)
    val placed = HashMap<Int, MutableList<CardPlace>>()
    for (card in cards.sortedWith(longestWaiting)) {
        val spot = spots.of(card) ?: continue
        if (spot.loaded || card.open) placed.getOrPut(spot.after, ::mutableListOf) += card
    }
    if (placed.isEmpty()) return this
    return buildList {
        fun cardsAfter(index: Int) {
            for ((place, card) in placed[index].orEmpty().withIndex()) {
                val named = place == 0 && this@withCards.endsWithThread(index, card.thread)
                add(card.row(this@withCards.getOrNull(index)?.item?.seq ?: 0, named))
            }
        }
        cardsAfter(-1)
        for ((index, row) in this@withCards.withIndex()) {
            add(row)
            cardsAfter(index)
        }
    }
}

private fun CardPlace.row(seq: Long, named: Boolean) =
    ConversationRow(
        TimelineItem(key, seq, 0, at, ItemContent.Unknown, 0),
        key = key,
        part = RowPart.CARD,
        leads = named,
        card = this,
    )

/**
 * Whether the row says last, or as the only thing above its sentence, which [thread] it is about.
 */
private fun List<ConversationRow>.endsWithThread(index: Int, thread: String?): Boolean {
    val row = getOrNull(index)
    if (thread == null || row == null) return false
    val lines = if (row.isSentence) row.lines else row.threadLines()
    if (lines.isNotEmpty()) return lines.last().thread.id == thread && row.showsAllLines
    val above = getOrNull(index - 1)?.takeIf { row.isSentence && it.leads } ?: return false
    return above.lines.singleOrNull()?.thread?.id == thread
}

private class Spots(
    private val rows: List<ConversationRow>,
    private val all: List<ConversationRow>,
    private val view: ChatView,
    private val newer: Boolean,
) {
    private val folds = rows.firstOrNull()?.part == RowPart.EARLIER
    private val away = Spot(if (folds) 0 else -1, loaded = false)
    private val turns by lazy { all.turns(view.boundary) }
    private val blocks by lazy { blocks() }

    fun of(card: CardPlace) =
        (if (card.ask) announced(card.at) else reported(card)) ?: standing(card.at)

    private fun reported(card: CardPlace): Spot? {
        if (card.thread == null) return null
        val news =
            all.firstOrNull { row ->
                row.item.time >= card.at && row.news?.threads.orEmpty().any { it.id == card.thread }
            } ?: return null
        val index = rows.indexOfFirst { row ->
            row.part == RowPart.NEWS && row.steps.any { it.id == news.item.id }
        }
        return if (index < 0) away else Spot(rows.endOfNews(index))
    }

    private fun announced(at: Long): Spot? {
        val last = all.indexOfLast { it.begins <= at }
        if (last < 0 || newer && last == all.lastIndex) return null
        val first = if (folds) all.foldedUntil(view.today, view.zone) else 0
        if (last < first) return away
        val turn = turns[last] ?: return null
        if (all[last].endsTurn) return null
        fun announces(index: Int) = turns[index] == turn && all[index].isSentence
        val sentence =
            (last downTo first).firstOrNull(::announces)
                ?: (last + 1..all.lastIndex).firstOrNull(::announces)
                ?: return null
        val key = all[sentence].key
        return rows
            .indexOfFirst { it.key == key && it.part == RowPart.ITEM }
            .takeIf { it >= 0 }
            ?.let { Spot(rows.pastFiles(it)) }
    }

    private fun standing(at: Long): Spot? {
        val last = blocks.indexOfLast { it.began <= at }
        if (last < 0) return if (folds || view.older) away else Spot(-1)
        if (newer && last == blocks.lastIndex) return null
        val end = blocks[last].end
        val alone = view.older && view.boundary != null && rows[end].item.seq < view.boundary
        return Spot(end, loaded = !alone)
    }

    private fun blocks(): List<Block> {
        val written =
            all.mapNotNull { row -> row.threads?.let { row.item.id to row.item.time } }.toMap()
        return buildList {
            var index = if (folds) 1 else 0
            while (index < rows.size) {
                while (index < rows.lastIndex && rows[index].part in marks) index++
                val row = rows[index]
                val led = row.lines.mapNotNull { written[it.item] }.minOrNull()
                val began =
                    if (row.part == RowPart.NEWS || led == null) row.begins
                    else minOf(led, row.begins)
                if (row.part == RowPart.NEWS) index = rows.endOfNews(index)
                else if (row.part == RowPart.THREADS && index < rows.lastIndex) index++
                while (rows.getOrNull(index + 1)?.part in summaries) index++
                add(Block(index, began))
                index++
            }
        }
    }

    private companion object {
        val marks = setOf(RowPart.TIME, RowPart.NEW)
        val summaries = setOf(RowPart.CHANGES, RowPart.LINKS, RowPart.MADE)
    }
}

/** The last row that belongs to the news at [index]: what it opened to, or the sentence below. */
private fun List<ConversationRow>.endOfNews(index: Int): Int {
    var end = index
    if (this[index].opened)
        while (getOrNull(end + 1)?.let { it.isNews || it.part in quietParts } == true) end++
    return if (this[index].leads) pastFiles(end + 1) else end
}

/** The row with the files of the sentence at [index], or that row itself without any. */
private fun List<ConversationRow>.pastFiles(index: Int) =
    if (getOrNull(index + 1)?.part == RowPart.MADE) index + 1 else index

/** When the first thing in the row began. */
private val ConversationRow.begins
    get() = if (part == RowPart.CHANGES) item.time else steps.firstOrNull()?.time ?: item.time
