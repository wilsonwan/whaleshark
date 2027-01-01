package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import java.text.NumberFormat
import java.util.Locale

internal fun duration(ms: Long): String {
    val seconds = ms / 1000
    return when {
        seconds < 10 -> "$seconds.${ms % 1000 / 100}s"
        seconds < 60 -> "${seconds}s"
        else -> "${seconds / 60}m ${(seconds % 60).toString().padStart(2, '0')}s"
    }
}

/** A step shows its own time from here on, in milliseconds. */
internal const val LONG_STEP = 10_000L

internal val FileChange.subject
    get() = subject(null)

private fun FileChange.subject(folder: String?): String {
    val now = pathInside(path, folder)
    return oldPath?.let { "${pathInside(it, folder)} → $now" } ?: now
}

/** What the tool is used on, with a path inside [folder] from there. */
internal fun Tool.subject(
    folder: String? = null,
    display: (String) -> String = { it },
): String =
    when (this) {
        is Tool.Command -> display(command)
        is Tool.Edit -> changes.singleOrNull()?.subject(folder) ?: "${changes.size} files"
        is Tool.Fetch -> display(url)
        is Tool.Read ->
            display(pathInside(path, folder)) +
                (lines?.let { " lines ${it.first}–${it.last}" } ?: "")
        is Tool.Search ->
            display(query) + (path?.let { " in ${display(pathInside(it, folder))}" } ?: "")
        is Tool.Other -> display(summary.orEmpty())
    }

internal const val WAITING = "waiting for you"

internal data class ToolLine(
    val title: String,
    val status: String,
    val end: String,
    val problem: Boolean = false,
    val endsWithPath: Boolean = false,
) {
    val name
        get() = listOf(title, status, end).filter(String::isNotEmpty).joinToString(", ")
}

/** The words of a step, which has not started while it [waits] for an answer. */
internal fun ItemContent.ToolRun.line(waits: Boolean = false, folder: String? = null): ToolLine {
    val ended = status == ToolStatus.DECLINED || status == ToolStatus.CANCELLED
    val statusWord = if (failed) ToolStatus.FAILED.word else status.word
    fun verb(running: String, past: String, wants: String) =
        when {
            waits -> "Wants to $wants"
            status == ToolStatus.RUNNING -> running
            ended -> statusWord.replaceFirstChar(Char::uppercase)
            else -> past
        }
    val word =
        when (val value = tool) {
            is Tool.Command -> verb("Running", "Ran", "run")
            is Tool.Edit ->
                when (value.changes.singleOrNull()?.change) {
                    ChangeKind.ADDED -> verb("Creating", "Created", "create")
                    ChangeKind.DELETED -> verb("Deleting", "Deleted", "delete")
                    ChangeKind.RENAMED -> verb("Renaming", "Renamed", "rename")
                    else -> verb("Editing", "Edited", "edit")
                }
            is Tool.Read -> verb("Reading", "Read", "read")
            is Tool.Search -> verb("Searching", "Searched", "search")
            is Tool.Fetch -> verb("Fetching", "Fetched", "fetch")
            is Tool.Other -> if (waits) "Wants to use ${value.name}" else value.name
        }
    val end = buildList {
        (tool as? Tool.Command)?.exitCode?.takeIf { it != 0L }?.let { add("Exit $it") }
        (tool as? Tool.Search)?.results?.let {
            add(
                when (it) {
                    0L -> "No results"
                    1L -> "1 result"
                    else -> "${NumberFormat.getIntegerInstance(Locale.UK).format(it)} results"
                }
            )
        }
        if (status != ToolStatus.RUNNING)
            duration?.takeIf { it >= LONG_STEP }?.let { add(elapsed(it)) }
    }
    val title =
        listOf(word, tool.subject(folder) { it.substringBefore('\n').removeSuffix("\r") })
            .filter(String::isNotEmpty)
            .joinToString(" ")
    return ToolLine(
        title,
        when {
            waits -> WAITING
            ended && tool !is Tool.Other -> ""
            else -> statusWord
        },
        end.joinToString(", "),
        failed,
        when (val used = tool) {
            is Tool.Read,
            is Tool.Edit -> true
            is Tool.Search -> used.path != null
            else -> false
        },
    )
}

internal typealias OutputLines = ToolOutputText

private const val END_OF_OUTPUT = 12

/** The last lines, where a command says what went wrong, or null when there are no more. */
internal fun OutputLines.end(): String? {
    val lines = text.lines()
    return if (lines.size <= END_OF_OUTPUT) null
    else lines.takeLast(END_OF_OUTPUT).joinToString("\n")
}

internal fun cleanOutput(raw: String): OutputLines = toolOutputText(raw, 2000)
