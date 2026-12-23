package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The feature of a client that takes the grown items of a `timeline.changed` event. */
const val GROWN_ITEMS = "grown-items"

/**
 * A new version of an item, whole but for its growing text: that holds only what was added to the
 * version with the `rev` [after], once its first [dropped] UTF-16 units are gone. [length] is that
 * of the whole new text.
 */
data class GrownItem(val item: TimelineItem, val after: Long, val dropped: Long, val length: Long)

internal fun readGrownItem(f: Fields) =
    GrownItem(readItem(f.fields("item")), f.count("after"), f.count("dropped"), f.count("length"))

private val Tool.output
    get() =
        when (this) {
            is Tool.Command -> output
            is Tool.Search -> output
            is Tool.Fetch -> output
            is Tool.Other -> output
            is Tool.Edit,
            is Tool.Read -> null
        }

private fun Tool.withOutput(text: String): Tool {
    val whole = output?.copy(output = text) ?: return this
    return when (this) {
        is Tool.Command -> copy(output = whole)
        is Tool.Search -> copy(output = whole)
        is Tool.Fetch -> copy(output = whole)
        is Tool.Other -> copy(output = whole)
        is Tool.Edit,
        is Tool.Read -> this
    }
}

private val ItemContent.growingText
    get() =
        when (this) {
            is ItemContent.Agent -> text
            is ItemContent.Thinking -> text
            is ItemContent.ToolRun -> tool.output?.output
            else -> null
        }

private fun ItemContent.withText(text: String) =
    when (this) {
        is ItemContent.Agent -> copy(text = text)
        is ItemContent.Thinking -> copy(text = text)
        is ItemContent.ToolRun -> copy(tool = tool.withOutput(text))
        else -> this
    }

private val ItemContent.canGrow
    get() =
        when (this) {
            is ItemContent.Agent -> streaming
            is ItemContent.Thinking -> streaming
            is ItemContent.ToolRun -> status == ToolStatus.RUNNING && growingText != null
            else -> false
        }

private fun GrownItem.whole(held: TimelineItem?): TimelineItem? {
    if (item.content == ItemContent.Unknown) return item
    if (held == null || held.rev != after) return null
    val before = held.content.growingText ?: return null
    val added = item.content.growingText ?: return null
    if (dropped > before.length || before.length - dropped + added.length != length) return null
    val kept = before.substring(dropped.toInt())
    return item.copy(
        content = item.content.withText(kept + added),
        encodedBytes = item.encodedBytes + encodedTextBytes(kept),
    )
}

private val emptyTextBytes = textObject("").compactBytes().size

private fun textObject(text: String) = buildJsonObject { put("", JsonPrimitive(text)) }

private fun encodedTextBytes(text: String) = textObject(text).compactBytes().size - emptyTextBytes

/** The items that can still grow, as one `timeline.subscribe` brought them. */
class GrowingItems(items: List<TimelineItem> = emptyList()) {
    private val held = HashMap<String, TimelineItem>()

    init {
        items.forEach(::hold)
    }

    /**
     * The items of a change that follows on, each whole, in `rev` order. Null when one of them did
     * not grow from the version held here, and then nothing here has changed.
     */
    fun receive(change: TimelineChange): List<TimelineItem>? {
        val grown = change.grown.map { it.whole(held[it.item.id]) ?: return null }
        return (change.items + grown).sortedBy { it.rev }.onEach(::hold)
    }

    private fun hold(item: TimelineItem) {
        if (item.content.canGrow) held[item.id] = item else held.remove(item.id)
    }
}
