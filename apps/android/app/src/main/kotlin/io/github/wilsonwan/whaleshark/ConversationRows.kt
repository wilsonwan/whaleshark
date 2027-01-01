package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import io.github.wilsonwan.whaleshark.protocol.*
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

internal enum class RowPart {
    ITEM,
    STEPS,
    TOGETHER,
    SUBAGENTS,
    CHANGES,
    LINKS,
    DAY,
    TIME,
    MODEL,
    NEW,
    NEWS,
    THREADS,
    EARLIER,
    REPORTS,
    CARD,
    SUGGESTED,
    MADE,
    FAILED,
}

/**
 * One line of the conversation. An unchanged row equals the one built from the snapshot before, so
 * that a new word redraws only the row it belongs to. The [steps] are those of a run of steps, the
 * edits that changed files, the requests that were asked as one, the subagents started one after
 * the other, the news a coordinator got, or the calls that failed for good. Those in [waiting] wait
 * for an answer. The [pulls] are those the agent linked in one turn. The [words] are those of the
 * folded days, or of the line that stands for what the coordinator told a thread, or of the one
 * about what failed. The threads of [lines] hang below a sentence, or are those that a line above
 * one names. The ones [above] a sentence have no row yet.
 */
@Immutable
internal data class ConversationRow(
    val item: TimelineItem,
    val markdown: MarkdownSource? = null,
    val key: String = item.id,
    val part: RowPart = RowPart.ITEM,
    val steps: List<TimelineItem> = emptyList(),
    val waiting: Set<String> = emptySet(),
    val stepMode: ReaderMode = ReaderMode.BALANCED,
    /** Whether the activity line opens these steps. */
    val live: Boolean = false,
    val reviewTurn: Long? = null,
    val pulls: List<PullLink> = emptyList(),
    val words: String = "",
    val lines: List<ThreadLine> = emptyList(),
    val above: List<ThreadLine> = emptyList(),
    /** Whether the person opened what stands behind the row. */
    val opened: Boolean = false,
    /**
     * Whether the row touches the sentence, or for a card the thread, that it is about. A card of
     * suggestions stands below its sentence.
     */
    val leads: Boolean = false,
    /** When the person wrote last, on the first row with a thread that was started since. */
    val startedAfter: Long? = null,
    /** Where the card stands, independently of whether it is open. */
    val stand: CardStand? = null,
    /** What waits for the person at this place, or waited. */
    val card: CardPlace? = null,
    /** The files that the threads made which the message above tells of. */
    val made: MadeFiles? = null,
    /** For a card of suggestions, what the page knows of the cards after it. */
    val later: LaterCards? = null,
)

internal val ConversationRow.isAnswer
    get() = part == RowPart.ITEM && item.content is ItemContent.Agent

internal fun ConversationRow.holds(id: String) =
    item.id == id ||
        steps.any { it.id == id } ||
        markdown?.revisions.orEmpty().any { (part) -> part == id }

/** Where the item stands in the conversation, or what comes last before it. -1 without either. */
internal fun List<ConversationRow>.indexOf(id: String, seq: Long): Int {
    val written = indexOfFirst { row ->
        row.part in writtenParts && row.holds(id) || row.lines.any { it.item == id }
    }
    if (written >= 0) return written
    return indexOfLast {
        it.item.seq <= seq && it.part !in addedParts && it.part != RowPart.NEW && !it.isMovedCard
    }
}

/** What is no part of the conversation itself. */
private val addedParts = setOf(RowPart.CARD, RowPart.MADE, RowPart.FAILED, RowPart.MODEL)

internal val writtenParts = setOf(RowPart.ITEM, RowPart.STEPS, RowPart.TOGETHER, RowPart.SUGGESTED)

private fun stepsKey(id: String) = "steps-$id"

private fun subagentsKey(id: String) = "subagents-$id"

private fun LocalDate.key() = "day-$this"

internal fun TimelineItem.day(zone: ZoneId): LocalDate =
    Instant.ofEpochMilli(time).atZone(zone).toLocalDate()

