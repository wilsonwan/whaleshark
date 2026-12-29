package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val ItemContent.appTool: Tool.Other?
    get() =
        ((this as? ItemContent.ToolRun)?.tool as? Tool.Other)?.takeIf { it.app != null && !runs }

internal val ItemContent.isStep
    get() = this is ItemContent.ToolRun || this is ItemContent.Thinking

/** Whether it went wrong by itself, as also a command does that ends with a code other than 0. */
internal val ItemContent.ToolRun.failed
    get() =
        status == ToolStatus.FAILED ||
            status == ToolStatus.DONE && ((tool as? Tool.Command)?.exitCode ?: 0L) != 0L

internal val ToolStatus.word
    get() = if (this == ToolStatus.CANCELLED) "stopped" else name.lowercase()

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

private fun counted(count: Int, status: String) =
    if (count == 1) "1 step $status" else "$count steps $status"

private fun newest(
    runs: List<ItemContent.ToolRun>,
    waits: Boolean,
    folder: String?,
): ToolLine? {
    val last = runs.lastOrNull()?.line(waits, folder) ?: return null
    return if (runs.size == 1) last
    else last.copy(title = "${last.title} and ${runs.size - 1} more", endsWithPath = false)
}

/**
 * What a run of steps did, in the order in which it first did each kind, then what those in
 * [waiting] want to do. What still runs is said only when there is nothing else. A failed command
 * counts among those that ran, and other failed steps only as failed.
 */
internal fun stepsLine(
    steps: List<TimelineItem>,
    waiting: Set<String> = emptySet(),
    folder: String? = null,
): ToolLine {
    val (waits, others) =
        steps
            .filter { it.content is ItemContent.ToolRun }
            .partition { it.id in waiting }
            .let { (waits, others) -> waits.runs() to others.runs() }
    val byStatus = others.groupBy { if (it.failed) ToolStatus.FAILED else it.status }
    val failures = byStatus[ToolStatus.FAILED].orEmpty()
    val told = others.filter {
        it.status == ToolStatus.DONE || it.status == ToolStatus.FAILED && it.tool is Tool.Command
    }
    val wanted = newest(waits, waits = true, folder)
    val said = buildList {
        told.map { it.tool }.groupBy { it.kind }.values.mapTo(this, ::counted)
        for (status in listOf(ToolStatus.DECLINED, ToolStatus.CANCELLED)) byStatus[status]?.let {
            add(counted(it.size, status.word))
        }
        if (wanted != null) add(wanted.title.replaceFirstChar(Char::lowercase))
    }
    val failed =
        when {
            failures.isEmpty() -> null
            said.isEmpty() -> counted(failures.size, "failed")
            else -> "${failures.size} failed"
        }
    val running =
        if (said.isEmpty() && failed == null)
            newest(byStatus[ToolStatus.RUNNING].orEmpty(), waits = false, folder)
        else null
    val title = said.joinToString(", ").ifEmpty { failed ?: running?.title ?: "Thought" }
    return ToolLine(
        title.replaceFirstChar(Char::uppercase),
        "",
        failed.orEmpty().takeIf { said.isNotEmpty() }.orEmpty(),
        problem = failed != null,
        endsWithPath = (if (said.size == 1) wanted else running)?.endsWithPath == true,
    )
}

private fun List<TimelineItem>.runs() = map { it.content as ItemContent.ToolRun }

/** Such as "1 line added, 2 removed", or null when no line changed. */
internal fun LineCounts.words(): String? {
    val first = if (added > 0) added else removed
    return said()?.replaceFirst(" ", if (first == 1L) " line " else " lines ")
}

private fun Long.said(what: String) = if (this > 0) "$this $what" else null

/** Such as "1 added, 2 removed", or null when no line changed. */
internal fun LineCounts.said(between: String = ", ") =
    listOfNotNull(added.said("added"), removed.said("removed"))
        .takeIf { it.isNotEmpty() }
        ?.joinToString(between)

/** What a turn changed. The line counts are null when some lines were left out. */
internal data class ChangedFiles(val files: Int, val lines: LineCounts?) {
    val title
        get() = if (files == 1) "1 file changed" else "$files files changed"
}

internal val TimelineItem.edit
    get() =
        (content as? ItemContent.ToolRun)?.takeIf { it.status == ToolStatus.DONE }?.tool
            as? Tool.Edit

internal fun changedLines(edit: Tool.Edit) = changedFilesOf(listOf(edit)).lines

internal fun changedFiles(edits: List<TimelineItem>) = changedFilesOf(edits.mapNotNull { it.edit })

private fun changedFilesOf(tools: List<Tool.Edit>): ChangedFiles {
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

/** When it started, moved on by the time it waited for the person. */
internal val TimelineItem.workingSince: Long
    get() = time + ((content as? ItemContent.ToolRun)?.waited ?: 0)

/** What the agent does now. [since] is when the turn started, and [stepSince] when the step did. */
internal class Working(
    val words: String,
    val since: Long,
    val stepSince: Long? = null,
    val step: ItemContent.ToolRun? = null,
    val stepId: String? = null,
    val endsWithPath: Boolean = false,
    val compact: Boolean = false,
)

internal fun Working?.line(
    mode: ReaderMode,
    update: String?,
    folder: String?,
    since: Long,
): Working {
    if (mode == ReaderMode.MINIMAL)
        return Working(
            if (update == null) "Working" else "Working · $update",
            since,
            compact = true,
        )
    val current = this?.step?.line(folder = folder)
    return Working(
        current?.title ?: this?.words ?: "Working",
        since,
        this?.stepSince,
        endsWithPath = current?.endsWithPath == true,
    )
}

internal fun working(
    items: List<TimelineItem>,
    waiting: Set<String> = waitingSteps(items),
    mode: ReaderMode = ReaderMode.BALANCED,
    questions: Set<Long> = emptySet(),
): Working? {
    val last = items.lastOrNull() ?: return null
    val turn = items.takeLastWhile {
        if (mode == ReaderMode.MINIMAL) !it.splitsMinimalTurn(questions)
        else !it.content.beginsTurn && it.content !is ItemContent.TurnEnd
    }
    val asked = items.getOrNull(items.size - turn.size - 1) ?: turn.firstOrNull() ?: last
    val running = turn.lastOrNull { it.content.runs && it.id !in waiting }
    val step = running?.content
    val words =
        when {
            step is ItemContent.ToolRun -> step.line().title
            step is ItemContent.Thinking -> "Thinking"
            (last.content as? ItemContent.Agent)?.streaming == true -> "Writing"
            else -> "Working"
        }
    return Working(
        words,
        asked.time,
        running?.takeIf { step is ItemContent.ToolRun }?.workingSince,
        step as? ItemContent.ToolRun,
        running?.id,
    )
}
