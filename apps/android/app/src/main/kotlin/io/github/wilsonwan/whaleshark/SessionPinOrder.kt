package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.saved.Settings

internal val Connected.ordersSessions
    get() = SavedSettings.FEATURE in features && SavedSettings.SESSION_PIN_ORDER in features

internal fun List<HomeSource>.pinOrder(saved: List<String>) =
    SessionPinOrder(
        mapNotNull { source ->
            val id = source.computer
            if (id == null || !Hub.isComputer(id) || source.connected?.ordersSessions != true) null
            else source.id to id
        }
            .toMap(),
        saved,
    )

internal class SessionPinOrder(
    val servers: Map<String, String> = emptyMap(),
    val saved: List<String> = emptyList(),
) {
    private val ranks = saved.withIndex().associate { it.value to it.index }

    fun position(key: String?) = key?.let(ranks::get)

    fun key(row: HomeRow): String? {
        val at = row.row.session.pinnedAt ?: return null
        val computer = servers[row.connection] ?: return null
        return "$computer/$at/${row.row.id}"
    }

    val comparator =
        Comparator<HomeRow> { a, b ->
            val left = a.row.session.pinnedAt
            val right = b.row.session.pinnedAt
            val first = key(a)
            val second = key(b)
            val rank = (position(first) ?: -1).compareTo(position(second) ?: -1)
            when {
                left == null || right == null -> compareValues(right, left)
                rank != 0 -> rank
                left != right -> right.compareTo(left)
                first == null && second == null -> 0
                else -> (first ?: a.key).compareTo(second ?: b.key)
            }
        }

    private fun identity(key: String): String {
        val parts = key.split('/', limit = 3)
        return parts.first() + "/" + parts.last()
    }

    /** [position] counts visible pins before the moved row, excluding the row itself. */
    fun move(
        all: List<HomeRow>,
        visible: List<HomeRow>,
        row: HomeRow,
        position: Int,
        restore: List<HomeRow> = emptyList(),
    ): List<String>? {
        val moving = key(row) ?: return null
        val current =
            (all.filter { it.key != row.key } + row)
                .sortedWith(comparator)
                .mapNotNull(::key)
                .associateBy(::identity)
        val sequence =
            current.values.filter { it !in ranks } +
                saved.filter { key -> current[identity(key)]?.let { it == key } ?: true }
        val ordered = visible.mapNotNull(::key).distinct().toMutableList()
        val wasPinned = ordered.remove(moving)
        if (position !in 0..ordered.size) return null
        ordered.add(position, moving)
        val shown = ordered.toSet()
        val next = ordered.iterator()
        val result = sequence.map { if (it in shown) next.next() else it }
        if (wasPinned && result == sequence) return null
        if (Settings.canOrderSessions(result)) return result
        val keep = current.values.toSet() + restore.mapNotNull(::key)
        return result.filter { it in keep || it.substringBefore('/') !in servers.values }
    }
}
