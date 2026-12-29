package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot

internal val ConversationRow.failures
    get() = steps.filter { (it.content as? ItemContent.ToolRun)?.failed == true }

private fun turnKey(id: String) = "turn-steps-$id"

private class MinimalTurn(private val rows: List<ConversationRow>, previousKeys: Set<String>) {
    private val last = rows.lastOrNull {
        it.isSentence || it.part == RowPart.STEPS || it.item.content is ItemContent.User
    }
    val work = workOf(previousKeys)

    private fun workOf(previousKeys: Set<String>): ConversationRow? {
        val runs = rows.filter { it.part == RowPart.STEPS }
        val steps = runs.flatMap { it.steps }
        if (
            steps.all { step ->
                val content = step.content
                content is ItemContent.Thinking && content.text.isBlank()
            }
        )
            return null
        val anchor = steps.firstOrNull { turnKey(it.id) in previousKeys } ?: steps.first()
        return ConversationRow(
            anchor,
            key = turnKey(anchor.id),
            part = RowPart.STEPS,
            steps = steps,
            waiting = runs.flatMapTo(HashSet()) { it.waiting },
            stepMode = ReaderMode.MINIMAL,
        )
    }

    fun show(
        into: MutableList<ConversationRow>,
        active: Boolean,
        live: Boolean,
        revealed: String?,
    ) {
        val answer = last?.takeIf { !active && it.isSentence }
        val steps =
            if (!live) work
            else
                work
                    ?.takeIf { it.failures.isNotEmpty() || it.waiting.isNotEmpty() }
                    ?.copy(live = true)
        for (row in rows) {
            when {
                row === answer -> {
                    if (steps != null) into.add(steps)
                    into.add(row)
                }
                row.isAnswer -> if (revealed != null && row.holds(revealed)) into.add(row)
                row.part == RowPart.STEPS -> {
                    if (row.item.content.appTool != null) into.add(ConversationRow(row.item))
                }
                else -> into.add(row)
            }
        }
        if (answer == null && steps != null) into.add(steps)
    }
}

private fun TimelineSnapshot.markedTurnsFrom(created: Long?, previous: Long): Long {
    fun marked(item: TimelineItem) =
        item.content.opensTurn ||
            (older || detached) &&
                created != null &&
                item.content is ItemContent.User &&
                item.time >= created
    val first = items.firstOrNull(::marked) ?: liveTurn?.firstOrNull(::marked)
    if (
        created != null &&
            first != null &&
            first.time < created &&
            (first.content as? ItemContent.User)?.startsTurn == true
    )
        return 0L
    val from = first?.seq ?: Long.MAX_VALUE
    if (!older && previous >= from) return from
    val user = items.lastOrNull { it.content is ItemContent.User && it.seq < from } ?: return from
    if (user.seq == previous) return user.seq
    val start = pageBoundary ?: 0L
    if (
        older &&
            items.firstOrNull { it.content is ItemContent.User || it.content.endsTurn } === user &&
            items.any { it.seq >= start && it.seq < user.seq && it.content.isStep } &&
            items.any { it.seq > user.seq && it.seq < from && it.content.isStep }
    )
        return user.seq
    return from
}

internal fun TimelineItem.splitsMinimalTurn(markedFrom: Long) =
    content.opensTurn || content.endsTurn || content is ItemContent.User && seq < markedFrom

private fun List<ConversationRow>.minimalTurns(
    previousKeys: Set<String>,
    boundary: Long?,
    markedFrom: Long,
): List<MinimalTurn> = buildList {
    val rows = this@minimalTurns
    var start = 0
    for (index in 1 until rows.size) {
        val row = rows[index]
        val gap =
            boundary != null && rows[index - 1].item.seq < boundary && row.item.seq >= boundary
        if (gap || row.item.splitsMinimalTurn(markedFrom)) {
            add(MinimalTurn(rows.subList(start, index), previousKeys))
            start = index
        }
    }
    if (start < rows.size) add(MinimalTurn(rows.subList(start, rows.size), previousKeys))
}

