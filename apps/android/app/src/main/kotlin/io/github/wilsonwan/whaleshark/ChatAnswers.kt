package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot

/** What the coordinator [said] after the message of the person at [asked]. */
internal class ChatAnswer(
    val asked: Long,
    val said: List<TimelineItem>,
    /** The last sequence known to be finished, or -1 if a gap or a running turn cuts it off. */
    val finished: Long,
)

private val ItemContent.isWrittenByPerson
    get() = this is ItemContent.User && news == null && automatic == null && from == null

/**
 * A successful turn can end without an item, and the next can start before its first item arrives.
 */
internal class AnswerReader {
    private var rested = -1L

    fun read(snapshot: TimelineSnapshot, atRest: Boolean): List<ChatAnswer> {
        val answers = mutableListOf<ChatAnswer>()
        val boundary = snapshot.pageBoundary
        var asked: Long? = null
        val said = mutableListOf<TimelineItem>()
        var streaming = false
        fun close(finished: Long) {
            if (said.isNotEmpty())
                answers += ChatAnswer(checkNotNull(asked), said.toList(), finished)
            asked = null
            said.clear()
            streaming = false
        }
        var before = boundary
        for (item in snapshot.items) {
            val content = item.content
            if (boundary != null && item.seq >= boundary && before != null && before < boundary)
                close(-1)
            before = item.seq
            if (content.beginsTurn || content.endsTurn) close(Long.MAX_VALUE)
            if (content.isWrittenByPerson) asked = item.seq
            else if (asked != null && content is ItemContent.Agent) {
                streaming = content.streaming
                if (content.text.isNotBlank()) said += item
            }
        }
        if (!snapshot.detached && atRest && !streaming)
            rested = snapshot.items.lastOrNull()?.seq ?: -1
        close(if (snapshot.detached) -1 else rested)
        return answers
    }
}

/** The last message of the last answer that names the thread of the [card] since it came up. */
internal fun List<ChatAnswer>.lastFor(card: CardPlace): TimelineItem? {
    val link = "](thread:${card.thread ?: return null})"
    val told = if (card.open) null else card.told ?: return null
    return asReversed().firstNotNullOfOrNull { answer ->
        val until = told ?: answer.finished
        if (
            answer.said.any {
                it.seq <= until &&
                    it.time >= card.at &&
                    link in (it.content as ItemContent.Agent).text
            }
        )
            answer.said.last { it.seq <= until }
        else null
    }
}
