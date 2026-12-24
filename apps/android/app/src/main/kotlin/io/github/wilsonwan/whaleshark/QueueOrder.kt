package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.QueueEntry

/** A message on its way out of the queue. [after] has the ids that stood after it, in order. */
internal open class RemovedEntry(val entry: QueueEntry, val after: List<String>)

internal fun List<QueueEntry>.after(entry: QueueEntry) = dropWhile {
    it.id != entry.id
}
    .drop(1)
    .map { it.id }

/** These entries with [entry] right before the one with the id, or at the end for null. */
internal fun List<QueueEntry>.moved(entry: QueueEntry, before: String?): List<QueueEntry> {
    val others = filter { it.id != entry.id }
    val at = others.indexOfFirst { it.id == before }.takeIf { it >= 0 } ?: others.size
    return others.take(at) + entry + others.drop(at)
}

/** These entries with the [removed] ones in their old places. The last removed one is last. */
internal fun List<QueueEntry>.putBack(removed: List<RemovedEntry>) =
    removed.foldRight(this) { gone, order ->
        if (order.any { it.id == gone.entry.id }) order
        else order.moved(gone.entry, gone.after.find { id -> order.any { it.id == id } })
    }

/** These entries in the [order] of their ids, and after those the ones it does not name. */
internal fun List<QueueEntry>.inOrder(order: List<String>?) =
    if (order == null) this
    else sortedBy { entry -> order.indexOf(entry.id).takeIf { it >= 0 } ?: order.size }
