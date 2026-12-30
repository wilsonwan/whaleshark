package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.ThreadMention

internal const val STARTED = "started"
internal const val SENT = "sent"
internal const val SUGGESTED_ACT = "suggested"
internal const val MOVED_ACT = "moved"
internal const val LEFT_ACT = "left"

/** The [ThreadLine.act] of a thread that news is about. */
internal const val REPORTED = "news"

/** One thread that the chat names. The [item] of the conversation says so. */
@Immutable
internal data class ThreadLine(val act: String, val thread: ThreadMention, val item: String)

/** A message of the agent that is not empty. */
internal val ConversationRow.isSentence
    get() =
        part == RowPart.ITEM &&
            (item.content as? ItemContent.Agent)?.let { markdown?.text ?: it.text }?.isNotBlank() ==
                true

internal val ConversationRow.threads
    get() = if (part == RowPart.ITEM) item.content as? ItemContent.Threads else null

internal fun ConversationRow.threadLines(): List<ThreadLine> =
    threads?.run { threads.map { ThreadLine(act, it, item.id) } }.orEmpty().eachOnce()

/** Each thread at its first place, as the latest line calls it. */
internal fun List<ThreadLine>.eachOnce(): List<ThreadLine> {
    val latest = associateBy { it.thread.id }
    return latest.values.toList()
}

/** What stands around a line in its turn, as places in the conversation. */
private class Around(
    /** The last sentence before the line. */
    val before: Int?,
    /** The first sentence after it. */
    val after: Int?,
    /** Whether the person wrote something between the sentence [before] and the line. */
    val interrupted: Boolean,
    /** Whether news stands directly above the sentence [before]. */
    val answersNews: Boolean,
)

private class Stand(val sentence: Int, val below: Boolean)

private fun belowItsAnnouncement(around: Around) =
    (around.before ?: around.after)?.let { Stand(it, below = true) }

/** Where the lines of each act stand. Those of any other act stand alone. */
private val places: Map<String, (Around) -> Stand?> =
    mapOf(
        STARTED to ::belowItsAnnouncement,
        SUGGESTED_ACT to ::belowItsAnnouncement,
        SENT to
            { around ->
                val about = around.before.takeUnless { around.interrupted || around.answersNews }
                (about ?: around.after)?.let { Stand(it, below = false) }
            },
    )

internal val ItemContent.endsTurn
    get() =
        this is ItemContent.TurnEnd ||
            this is ItemContent.AgentSwitch ||
            this is ItemContent.SessionMove

internal val ItemContent.opensTurn
    get() =
        when (this) {
            is ItemContent.User -> startsTurn || news != null
            is ItemContent.Notice -> startsTurn
            else -> false
        }

internal val ConversationRow.endsTurn
    get() = part == RowPart.ITEM && item.content.endsTurn

private val ConversationRow.opensTurn
    get() = part == RowPart.ITEM && item.content.opensTurn

/**
 * The turn of each row by a number, or null outside of one. What comes before the first beginning
 * is of a turn that began earlier. Items before the [boundary] are not next to those after it.
 */
internal fun List<ConversationRow>.turns(boundary: Long?): Array<Int?> {
    var turn: Int? = 0
    var count = 0
    return Array(size) { index ->
        val row = this[index]
        val gap =
            boundary != null &&
                index > 0 &&
                row.item.seq >= boundary &&
                this[index - 1].item.seq < boundary
        if (gap || row.opensTurn) turn = ++count
        turn.also { if (row.endsTurn) turn = null }
    }
}

/**
 * Hangs the lines about threads on the sentences they belong to: below the one that announced a
 * thread, above the one that is about it. Only the rows from [first] on are on the page. A line
 * without a sentence there stays where it is. The rows before [first] are left out.
 *
 * What was suggested is a card, a row of its own below the lines of its sentence. A line about a
 * thread that was started from there does not come between the two.
 */
internal fun List<ConversationRow>.withThreadLines(
    keys: Set<String>,
    boundary: Long? = null,
    first: Int = 0,
): List<ConversationRow> {
    if (none { it.threads != null }) return drop(first)
    val turns = turns(boundary)
    val next = arrayOfNulls<Int>(size)
    var after: Int? = null
    for (index in indices.reversed()) {
        if (index < lastIndex && turns[index] != turns[index + 1]) after = null
        next[index] = after
        if (turns[index] != null && this[index].isSentence) after = index
    }
    val above = mutableMapOf<Int, MutableList<ThreadLine>>()
    val below = mutableMapOf<Int, MutableList<ThreadLine>>()
    val cards = mutableMapOf<Int, MutableList<ConversationRow>>()
    val moved = HashSet<Int>()
    var before: Int? = null
    var interrupted = false
    var underNews = false
    var answersNews = false
    for ((index, row) in withIndex()) {
        if (index > 0 && turns[index] != turns[index - 1] || index == first) {
            before = null
            interrupted = false
        }
        val threads = row.threads
        when {
            threads != null -> {
                val underCard =
                    threads.act == STARTED &&
                        cards[before].orEmpty().any { card ->
                            card.suggested.any { named ->
                                threads.threads.any { it.id == named.id }
                            }
                        }
                val around =
                    Around(
                        before.takeUnless { underCard },
                        next[index],
                        interrupted,
                        answersNews,
                    )
                val place = places[threads.act]?.invoke(around)
                if (turns[index] != null && place != null && place.sentence >= first) {
                    moved += index
                    if (row.suggests)
                        cards.getOrPut(place.sentence, ::mutableListOf) += row.asCard(moved = true)
                    else
                        (if (place.below) below else above)
                            .getOrPut(place.sentence, ::mutableListOf)
                            .addAll(row.threadLines())
                }
                if (threads.act !in places) underNews = false
            }
            row.isNews -> underNews = true
            row.isSentence -> {
                before = index
                interrupted = false
                answersNews = underNews
                underNews = false
            }
            row.part == RowPart.ITEM -> {
                underNews = false
                if (row.item.content is ItemContent.User) interrupted = true
            }
            row.part !in quietParts -> underNews = false
        }
    }
    return buildList {
        var joins = false
        for (index in first until this@withThreadLines.size) {
            if (index in moved) {
                joins = true
                continue
            }
            val item = this@withThreadLines[index]
            val row =
                if (item.suggests) item.asCard(moved = false)
                else
                    item.copy(
                        above = above[index].orEmpty().eachOnce(),
                        lines = below[index].orEmpty().eachOnce(),
                    )
            val one = lastOrNull()?.takeIf { joins }?.joined(row, keys)
            if (one == null) add(row) else set(lastIndex, one)
            addAll(cards[index].orEmpty())
            joins = false
        }
    }
}

/** One run of both, when nothing but a line that moved away stood between them. */
private fun ConversationRow.joined(next: ConversationRow, keys: Set<String>): ConversationRow? {
    val ran = steps.firstOrNull()?.content
    val runs = next.steps.firstOrNull()?.content
    val joins =
        part == next.part &&
            when (part) {
                RowPart.STEPS ->
                    stepMode == ReaderMode.BALANCED && ran?.appTool == null && runs?.appTool == null
                RowPart.SUBAGENTS ->
                    (ran as? ItemContent.Subagent)?.on == null &&
                        (runs as? ItemContent.Subagent)?.on == null
                else -> false
            }
    if (!joins) return null
    val named = if (key !in keys && next.key in keys) next else this
    return named.copy(steps = steps + next.steps, waiting = waiting + next.waiting)
}
