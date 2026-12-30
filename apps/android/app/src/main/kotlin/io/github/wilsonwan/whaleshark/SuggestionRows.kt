package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionPart
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.protocol.TimelineItem

/** What the page knows of the cards after this one. */
@Immutable
internal data class LaterCards(
    /** The threads that a later card names too. */
    val taken: Set<String> = emptySet(),
    /** Whether messages after this card are missing, so that a later card may be among them. */
    val mayMiss: Boolean = false,
)

/** How a suggested thread stands, and so what can be done with it. */
internal enum class SuggestionStand(val words: String?) {
    /** A newer card has it. */
    TAKEN(null),
    STARTED("started"),
    STARTING("starting"),
    IN_LINE(STARTS_LATER.lowercase()),
    PUT_AWAY("put away"),
    RESOLVED("resolved"),
    FAILED("could not start"),
    SUGGESTED("suggested"),
    /** The project has no such thread any more. */
    GONE("no longer suggested"),
    UNKNOWN(null);

    val startable
        get() = this == SUGGESTED || this == FAILED
}

/**
 * How a suggestion stands, of which the directory says [now]. For one that the directory does not
 * hold, the project itself has its [part], or was [read] without one. The [card] is the item that
 * shows it, or null outside of a card.
 */
internal fun suggestionStand(
    now: EntityData.MissionThread?,
    starts: Boolean = false,
    part: MissionPart? = null,
    read: Boolean = false,
    thread: String = "",
    card: String? = null,
    later: LaterCards = LaterCards(),
    answer: MissionThreadState? = null,
): SuggestionStand {
    val newest = now?.suggestion?.card
    val taken = thread in later.taken || later.mayMiss && newest != null && newest != card
    val state = answer ?: now?.state
    return when {
        card != null && taken -> SuggestionStand.TAKEN
        now?.session != null || part?.session != null -> SuggestionStand.STARTED
        now?.on != null || part?.on != null -> SuggestionStand.STARTED
        starts -> SuggestionStand.STARTING
        state == MissionThreadState.QUEUED ->
            if (now?.suggestion.isStarting) SuggestionStand.STARTING else SuggestionStand.IN_LINE
        state == MissionThreadState.ARCHIVED -> SuggestionStand.PUT_AWAY
        state == MissionThreadState.RESOLVED -> SuggestionStand.RESOLVED
        state == MissionThreadState.SUGGESTED ->
            if (answer == null && now?.suggestion?.failed == true) SuggestionStand.FAILED
            else SuggestionStand.SUGGESTED
        answer != null -> SuggestionStand.STARTED
        now != null -> SuggestionStand.UNKNOWN
        part?.state == PartState.DONE -> SuggestionStand.RESOLVED
        part != null -> SuggestionStand.SUGGESTED
        read -> SuggestionStand.GONE
        else -> SuggestionStand.UNKNOWN
    }
}

/** The threads that the row suggests on a card. */
internal val ConversationRow.suggested: List<ThreadMention>
    get() =
        (item.content as? ItemContent.Threads)?.threads.orEmpty().takeIf {
            part == RowPart.SUGGESTED
        } ?: emptyList()

internal val ConversationRow.suggests
    get() = threads?.act == SUGGESTED_ACT

/** Whether it is a card that moved to its sentence, and so stands out of the order of its items. */
internal val ConversationRow.isMovedCard
    get() = part == RowPart.SUGGESTED && leads

internal fun ConversationRow.asCard(moved: Boolean) = copy(part = RowPart.SUGGESTED, leads = moved)

/** Tells each card what [all] rows of the page know of the ones after it. */
internal fun List<ConversationRow>.withLaterCards(
    all: List<ConversationRow>,
    view: ChatView,
    newer: Boolean,
): List<ConversationRow> {
    if (none { it.part == RowPart.SUGGESTED }) return this
    val later = HashMap<String, LaterCards>()
    val named = HashSet<String>()
    for (row in all.asReversed()) {
        if (!row.suggests) continue
        val threads = row.threads?.threads.orEmpty().map { it.id }
        val isBefore = view.older && view.boundary != null && row.item.seq < view.boundary
        later[row.item.id] =
            LaterCards(threads.filterTo(HashSet()) { it in named }, newer || isBefore)
        named += threads
    }
    return map { row ->
        if (row.part == RowPart.SUGGESTED) row.copy(later = later[row.item.id]) else row
    }
}

private fun SuggestionActs.expects(content: ItemContent) =
    content is ItemContent.Threads &&
        content.act == STARTED &&
        content.threads.all { startedHere(it.id) }

/**
 * Whether the items that came since only say that threads were started that the person started
 * here. Nothing that is read or pressed moves for them.
 */
internal fun SuggestionActs.expected(before: List<TimelineItem>, now: List<TimelineItem>): Boolean {
    val last = before.lastOrNull()?.seq ?: return false
    val new = now.takeLastWhile { it.seq > last }
    return new.isNotEmpty() && new.all { expects(it.content) }
}

/** How many of the last [rows] only say so. */
internal fun SuggestionActs.expectedAtEnd(rows: List<ConversationRow>) =
    rows.takeLastWhile { it.threads != null && expects(it.item.content) }.size
