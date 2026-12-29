package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem

/** What the coordinator [said] after the message of the person at [asked]. */
internal class ChatAnswer(
    val asked: Long,
    val said: List<TimelineItem>,
    /** Whether nothing more comes. It is not known for one that a gap cuts off. */
    val finished: Boolean,
)

private val ItemContent.isWrittenByPerson
    get() = this is ItemContent.User && news == null && automatic == null && from == null

/**
 * The answers among the items. Those before the [boundary] are not next to those after it. The last
 * one is finished only when the coordinator is [atRest], unless something among them ends it.
 */
internal fun List<TimelineItem>.answers(boundary: Long?, atRest: Boolean): List<ChatAnswer> {
    val answers = mutableListOf<ChatAnswer>()
    var asked: Long? = null
    val said = mutableListOf<TimelineItem>()
    fun close(finished: Boolean) {
        asked?.let { answers += ChatAnswer(it, said.toList(), finished) }
        asked = null
        said.clear()
    }
    var before: Long? = null
    for (item in this) {
        val content = item.content
        val afterGap =
            boundary != null && item.seq >= boundary && before.let { it != null && it < boundary }
        if (afterGap) close(finished = false)
        if (content.beginsTurn || content.endsTurn) close(finished = true)
        if (content.isWrittenByPerson) asked = item.seq
        else if (content is ItemContent.Agent && content.text.isNotBlank()) said += item
        before = item.seq
    }
    close(atRest && (said.lastOrNull()?.content as? ItemContent.Agent)?.streaming != true)
    return answers
}

/** The last message of the last answer that names the thread of the [card] since it came up. */
internal fun List<ChatAnswer>.lastFor(card: CardPlace): TimelineItem? {
    val link = "](thread:${card.thread ?: return null})"
    val until = if (card.open) Long.MAX_VALUE else card.told ?: return null
    fun names(item: TimelineItem) =
        item.time >= card.at && link in (item.content as ItemContent.Agent).text
    return asReversed().firstNotNullOfOrNull { answer ->
        if (card.open && !answer.finished) null
        else answer.said.filter { it.seq <= until }.takeIf { it.any(::names) }?.last()
    }
}