private const val UPDATE_LENGTH = 200

private fun List<TimelineItem>.latestUpdate(boundary: Long?, markedFrom: Long): String? {
    for (item in asReversed()) {
        if (boundary != null && item.seq < boundary) break
        val content = item.content
        if (item.splitsMinimalTurn(markedFrom)) break
        if (content !is ItemContent.Agent || content.text.isBlank()) continue
        val text = content.text.trimStart()
        val preview =
            if (
                text.length > 2 * UPDATE_LENGTH ||
                    text.codePointCount(0, text.length) > UPDATE_LENGTH
            )
                text.substring(0, text.offsetByCodePoints(0, UPDATE_LENGTH)) + "…"
            else text
        return preview.oneLine().trimEnd()
    }
    return null
}

internal class ConversationPage(
    val snapshot: TimelineSnapshot,
    previousKeys: Set<String> = emptySet(),
    val mode: ReaderMode = ReaderMode.BALANCED,
    coordinator: Boolean = false,
    side: Boolean = false,
    created: Long? = null,
    previousMarkedFrom: Long = Long.MAX_VALUE,
) {
    private val boundary = snapshot.pageBoundary.takeIf { mode == ReaderMode.MINIMAL }
    val markedFrom =
        if (mode == ReaderMode.MINIMAL && !side)
            snapshot.markedTurnsFrom(created, previousMarkedFrom)
        else previousMarkedFrom
    private val base = conversationRows(snapshot.items, previousKeys, mode, boundary)
    private val turns =
        if (mode == ReaderMode.MINIMAL) base.minimalTurns(previousKeys, boundary, markedFrom)
        else null
    private val rows = if (turns != null || side) base else base.withChanges()
    val keys =
        buildSet<String> {
            val grouped =
                if (coordinator) base.withThreadLines(previousKeys, snapshot.pageBoundary) else base
            grouped.mapTo(this) { it.key }
            turns?.mapNotNullTo(this) { it.work?.key }
        }

    private val recent = snapshot.liveTurn ?: snapshot.items
    val working = working(recent, mode = mode, markedFrom = markedFrom)
    val update = if (turns != null) recent.latestUpdate(boundary, markedFrom) else null
    val steps =
        when {
            turns != null -> {
                val current =
                    snapshot.liveTurn?.let {
                        conversationRows(it, mode = mode)
                            .minimalTurns(previousKeys, null, markedFrom)
                    } ?: turns
                current.lastOrNull()?.work
            }
            side -> null
            else ->
                (snapshot.liveTurn?.let { conversationRows(it, mode = mode) } ?: rows).lastOrNull {
                    val id = working?.stepId
                    if (id != null) it.part == RowPart.STEPS && it.holds(id)
                    else
                        it.part != RowPart.CHANGES &&
                            (it.item.content as? ItemContent.Request)?.outcome !=
                                RequestOutcome.OPEN
                }
        }

    fun shown(
        connected: Boolean,
        works: Boolean,
        running: Boolean = works,
        revealed: String? = null,
    ): List<ConversationRow> {
        val reading =
            if (turns == null) rows
            else
                buildList {
                    for (turn in turns) {
                        val active = turn === turns.last() && running && !snapshot.detached
                        turn.show(this, active, active && works, revealed)
                    }
                }
        return reading.shown(connected, works, working?.stepId)
    }

    fun opened(key: String, shown: List<ConversationRow>): ConversationRow? {
        val run =
            steps?.takeIf { it.key == key }
                ?: turns?.firstOrNull { it.work?.key == key }?.work
                ?: rows.find { it.key == key }
        val joined = shown.find { it.key == key }
        return listOfNotNull(run, joined).maxByOrNull { it.steps.size }
    }
}
