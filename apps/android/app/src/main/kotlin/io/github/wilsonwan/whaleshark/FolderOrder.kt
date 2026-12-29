package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ORDER
import io.github.wilsonwan.whaleshark.saved.Settings

internal const val ORDER_TOO_LARGE = "The folder order is too large to save."

internal fun List<Connected>.supportsFolderOrder() =
    isNotEmpty() && all { FOLDER_ORDER in it.features }

internal class FolderOrder(
    projects: List<JoinedProject>,
    private val saved: List<String>,
    val manual: Boolean,
) {
    private val keys = mutableMapOf<String, String>()
    private var extended = false
    val sequence = buildList {
        val known = projects.flatMap { folder -> folder.identities.map { it to folder } }.toMap()
        for (key in saved) {
            val parts = key.split('\n')
            val folder = parts.firstNotNullOfOrNull(known::get)
            if (folder == null) add(key)
            else if (folder.id !in keys) {
                if (parts.size == 1 && folder.id.startsWith("shared:")) extended = true
                val sameJoin =
                    parts.first().startsWith("project:") &&
                        folder.id.startsWith("shared:") &&
                        parts.getOrNull(1) == folder.id
                val identity = if (sameJoin) key else folder.pinKey
                keys[folder.id] = identity
                add(identity)
            }
        }
        val added =
            projects
                .filter { it.id !in keys }
                .sortedWith(
                    compareBy<JoinedProject> { it.places.first().project.data.name.lowercase() }
                        .thenBy { if (it.id.startsWith("shared:")) it.id else it.pinKey }
                )
        if (added.isNotEmpty()) extended = true
        for (folder in added) {
            keys[folder.id] = folder.pinKey
            add(folder.pinKey)
        }
    }
    private val positions = sequence.withIndex().associate { it.value to it.index }
    val folders =
        if (manual) projects.sortedBy { positions.getValue(keys.getValue(it.id)) } else projects
    val hasNew = manual && extended
    val full = hasNew && !Settings.canOrder(sequence)

    fun capture(visible: List<JoinedProject>) =
        if (saved.isEmpty()) (visible.map { keys.getValue(it.id) } + sequence).distinct()
        else sequence

    fun move(visible: List<JoinedProject>, from: Int, to: Int): List<String> {
        val ordered = visible.map { keys.getValue(it.id) }.toMutableList()
        val shown = ordered.toSet()
        val moving = ordered.removeAt(from)
        ordered.add(to, moving)
        val next = ordered.iterator()
        return capture(visible).map { if (it in shown) next.next() else it }
    }
}

@Composable
internal fun rememberFolderOrder(
    projects: List<JoinedProject>,
    connections: List<Connected>,
): FolderOrder? {
    if (!connections.supportsFolderOrder()) return null
    val reading = LocalReading.current
    val saved = reading.folderOrder
    val manual = reading.folderOrderMode == "manual"
    val order = remember(projects, saved, manual) { FolderOrder(projects, saved, manual) }
    if (order.hasNew && !order.full)
        LaunchedEffect(order) {
            if (reading.folderOrder == saved && reading.folderOrderMode == "manual")
                reading.arrangeFolders(order.sequence)
        }
    return order
}
