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

private val progressLine =
    Regex("""[a-z]+ing (?:an?|the|this|that|our|your) [^.!?\r\n]+""", RegexOption.IGNORE_CASE)
private val questionEnd = Regex("[?？؟]$")

private fun TimelineSnapshot.followsProgress(index: Int, message: ItemContent.User): Boolean {
    val before = items.getOrNull(index - 2) ?: return false
    val update = items[index - 1].content as? ItemContent.Agent ?: return false
    val after = items.getOrNull(index + 1) ?: return false
    return before.seq >= (pageBoundary ?: 0L) &&
        before.content.isStep &&
        after.content.isStep &&
        progressLine.matches(update.text.trim()) &&
        !questionEnd.containsMatchIn(message.text.trimEnd())
}

private fun TimelineSnapshot.importedQuestions(created: Long?): Set<Long> {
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
        return emptySet()
    return buildSet {
        for ((index, item) in items.withIndex()) {
            if (first != null && item.seq >= first.seq) break
            val message = item.content as? ItemContent.User ?: continue
            if (!followsProgress(index, message)) add(item.seq)
        }
    }
}

internal fun TimelineItem.splitsMinimalTurn(questions: Set<Long>) =
    content.opensTurn || content.endsTurn || content is ItemContent.User && seq in questions

private fun List<ConversationRow>.minimalTurns(
    previousKeys: Set<String>,
    boundary: Long?,
    questions: Set<Long>,
): List<MinimalTurn> = buildList {
    val rows = this@minimalTurns
    var start = 0
    for (index in 1 until rows.size) {
        val row = rows[index]
        val gap =
            boundary != null && rows[index - 1].item.seq < boundary && row.item.seq >= boundary
        if (gap || row.item.splitsMinimalTurn(questions)) {
            add(MinimalTurn(rows.subList(start, index), previousKeys))
            start = index
        }
    }
    if (start < rows.size) add(MinimalTurn(rows.subList(start, rows.size), previousKeys))
}

private const val UPDATE_LENGTH = 200

private fun List<TimelineItem>.latestUpdate(boundary: Long?, questions: Set<Long>): String? {
    for (item in asReversed()) {
        if (boundary != null && item.seq < boundary) break
        val content = item.content
        if (item.splitsMinimalTurn(questions)) break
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
) {
    private val boundary = snapshot.pageBoundary.takeIf { mode == ReaderMode.MINIMAL }
    private val questions: Set<Long> =
        when {
            mode != ReaderMode.MINIMAL -> emptySet()
            side ->
                snapshot.items.mapNotNullTo(HashSet()) {
                    if (it.content is ItemContent.User) it.seq else null
                }
            else -> snapshot.importedQuestions(created)
        }
    private val base = conversationRows(snapshot.items, previousKeys, mode, boundary)
    private val turns =
        if (mode == ReaderMode.MINIMAL) base.minimalTurns(previousKeys, boundary, questions)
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
    val working = working(recent, mode = mode, questions = questions)
    val update = if (turns != null) recent.latestUpdate(boundary, questions) else null
    val steps =
        when {
            turns != null -> {
                val current =
                    snapshot.liveTurn?.let {
                        conversationRows(it, mode = mode)
                            .minimalTurns(previousKeys, null, questions)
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