/** Joins what belongs together. A joined row keeps the key it had in [previousKeys]. */
internal fun conversationRows(
    all: List<TimelineItem>,
    previousKeys: Set<String> = emptySet(),
    mode: ReaderMode = ReaderMode.BALANCED,
    boundary: Long? = null,
): List<ConversationRow> = buildList {
    val waiting = waitingSteps(all)
    val together = all.closedTogether().associateBy { it.last().id }
    val joined = together.values.flatMapTo(HashSet()) { group -> group.dropLast(1).map { it.id } }
    val items = if (joined.isEmpty()) all else all.filter { it.id !in joined }
    var index = 0
    fun following(joins: (ItemContent) -> Boolean): List<TimelineItem> {
        val start = index
        while (index < items.size && joins(items[index].content)) {
            if (boundary != null && items[start].seq < boundary && items[index].seq >= boundary)
                break
            index++
        }
        return items.subList(start, index).toList()
    }
    while (index < items.size) {
        val item = items[index]
        val body = item.content
        when {
            body is ItemContent.Agent -> {
                val parts = following {
                    it is ItemContent.Agent && it.author == body.author && it.model == body.model
                }
                val anchor = parts.firstOrNull { it.id in previousKeys } ?: item
                val text =
                    if (parts.size == 1) body.text
                    else parts.joinToString("") { (it.content as ItemContent.Agent).text }
                add(
                    ConversationRow(
                        anchor,
                        MarkdownSource(
                            anchor.id,
                            parts.map { it.id to it.rev },
                            text,
                            (parts.last().content as ItemContent.Agent).streaming,
                            ends =
                                if (parts.size == 1) emptyList()
                                else
                                    parts
                                        .runningFold(0) { end, part ->
                                            end + (part.content as ItemContent.Agent).text.length
                                        }
                                        .drop(1),
                        ),
                    )
                )
            }
            body.isStep -> {
                val steps =
                    if (mode == ReaderMode.FULL || body.appTool != null) listOf(items[index++])
                    else following { it.isStep && it.appTool == null }
                val anchor = steps.firstOrNull { stepsKey(it.id) in previousKeys } ?: item
                add(
                    ConversationRow(
                        anchor,
                        key = stepsKey(anchor.id),
                        part = RowPart.STEPS,
                        steps = steps,
                        waiting = steps.map { it.id }.filterTo(HashSet()) { it in waiting },
                        stepMode = mode,
                    )
                )
            }
            body is ItemContent.Subagent -> {
                val beside =
                    if (body.on != null) listOf(items[index++])
                    else following { it is ItemContent.Subagent && it.on == null }
                val anchor = beside.firstOrNull { subagentsKey(it.id) in previousKeys } ?: item
                add(
                    ConversationRow(
                        anchor,
                        key = subagentsKey(anchor.id),
                        part = RowPart.SUBAGENTS,
                        steps = beside,
                    )
                )
            }
            item.id in together -> {
                index++
                add(
                    ConversationRow(
                        item,
                        part = RowPart.TOGETHER,
                        steps = together.getValue(item.id),
                    )
                )
            }
            else -> {
                index++
                val markdown =
                    (body as? ItemContent.Notice)
                        ?.takeIf { it.rules == null }
                        ?.let {
                            MarkdownSource(item.id, listOf(item.id to item.rev), it.text, false)
                        }
                add(ConversationRow(item, markdown))
            }
        }
    }
}

/** Whether a turn starts here: at a message, or at the notice of a turn the agent began itself. */
internal val ItemContent.beginsTurn
    get() = this is ItemContent.User || this is ItemContent.Notice && startsTurn

/** Puts a line with the changed files after the last answer of each turn that changed some. */
internal fun List<ConversationRow>.withChanges(saved: Boolean = false): List<ConversationRow> =
    buildList {
        val turn = mutableListOf<ConversationRow>()
        fun close() {
            val start = turn.firstOrNull()?.item?.takeIf { saved && it.content.opensTurn }?.seq
            val edits =
                turn
                    .flatMap { it.steps }
                    .filter {
                        it.edit != null ||
                            start != null &&
                                (it.content as? ItemContent.ToolRun)?.tool is Tool.Command
                    }
            if (edits.isNotEmpty()) {
                val edited = turn.indexOfLast { row -> edits.last() in row.steps }
                val answer = turn.indexOfLast { it.item.content is ItemContent.Agent }
                turn.add(
                    if (answer > edited) answer + 1 else turn.size,
                    ConversationRow(
                        edits.first(),
                        key = "changes-${edits.first().id}",
                        part = RowPart.CHANGES,
                        reviewTurn = start,
                        steps = edits,
                    ),
                )
            }
            addAll(turn)
            turn.clear()
        }
        for (row in this@withChanges) {
            val content = row.item.content
            val starts = if (saved) content.opensTurn else content.beginsTurn
            if (starts) close()
            turn += row
        }
        close()
    }

