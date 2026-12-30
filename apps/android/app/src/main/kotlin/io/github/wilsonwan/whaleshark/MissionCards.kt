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
    /** For one that is not open: the last item that may give it its place, or null if not known. */
    val told: Long? = null,
)

/** Where a card stands on the page. */
@Immutable
internal data class CardStand(
    /** The key of the row that is above it and is no card. */
    val after: String?,
    /**
     * The place in the conversation of the news or the message that the card stands at, or 0 where
     * it came up. Null when its place is not on the page.
     */
    val told: Long?,
    /** Whether it stands below an answer that names its thread. */
    val answer: Boolean,
)

private val longestWaiting = compareBy<CardPlace>({ it.at }, { it.key })

/** What keeps other rows directly above it, up to the row [end]. It [began] with its first item. */
private class Block(val end: Int, val began: Long)

/** Where a card stands. The place is not on the page when it is not [loaded]. */
private data class Spot(
    val after: Int,
    val loaded: Boolean = true,
    val told: Long = 0,
    val answer: Boolean = false,
)

/**
 * Puts the [cards] into the rows of the chat, which were made of [all] for the [view]. With [newer]
 * there are messages after the last loaded one. A request in [held] keeps its place. Otherwise the
 * last of the [answers] naming its thread takes precedence over earlier news or the original place.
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
    answers: List<ChatAnswer> = emptyList(),
    held: Map<String, CardStand> = emptyMap(),
): List<ConversationRow> {
    if (cards.isEmpty()) return this
    val spots = Spots(this, all, view, newer, answers)
    val placed = HashMap<Int, MutableList<Pair<CardPlace, Spot>>>()
    for (card in cards.sortedWith(longestWaiting)) {
        val spot = held[card.key]?.let { spots.same(card, it) } ?: spots.of(card) ?: continue
        if (spot.loaded || card.open) placed.getOrPut(spot.after, ::mutableListOf) += card to spot
    }
    if (placed.isEmpty()) return this
    return buildList {
        fun cardsAfter(index: Int) {
            for ((place, one) in placed[index].orEmpty().withIndex()) {
                val (card, spot) = one
                val named = place == 0 && this@withCards.endsWithThread(index, card.thread)
                val above = this@withCards.getOrNull(index)
                val stand = CardStand(above?.key, spot.told.takeIf { spot.loaded }, spot.answer)
                add(card.row(above?.item?.seq ?: 0, named, stand))
            }
        }
        cardsAfter(-1)
        for ((index, row) in this@withCards.withIndex()) {
            add(row)
            cardsAfter(index)
        }
    }
}

private fun CardPlace.row(seq: Long, named: Boolean, stand: CardStand) =
    ConversationRow(
        TimelineItem(key, seq, 0, at, ItemContent.Unknown, 0),
        key = key,
        part = RowPart.CARD,
        leads = named,
        card = this,
        stand = stand,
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
    private val answers: List<ChatAnswer>,
) {
    private val fold = rows.take(2).indexOfFirst { it.part == RowPart.EARLIER }
    private val away = Spot(fold, loaded = false)
    private val turns by lazy { all.turns(view.boundary) }
    private val blocks by lazy { blocks() }
    private val answersOnPage by lazy {
        if (fold < 0) answers
        else {
            val shown = rows.ownMessages().mapTo(HashSet()) { rows[it].item.seq }
            answers.filter { it.asked in shown }
        }
    }

    fun of(card: CardPlace): Spot? {
        if (card.ask) return announced(card.at) ?: standing(card.at)
        if (card.thread == null) return standing(card.at)
        val news = reported(card)
        val answer = answered(card)
        return if (answer != null && (news == null || answer.told > news.told)) answer
        else news ?: standing(card.at)
    }

    /** Where the card of a thread stood before, while the row above it is still there. */
    fun same(card: CardPlace, stand: CardStand): Spot? {
        if (card.ask || card.thread == null) return null
        if (stand.told == null) return standing(card.at)
        val index = rows.indexOfFirst { it.key == stand.after }
        if (index < 0 && stand.after != null) return null
        return Spot(index, told = stand.told, answer = stand.answer)
    }

    private fun answered(card: CardPlace): Spot? {
        val last = answersOnPage.lastFor(card) ?: return null
        return below(last.id)?.copy(told = last.seq, answer = true)
    }

    private fun reported(card: CardPlace): Spot? {
        val until = card.told.takeIf { !card.open } ?: Long.MAX_VALUE
        val news =
            all.firstOrNull { row ->
                row.item.time >= card.at &&
                    row.item.seq <= until &&
                    row.news?.threads.orEmpty().any { it.id == card.thread }
            } ?: return null
        val index = rows.indexOfFirst { row ->
            row.part == RowPart.NEWS && row.steps.any { it.id == news.item.id }
        }
        return if (index < 0) Spot(away.after, loaded = false, told = news.item.seq)
        else Spot(rows.endOfNews(index), told = news.item.seq)
    }

    private fun announced(at: Long): Spot? {
        val last = all.indexOfLast { it.begins <= at }
        if (last < 0 || newer && last == all.lastIndex) return null
        val first = if (fold >= 0) all.foldedUntil(view.today, view.zone) else 0
        if (last < first) return away
        val turn = turns[last] ?: return null
        if (all[last].endsTurn) return null
        fun announces(index: Int) = turns[index] == turn && all[index].isSentence
        val sentence =
            (last downTo first).firstOrNull(::announces)
                ?: (last + 1..all.lastIndex).firstOrNull(::announces)
                ?: return null
        return below(all[sentence].item.id)
    }

    private fun below(id: String): Spot? {
        return rows
            .indexOfFirst { it.part == RowPart.ITEM && it.holds(id) }
            .takeIf { it >= 0 }
            ?.let { Spot(rows.endOfSentence(it)) }
    }

    private fun standing(at: Long): Spot? {
        val last = blocks.indexOfLast { it.began <= at }
        if (last < 0) return if (fold >= 0 || view.older) away else Spot(-1)
        if (newer && last == blocks.lastIndex) return null
        val end = blocks[last].end
        val alone = view.older && view.boundary != null && rows[end].item.seq < view.boundary
        return Spot(end, loaded = !alone)
    }

    private fun blocks(): List<Block> {
        val written =
            all.mapNotNull { row -> row.threads?.let { row.item.id to row.item.time } }.toMap()
        return buildList {
            var index = fold + 1
            while (index < rows.size) {
                while (index < rows.lastIndex && rows[index].part in marks) index++
                val row = rows[index]
                var began = row.begins
                if (row.part == RowPart.NEWS) index = rows.endOfNews(index)
                else {
                    for (line in row.lines) written[line.item]?.let { began = minOf(began, it) }
                    if (row.part == RowPart.THREADS && index < rows.lastIndex) index++
                    val end = rows.endOfSentence(index)
                    for (below in index + 1..end) {
                        val card = rows[below]
                        if (card.isMovedCard) began = minOf(began, card.item.time)
                    }
                    index = end
                }
                while (rows.getOrNull(index + 1)?.part in summaries) index++
                add(Block(index, began))
                index++
            }
        }
    }

    private companion object {
        val marks = setOf(RowPart.TIME, RowPart.NEW, RowPart.MODEL)
        val summaries = setOf(RowPart.CHANGES, RowPart.LINKS, RowPart.MADE)
    }
}

/** The last row that belongs to the news at [index]: what it opened to, or the sentence below. */
private fun List<ConversationRow>.endOfNews(index: Int): Int {
    var end = index
    if (this[index].leads) while (end + 1 < lastIndex && !this[end + 1].isSentence) end++
    else if (this[index].opened)
        while (getOrNull(end + 1)?.let { it.isNews || it.part in quietParts } == true) end++
    return if (this[index].leads) endOfSentence(end + 1) else end
}

/**
 * The last row of what hangs below the sentence at [index], which is its files and then the
 * suggestions made with it, or the sentence itself.
 */
private fun List<ConversationRow>.endOfSentence(index: Int): Int {
    var end = if (getOrNull(index + 1)?.part == RowPart.MADE) index + 1 else index
    while (true) {
        val next = if (getOrNull(end + 1)?.part == RowPart.NEW) end + 2 else end + 1
        if (getOrNull(next)?.isMovedCard != true) return end
        end = next
    }
}

/** When the first thing in the row began. */
private val ConversationRow.begins
    get() = if (part == RowPart.CHANGES) item.time else steps.firstOrNull()?.time ?: item.time
