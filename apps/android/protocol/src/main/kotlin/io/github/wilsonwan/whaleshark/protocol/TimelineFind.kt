package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val TIMELINE_FIND = "timeline-find"

data class TimelineHit(val item: String, val seq: Long, val rev: Long, val count: Int)

data class TimelineFindResult(val matches: List<TimelineHit>, val before: Long?)

internal fun readTimelineFind(f: Fields) =
    TimelineFindResult(
        f.list("matches", max = 50) {
            TimelineHit(
                it.text("item", ProtocolLimits.MAX_ITEM_ID_LENGTH),
                it.positive("seq"),
                it.positive("rev"),
                it.positive("count")
                    .also { n ->
                        if (n > Int.MAX_VALUE) invalid(it.at("count"), "expected occurrence count")
                    }
                    .toInt(),
            )
        },
        if ("before" in f.json) f.positive("before") else null,
    )

fun findTimeline(session: String, query: String, before: Long? = null) =
    SessionCall(
        SessionMethods.findTimeline,
        buildJsonObject {
            require(fitsArchiveQuery(query) && archiveQuery(query) != null)
            put("session", entityId(session))
            put("query", query)
            if (before != null) {
                require(before in 1..MAX_SAFE_INTEGER)
                put("before", before)
            }
        },
    )

fun occurrences(text: String, query: String): Sequence<Int> =
    if (archiveQuery(query) == null) emptySequence()
    else Regex(Regex.escape(query), RegexOption.IGNORE_CASE).findAll(text).map { it.range.first }

private val fence = Regex("""^ {0,3}(\x60{3,}|~{3,})""")
private val quote = Regex("""^ {0,3}>[ \t]?""")
private val listMarker = Regex("""^ {0,3}(?:[-*+]|\d+[.)])\s+""")
private val heading = Regex("""^ {0,3}#{1,6}\s+""")
private val block = Regex("""^(?: {4}|\t| {0,3}(?:\||[-=_*]{3,}$))""")
private val inlineMarkup =
    Regex(
        """(\x60+)(.+?)\1|!?\[([^\]\n]*)\]\([^)\n]*\)|\\([\\\x60*_\[\]{}()#+.!-])|(\*\*|~~|\*)(\S(?:.*?\S)?)\5|(?<![\p{L}\p{N}_])(__?)(\S(?:.*?\S)?)\7(?![\p{L}\p{N}_])"""
    )

private fun inlineText(line: String, depth: Int = 0): String =
    inlineMarkup.replace(line) {
        val group = it.groups
        val literal = group[2]?.value ?: group[4]?.value
        val inner = group[3]?.value ?: group[6]?.value ?: group[8]?.value.orEmpty()
        literal ?: if (depth >= 4) inner else inlineText(inner, depth + 1)
    }

private fun displayed(text: String): String {
    var end = ""
    var quoted = false
    var itemIndent = ""
    val lines = mutableListOf<String>()
    val paragraph = mutableListOf<String>()
    fun flush() {
        if (paragraph.isEmpty()) return
        lines.add(inlineText(paragraph.joinToString(" ")))
        paragraph.clear()
    }
    for (raw in text.lineSequence()) {
        var line = if (end.isNotEmpty() && !quoted) raw else raw.replaceFirst(quote, "")
        val inQuote = line != raw
        if (inQuote != quoted) {
            flush()
            quoted = inQuote
            itemIndent = ""
            end = ""
        }
        if (end.isNotEmpty()) {
            if (line.trimStart().startsWith(end)) end = ""
            lines.add(if (end.isEmpty()) "" else line)
            continue
        }
        val marker = listMarker.find(line)
        if (marker != null) {
            flush()
            itemIndent = " ".repeat(marker.value.length)
            line = line.drop(marker.value.length)
        } else if (itemIndent.isNotEmpty() && line.startsWith(itemIndent))
            line = line.drop(itemIndent.length)
        else if (line.isBlank()) itemIndent = ""
        val start = fence.find(line)
        val body = line.replaceFirst(heading, "")
        if (start != null || body != line || line.isBlank() || block.containsMatchIn(line)) {
            flush()
            end = start?.groupValues?.get(1).orEmpty()
            lines.add(if (end.isEmpty()) inlineText(body) else "")
        } else {
            val hard = line.endsWith("  ") || line.endsWith("\\")
            paragraph.add(if (hard) line.trimStart() else line.trim())
            if (hard) flush()
        }
    }
    flush()
    return lines.joinToString("\n")
}

fun timelineWords(item: TimelineItem): List<String> =
    when (val part = item.content) {
        is ItemContent.User ->
            if (part.automatic != null || part.news != null) emptyList() else listOf(part.text)
        is ItemContent.Agent -> listOf(displayed(part.text))
        is ItemContent.Thinking -> listOf(displayed(part.text))
        is ItemContent.Notice -> listOf(part.text)
        is ItemContent.Request ->
            (part.details as? RequestDetails.Questions)?.questions.orEmpty().flatMapIndexed { i, q
                ->
                val answer = part.answers?.getOrNull(i)
                listOfNotNull(q.header, displayed(q.text)) +
                    answer?.chosen.orEmpty() +
                    listOfNotNull(answer?.written)
            }
        is ItemContent.ToolRun -> toolWords(part.tool)
        else -> emptyList()
    }

private val ToolOutput.visible
    get() = output?.let { toolOutputText(it).text }

private fun toolWords(tool: Tool): List<String> =
    when (tool) {
        is Tool.Command -> listOfNotNull(tool.command, tool.output.visible)
        is Tool.Search -> listOfNotNull(tool.query, tool.path, tool.output.visible)
        is Tool.Read -> listOf(tool.path)
        is Tool.Fetch -> listOfNotNull(tool.url, tool.output.visible)
        is Tool.Edit ->
            tool.changes.flatMap { change ->
                listOfNotNull(change.oldPath, change.path) +
                    change.hunks.orEmpty().map { h -> h.lines.joinToString("\n") { it.text } }
            }
        is Tool.Other -> {
            val output = tool.output.visible
            val summary =
                tool.summary?.takeUnless { words ->
                    listOfNotNull(tool.input, output, tool.name).any { words in it }
                }
            listOfNotNull(tool.name, summary, tool.input, output)
        }
    }
