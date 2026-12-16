package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val FEWEST_GROUPED = 4

internal val ConversationRow.finishedStep
    get() =
        when (val content = item.content) {
            is ItemContent.ToolRun -> content.status != ToolStatus.RUNNING
            is ItemContent.Thinking -> !content.streaming
            else -> false
        }

private fun stepsKey(id: String) = "steps-$id"

/** A group keeps the key of [previousKeys] when an older page extends it at its start. */
internal fun groupSteps(
    rows: List<ConversationRow>,
    previousKeys: Set<String> = emptySet(),
): List<ConversationRow> = buildList {
    var index = 0
    while (index < rows.size) {
        val start = index
        while (index < rows.size && rows[index].finishedStep) index++
        val steps = rows.subList(start, index)
        if (steps.count { it.item.content is ItemContent.ToolRun } < FEWEST_GROUPED) addAll(steps)
        else {
            val anchor = steps.firstOrNull { stepsKey(it.key) in previousKeys } ?: steps.first()
            add(
                ConversationRow(
                    anchor.item,
                    key = stepsKey(anchor.key),
                    steps = steps.map { ConversationRow(it.item, nested = true) },
                )
            )
        }
        if (index < rows.size) add(rows[index++])
    }
}

private val Tool.kind
    get() =
        when (this) {
            is Tool.Command -> 0
            is Tool.Edit -> 1
            is Tool.Read -> 2
            is Tool.Search -> 3
            is Tool.Fetch -> 4
            is Tool.Other -> 5
        }

private fun counted(tool: Tool, runs: List<Tool>): String {
    fun words(verb: String, one: String, many: String, count: Int = runs.size) =
        "$verb $count ${if (count == 1) one else many}"
    return when (tool) {
        is Tool.Command -> words("ran", "command", "commands")
        is Tool.Edit -> {
            val edits = runs.filterIsInstance<Tool.Edit>()
            val files = edits.flatMap { it.changes }.distinctBy { it.path }.size
            words("edited", "file", "files", files + edits.sumOf { it.changesOmitted }.toInt())
        }
        is Tool.Read ->
            words(
                "read",
                "file",
                "files",
                runs.filterIsInstance<Tool.Read>().distinctBy { it.path }.size,
            )
        is Tool.Search -> words("searched", "time", "times")
        is Tool.Fetch -> words("fetched", "page", "pages")
        is Tool.Other -> words("used", "other tool", "other tools")
    }
}

internal fun stepsLine(steps: List<ConversationRow>): ToolLine {
    val runs = steps.mapNotNull { it.item.content as? ItemContent.ToolRun }
    val title =
        runs
            .map { it.tool }
            .groupBy { it.kind }
            .toSortedMap()
            .values
            .joinToString(", ") { counted(it.first(), it) }
            .replaceFirstChar(Char::uppercase)
    val failed = runs.count { it.status == ToolStatus.FAILED }
    return ToolLine(title, "", if (failed > 0) "$failed failed" else "", problem = failed > 0)
}

internal val Tool.icon
    get() =
        when (this) {
            is Tool.Command -> LineIcons.terminal
            is Tool.Edit -> LineIcons.pencil
            is Tool.Read -> LineIcons.file
            is Tool.Search -> LineIcons.search
            is Tool.Fetch -> LineIcons.globe
            is Tool.Other -> LineIcons.wrench
        }
