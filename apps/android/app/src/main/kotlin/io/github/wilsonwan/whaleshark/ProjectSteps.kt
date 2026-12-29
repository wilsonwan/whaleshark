package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Whether the row is only what the agent thought and did, without an app of a tool. */
internal val ConversationRow.isOnlySteps
    get() = part == RowPart.STEPS && steps.none { it.content.appTool != null }

internal fun List<ConversationRow>.withoutSteps() = filterNot { it.isOnlySteps }

private val lostTools =
    mapOf(
        "mission_start_session" to "A thread could not be started.",
        "mission_follow_up" to "A message did not reach its thread.",
        "mission_suggest" to "Threads could not be suggested.",
        "mission_ask" to "A question for you could not be shown.",
        "mission_decide" to "A decision could not be written down.",
        "mission_remember" to "The memory of the project could not be changed.",
    )

private const val LOST_EDIT = "A file could not be changed."

private val toolName = Regex("(?:^|[^\\p{L}\\p{N}])(${lostTools.keys.joinToString("|")})$")

private class Matters(val whenLost: String, val goodAgainFor: Set<String>)

private val Tool.matters: Matters?
    get() =
        when (this) {
            is Tool.Edit ->
                Matters(
                    LOST_EDIT,
                    changes.mapTo(HashSet()) { "file:${it.path}" }.ifEmpty { setOf("file:") },
                )
            is Tool.Other ->
                toolName.find(name)?.groupValues?.get(1)?.let {
                    Matters(lostTools.getValue(it), setOf("tool:$it"))
                }
            else -> null
        }

private class Failure(val call: TimelineItem, val words: String)

private fun List<TimelineItem>.lastingFailures(): List<Failure> {
    val failures = mutableListOf<Failure>()
    val open = HashMap<String, MutableList<Failure>>()
    for (item in this) {
        val run = item.content as? ItemContent.ToolRun ?: continue
        val failed = run.status == ToolStatus.FAILED
        if (!failed && run.status != ToolStatus.DONE) continue
        val matters = run.tool.matters ?: continue
        val failure = Failure(item, matters.whenLost)
        if (failed) failures += failure
        for (about in matters.goodAgainFor) {
            val before = open.getOrPut(about, ::mutableListOf)
            if (failed) before += failure else before.removeLastOrNull()
        }
    }
    val left = open.values.flatten().toSet()
    return failures.filter { it in left }
}

private class Turn(var over: Boolean) {
    val items = mutableListOf<TimelineItem>()

    var endsBefore = Long.MAX_VALUE
}

private fun List<TimelineItem>.inTurns(lastIsOver: Boolean): List<Turn> {
    val turns = mutableListOf<Turn>()
    var turn: Turn? = null
    fun close(before: Long) {
        turn?.endsBefore = before
        turn?.over = true
        turn = null
    }
    for (item in this) {
        val content = item.content
        if (content.opensTurn) close(item.seq)
        if (content.endsTurn) {
            close(if (content is ItemContent.TurnEnd) item.seq + 1 else item.seq)
            continue
        }
        (turn ?: Turn(lastIsOver).also { turns += it }).also { turn = it }.items += item
    }
    return turns
}

private fun List<Failure>.row() =
    ConversationRow(
        last().call.placeOnly(),
        key = "failed-${first().call.id}",
        part = RowPart.FAILED,
        steps = map { it.call },
        words = map { it.words }.distinct().joinToString(" "),
    )

/**
 * Puts a line after each turn of the [items] that is over and in which something failed for good.
 * When news of several turns is one row, their lines stand after the last of these turns. Nothing
 * is missing between the items from the [boundary] on. The agent is [active] while it works or
 * waits, and with [newer] there are messages after the items.
 */
internal fun List<ConversationRow>.withFailures(
    items: List<TimelineItem>,
    boundary: Long?,
    active: Boolean,
    newer: Boolean,
): List<ConversationRow> {
    val turns = items.dropWhile { boundary != null && it.seq < boundary }.inTurns(!active && !newer)
    val folded = firstOrNull()?.takeIf { it.part == RowPart.EARLIER }?.item?.seq ?: -1
    val turnOf = HashMap<String, Turn>()
    for (turn in turns) for (item in turn.items) turnOf[item.id] = turn
    val lastOf = HashMap<Turn, Turn>()
    for (row in this) {
        if (row.part != RowPart.NEWS) continue
        val told = row.steps.mapNotNull { turnOf[it.id] }
        for (turn in told) lastOf[turn] = told.last()
    }
    val lines = HashMap<Int, MutableList<ConversationRow>>()
    for (turn in turns) {
        val failures = if (turn.over) turn.items.lastingFailures() else emptyList()
        val last = lastOf[turn] ?: turn
        if (failures.isEmpty() || last.items.last().seq <= folded) continue
        if (newer && last.endsBefore == Long.MAX_VALUE) continue
        val next = indexOfFirst { it.item.seq >= last.endsBefore }
        lines.getOrPut(if (next < 0) size else next, ::mutableListOf) += failures.row()
    }
    if (lines.isEmpty()) return this
    return buildList {
        for (index in 0..this@withFailures.size) {
            addAll(lines[index].orEmpty())
            this@withFailures.getOrNull(index)?.let(::add)
        }
    }
}

/** What failed for good in one turn, told in place of its hidden steps. */
@Composable
internal fun FailedLine(words: String, open: () -> Unit) =
    QuietLine(words, "failed-steps", hidden = false, lines = Int.MAX_VALUE, open = open)

/** The choice of whether the chats of projects show the steps of their coordinators. */
@Composable
internal fun ProjectStepsRow() {
    val phone = LocalPhoneSettings.current
    SheetRow(
        "Show the steps",
        "project-steps",
        toggles(phone.projectSteps, toggle = phone::projectSteps),
        height = menuRow,
        icon = {
            Icon(
                LineIcons.wrench,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        trailing = { Switch(phone.projectSteps, null) },
    )
}
