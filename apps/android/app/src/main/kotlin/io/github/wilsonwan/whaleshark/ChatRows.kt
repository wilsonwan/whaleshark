package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import java.time.LocalDate
import java.time.ZoneId

/**
 * Where the chat of a project, or the conversation of one of its threads, stands for the person.
 */
internal data class ChatView(
    val today: LocalDate,
    val zone: ZoneId,
    /** The keys of the rows that the person opened. */
    val opened: Set<String> = emptySet(),
    val showsEarlier: Boolean = true,
    /** The newest item that the person had seen, or null without a line for what is new. */
    val seen: Long? = null,
    /** Whether messages before the first loaded one are missing. */
    val older: Boolean = false,
    /** The first item from which on none is missing. */
    val boundary: Long? = null,
    /** Whether the chat with a coordinator shows what it thinks and does. */
    val steps: Boolean = true,
)

/** The silence, in milliseconds, after which a conversation starts again. */
internal const val LONG_PAUSE = 3_600_000L

internal const val NEW_LINE = "new"

/** An item that only says where its row stands, so that the row stays as it is while it grows. */
internal fun TimelineItem.placeOnly() = copy(rev = 0, content = ItemContent.Unknown)

private val ConversationRow.isMessage
    get() = isSentence || part == RowPart.ITEM && item.content is ItemContent.User

/**
 * The rows of the chat with a coordinator. A run of steps keeps the key it had in [keys]. With
 * [newer] there are messages after the last loaded one.
 */
internal fun List<ConversationRow>.asChat(
    view: ChatView,
    keys: Set<String>,
    newer: Boolean = false,
): List<ConversationRow> {
    fun from(first: Int) = withThreadLines(keys, view.boundary, first)
    val near =
        if (view.showsEarlier) from(0) else withFold(view.today, view.zone, view.older, ::from)
    val whole = if (near.firstOrNull()?.part == RowPart.EARLIER) from(0) else near
    return near
        .withFirstStarted(this, view)
        .run { if (view.steps) this else withoutSteps() }
        .opened(view)
        .withMarks(view, timed(view), whole)
        .withNews(view.opened)
        .withLaterCards(this, view, newer)
}

/** The rows of the conversation of a thread, whose tasks are from the session [coordinator]. */
internal fun List<ConversationRow>.asThread(
    view: ChatView,
    coordinator: String?,
): List<ConversationRow> {
    val first = firstOrNull { it.isMessage }.takeUnless { view.older }
    return map { row ->
            val told = row.item.content as? ItemContent.User
            if (row.part != RowPart.ITEM || told?.from == null || told.from != coordinator) row
            else if (told.automatic != null || told.forwarded != null) row
            else row.copy(words = told.suggestion?.words ?: if (row === first) TASK else TOLD)
        }
        .opened(view)
        .withMarks(view, timed(view), this)
}

private fun List<ConversationRow>.opened(view: ChatView) =
    if (view.opened.isEmpty()) this
    else map { if (it.key in view.opened) it.copy(opened = true) else it }

/** Marks the first row with a thread that was started after the person wrote last. */
private fun List<ConversationRow>.withFirstStarted(
    all: List<ConversationRow>,
    view: ChatView,
): List<ConversationRow> {
    val own = all.ownMessages().lastOrNull()?.let { all[it].item }
    if (own == null && view.older) return this
    val since =
        all.filter { it.threads?.act == STARTED && it.item.seq > (own?.seq ?: -1) }
            .mapTo(HashSet()) { it.item.id }
    if (since.isEmpty()) return this
    val first = indexOfFirst { row ->
        row.threads != null && row.item.id in since || row.lines.any { it.item in since }
    }
    return mapIndexed { index, row ->
        if (index == first) row.copy(startedAfter = own?.time ?: 0) else row
    }
}

/** The keys of the rows that say when they were written. */
private fun List<ConversationRow>.timed(view: ChatView): Set<String> {
    val keys = HashSet<String>()
    var before: TimelineItem? = null
    var isolated = false
    var known = !view.older
    for (row in this) {
        val alone = view.older && view.boundary != null && row.item.seq < view.boundary
        if (alone || isolated) {
            before = null
            known = false
        }
        isolated = alone
        if (!row.isMessage || row.item.time <= 0) continue
        val last = before
        if (
            if (last == null) known
            else
                row.item.day(view.zone) != last.day(view.zone) ||
                    row.item.time - last.time >= LONG_PAUSE
        )
            keys += row.key
        before = row.item
    }
    return keys
}

/** The first row that the person has not seen, unless one before it may be missing. */
private fun List<ConversationRow>.firstNew(view: ChatView): ConversationRow? {
    val seen = view.seen ?: return null
    if (view.older && (view.boundary ?: Long.MAX_VALUE) > seen + 1) return null
    return firstOrNull {
        val isCard = it.part == RowPart.SUGGESTED
        it.item.seq > seen && (it.isSentence || it.isNews || it.threads != null || isCard)
    }
}

/**
 * Puts the time above the rows in [timed], and a line above what is new. In the [whole]
 * conversation that may begin in the folded days.
 */
private fun List<ConversationRow>.withMarks(
    view: ChatView,
    timed: Set<String>,
    whole: List<ConversationRow>,
): List<ConversationRow> {
    val folds = firstOrNull()?.part == RowPart.EARLIER
    val firstOfAll = whole.firstNew(view)
    val folded = folds && firstOfAll != null && firstOfAll.item.seq <= first().item.seq
    val new = if (folded) first() else firstNew(view)
    return buildList {
        for (row in this@withMarks) {
            if (row.key in timed)
                add(
                    ConversationRow(
                        row.item.placeOnly(),
                        key = "time-${row.key}",
                        part = RowPart.TIME,
                    )
                )
            if (new != null && row.key == new.key)
                add(ConversationRow(row.item.placeOnly(), key = NEW_LINE, part = RowPart.NEW))
            add(row)
        }
    }
}
