package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val ItemContent.isStep
    get() = this is ItemContent.ToolRun || this is ItemContent.Thinking

internal val ItemContent.runs
    get() =
        when (this) {
            is ItemContent.ToolRun -> status == ToolStatus.RUNNING
            is ItemContent.Thinking -> streaming
            else -> false
        }

private val Tool.kind
    get() = if (this is Tool.Other) "other" else this::class.simpleName

private fun counted(runs: List<Tool>): String {
    fun words(verb: String, one: String, many: String, count: Int = runs.size) =
        if (count == 1) "$verb $one" else "$verb $count $many"
    return when (runs.first()) {
        is Tool.Command -> words("ran", "a command", "commands")
        is Tool.Edit -> words("edited", "a file", "files", changedFiles(runs))
        is Tool.Read ->
            words(
                "read",
                "a file",
                "files",
                runs.filterIsInstance<Tool.Read>().distinctBy { it.path }.size,
            )
        is Tool.Search -> words("searched", "once", "times")
        is Tool.Fetch -> words("fetched", "a page", "pages")
        is Tool.Other -> {
            val name = runs.filterIsInstance<Tool.Other>().map { it.name }.distinct().singleOrNull()
            if (name == null) words("used", "a tool", "other tools")
            else "used ${name.oneLine()}" + if (runs.size == 1) "" else " ${runs.size} times"
        }
    }
}

private fun changedFiles(tools: List<Tool>): Int {
    val edits = tools.filterIsInstance<Tool.Edit>()
    val files = edits.flatMap { it.changes }.distinctBy { it.path }.size
    return files + edits.sumOf { it.changesOmitted }.toInt()
}

/** What a run of steps did, in the order in which it first did each kind. */
internal fun stepsLine(steps: List<TimelineItem>): ToolLine {
    val finished = steps.filterNot { it.content.runs }.ifEmpty { steps }
    val runs = finished.mapNotNull { it.content as? ItemContent.ToolRun }
    if (runs.isEmpty()) return ToolLine("Thought", "", "")
    val single = runs.singleOrNull()?.takeIf { it.status == ToolStatus.RUNNING }
    if (single != null) return ToolLine(single.line().title, "", "")
    val title =
        runs
            .map { it.tool }
            .groupBy { it.kind }
            .values
            .joinToString(", ", transform = ::counted)
            .replaceFirstChar(Char::uppercase)
    val failed = runs.count { it.status == ToolStatus.FAILED }
    return ToolLine(title, "", if (failed > 0) "$failed failed" else "", problem = failed > 0)
}

/** What a turn changed. The line counts are null when some lines were left out. */
internal data class ChangedFiles(val files: Int, val lines: LineCounts?) {
    val title
        get() = if (files == 1) "1 file changed" else "$files files changed"
}

internal val TimelineItem.edit
    get() =
        (content as? ItemContent.ToolRun)?.takeIf { it.status == ToolStatus.DONE }?.tool
            as? Tool.Edit

internal fun changedFiles(edits: List<TimelineItem>): ChangedFiles {
    val tools = edits.mapNotNull { it.edit }
    val changes = tools.flatMap { it.changes }
    val whole =
        tools.all { it.changesOmitted == 0L } &&
            changes.all { it.hunks != null && !it.binary && it.linesOmitted == 0L }
    fun count(kind: LineKind) = changes.sumOf { change ->
        change.hunks.orEmpty().sumOf { hunk -> hunk.lines.count { it.kind == kind } }
    }
    return ChangedFiles(
        changedFiles(tools),
        if (whole) LineCounts(count(LineKind.ADDED).toLong(), count(LineKind.REMOVED).toLong())
        else null,
    )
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

/** What the agent does now, and since when. */
internal class Working(val words: String, val since: Long)

internal fun working(items: List<TimelineItem>): Working? {
    val last = items.lastOrNull() ?: return null
    val turn = items.takeLastWhile {
        it.content !is ItemContent.User && it.content !is ItemContent.TurnEnd
    }
    val asked = items.getOrNull(items.size - turn.size - 1) ?: turn.firstOrNull() ?: last
    val step = turn.lastOrNull { it.content.runs }?.content
    val words =
        when {
            step is ItemContent.ToolRun -> step.line().title
            step is ItemContent.Thinking -> "Thinking"
            (last.content as? ItemContent.Agent)?.streaming == true -> "Writing"
            else -> "Working"
        }
    return Working(words, asked.time)
}
