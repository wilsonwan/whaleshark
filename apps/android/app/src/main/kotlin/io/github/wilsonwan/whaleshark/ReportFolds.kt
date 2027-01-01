package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.AwaySession
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.protocol.subagentWord
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot

internal fun ItemContent.User.watchNumber(): Int? {
    if (automatic != "watch") return null
    val id = automaticId ?: return null
    if (id.length > 10) return null
    return id.toIntOrNull()?.takeIf { it > 0 && it.toString() == id }
}

private fun ItemContent.User.backgroundReport(): Boolean {
    if (
        !startsTurn ||
            turn == null ||
            continuesTurn ||
            forwarded != null ||
            news != null ||
            suggestion != null
    )
        return false
    if (automatic == "watch") return from == null && watchNumber() != null
    val sender = from ?: return false
    if (automatic != null || sender.isEmpty() || !text.startsWith("Subagent \"")) return false
    val away = AwaySession.ofSender(sender)
    val id = away?.session ?: sender
    val words =
        if (away == null) text
        else {
            val marker = "\" ($id) "
            val at = text.indexOf(marker)
            if (at < 0) return false
            val after = at + marker.length
            val rest = text.substring(after)
            if (!rest.startsWith("on ")) text
            else {
                val end = rest.substringBefore('\n').indexOf(" ended its turn: ")
                if (end <= 3 || rest.take(end).contains("is waiting for an answer")) return false
                text.take(after) + rest.drop(end + 1)
            }
        }
    return subagentWord(id, words)?.question == false
}

internal data class ReportFold(val first: TimelineItem, val before: Long, val keys: List<String>) {
    val count
        get() = keys.size

    fun covers(seq: Long) = seq >= first.seq && seq < before
}

private enum class AnswerSize {
    SHORT,
    LONG,
}

private fun List<TimelineItem>.answerSize(start: Int, end: Int): AnswerSize? {
    val text = StringBuilder()
    var answered = false
    for (index in start + 1 until end) {
        when (val body = this[index].content) {
            is ItemContent.Agent -> {
                if (body.streaming) return null
                text.append(body.text)
                answered = answered || body.text.isNotBlank()
            }
            is ItemContent.Thinking -> {
                if (body.streaming) return null
                answered = false
            }
            is ItemContent.ToolRun -> {
                if (body.status != ToolStatus.DONE || body.failed || body.appTool != null)
                    return null
                answered = false
            }
            else -> return null
        }
    }
    if (!answered) return null
    val words = text.toString().trim()
    return if (words.length <= 400 && words.codePointCount(0, words.length) <= 200) AnswerSize.SHORT
    else AnswerSize.LONG
}

internal fun TimelineSnapshot.reportFolds(unfinished: Boolean): List<ReportFold> = buildList {
    var previous: TimelineItem? = null
    var keys = mutableListOf<String>()
    var index = 0
    val boundary = pageBoundary ?: Long.MIN_VALUE
    while (index < items.size) {
        val start = index
        val item = items[index++]
        while (index < items.size && items[index].content !is ItemContent.User) index++
        val next = items.getOrNull(index)?.content as? ItemContent.User
        val ended =
            if (next == null) !unfinished && !detached && newerUntil == null
            else next.startsTurn && next.turn != null && !next.continuesTurn
        val size =
            if (
                ended &&
                    item.seq >= boundary &&
                    (item.content as? ItemContent.User)?.backgroundReport() == true
            )
                items.answerSize(start, index)
            else null
        if (size != null && previous != null) {
            val first = if (keys.isEmpty()) previous else last().first
            keys.add("reports-" + previous.id)
            val group = ReportFold(first, item.seq, keys)
            if (keys.size == 1) add(group) else set(lastIndex, group)
        } else if (keys.isNotEmpty()) keys = mutableListOf()
        previous = item.takeIf { size == AnswerSize.SHORT }
    }
}

internal fun List<ConversationRow>.withReports(
    folds: List<ReportFold>,
    opened: Set<String>,
    target: Long?,
): List<ConversationRow> {
    if (folds.isEmpty()) return this
    return buildList {
        var index = 0
        var button = false
        var open = false
        for (row in this@withReports) {
            val seq = row.item.seq
            while (index < folds.size && seq >= folds[index].before) {
                index++
                button = false
            }
            val fold = folds.getOrNull(index)
            if (fold != null && fold.covers(seq)) {
                if (!button) {
                    val key = fold.keys.firstOrNull { it in opened } ?: fold.keys.first()
                    open = key in opened || target != null && fold.covers(target)
                    val words =
                        if (fold.count == 1) "1 earlier report"
                        else fold.count.toString() + " earlier reports"
                    add(
                        ConversationRow(
                            fold.first,
                            key = key,
                            part = RowPart.REPORTS,
                            words = words,
                            opened = open,
                        )
                    )
                    button = true
                }
                if (!open) continue
            }
            add(row)
        }
    }
}