internal fun List<ConversationRow>.itemForDay(index: Int): TimelineItem {
    val row = this[index]
    if (row.part != RowPart.STEPS || row.stepMode != ReaderMode.MINIMAL) return row.item
    return getOrNull(index + 1)?.takeIf { it.isAnswer }?.item ?: row.steps.last()
}

/** Puts a date between two days, and at the [start] unless the conversation began on [today]. */
internal fun List<ConversationRow>.withDays(
    start: Boolean,
    zone: ZoneId,
    today: LocalDate,
): List<ConversationRow> = buildList {
    var before = if (start) today else null
    for ((index, row) in this@withDays.withIndex()) {
        val item = this@withDays.itemForDay(index)
        val day = item.day(zone)
        if (item.time > 0 && day != before && row.part != RowPart.CHANGES) {
            if (before != null && none { it.key == day.key() })
                add(ConversationRow(item, key = day.key(), part = RowPart.DAY))
            before = day
        }
        add(row)
    }
}

/**
 * The rows to show now. A [connected] page asks an open request in place of the message box. While
 * the agent [works], its last line says what it does, and the turn has no end yet.
 */
internal fun List<ConversationRow>.shown(
    connected: Boolean,
    works: Boolean,
    stepId: String? = null,
): List<ConversationRow> {
    val turn = if (works) indexOfLast { it.item.content.beginsTurn } else size
    val rows = filterIndexed { index, row ->
        val request = row.item.content as? ItemContent.Request
        val asked = connected && row.part == RowPart.ITEM && request?.outcome == RequestOutcome.OPEN
        !asked && (row.part != RowPart.CHANGES || index <= turn)
    }
    if (!works) return rows
    val active =
        if (stepId == null) rows.lastOrNull()
        else rows.lastOrNull { it.part == RowPart.STEPS && it.holds(stepId) }
    return if (
        active?.part == RowPart.STEPS &&
            active.stepMode == ReaderMode.BALANCED &&
            active.waiting.isEmpty() &&
            active.steps.all { it.content.runs }
    )
        rows - active
    else rows
}

/** The words of [PullLink.linkedBy] for what the agent brought in, not the person or a stack. */
private val agentLinks = setOf("tool", "created", "published", "branch")

/**
 * Puts one card with the [pulls] that the agent linked in a turn after what it did last before
 * that. A pull request from before the first row has no card.
 */
internal fun List<ConversationRow>.withLinks(pulls: List<PullLink>): List<ConversationRow> {
    val brought = pulls.filter { it.linkedBy in agentLinks }
    if (brought.isEmpty() || isEmpty()) return this
    val turns = indices.filter { index ->
        index == 0 || this[index].part == RowPart.ITEM && this[index].item.content.beginsTurn
    }
    val cards =
        brought
            .groupBy { pull -> turns.lastOrNull { this[it].item.time <= pull.linkedAt } }
            .mapNotNull { (turn, linked) ->
                if (turn == null) return@mapNotNull null
                val end = turns.firstOrNull { it > turn } ?: size
                val time = linked.maxOf { it.linkedAt }
                val place = (turn until end).last { this[it].began <= time || it == turn }
                val card =
                    ConversationRow(
                        this[turn].item,
                        key = "links-${this[turn].item.id}",
                        part = RowPart.LINKS,
                        pulls = linked.sortedWith(compareBy({ it.linkedAt }, { it.number })),
                    )
                place to card
            }
            .toMap()
    return flatMapIndexed { index, row -> listOfNotNull(row, cards[index]) }
}

/** When the last thing in the row began. A line of changed files closes its turn. */
private val ConversationRow.began
    get() =
        when (part) {
            RowPart.CHANGES -> Long.MAX_VALUE
            RowPart.STEPS,
            RowPart.SUBAGENTS -> steps.last().time
            else -> item.time
        }
