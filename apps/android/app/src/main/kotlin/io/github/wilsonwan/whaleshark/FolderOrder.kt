package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ORDER

internal const val ORDER_TOO_LARGE = "The folder order is too large to save."

internal fun List<Connected>.supportsFolderOrder() =
    isNotEmpty() && all { FOLDER_ORDER in it.features }

/** Folders without a position in [saved] come last. */
internal class FolderOrder(
    projects: List<JoinedProject>,
    private val saved: List<String>,
    val manual: Boolean,
) {
    private val keys = mutableMapOf<String, String>()
    private val followed = mutableListOf<String>()
    val sequence = buildList {
        val known = projects.flatMap { folder -> folder.identities.map { it to folder } }.toMap()
        for (key in saved) {
            val matched = key.split('\n').find { it in known }
            val folder = known[matched]
            val moved = folder != null && folder.id in keys
            val shared = folder?.id?.takeIf { it.startsWith("shared:") }
            val current =
                if (!moved && shared != null && matched != shared) "$matched\n$shared" else key
            followed += current
            if (folder == null) add(key)
            else if (!moved) {
                val identity = if (shared != null) current else folder.pinKey
                keys[folder.id] = identity
                add(identity)
            }
        }
        val added =
            projects
                .filter { it.id !in keys }
                .sortedWith(
                    compareBy<JoinedProject> { folder ->
                            folder.places.minOf { it.project.data.name.lowercase() }
                        }
                        .thenBy { if (it.id.startsWith("shared:")) it.id else it.pinKey }
                )
        for (folder in added) {
            keys[folder.id] = folder.pinKey
            add(folder.pinKey)
        }
    }
    private val positions = sequence.withIndex().associate { it.value to it.index }
    val folders =
        if (manual) projects.sortedBy { positions.getValue(keys.getValue(it.id)) } else projects

    /** The saved order with the shared identities that changed since, or null when none did. */
    val corrected = followed.takeIf { it != saved }

    val remembered = saved.isNotEmpty()

    fun capture() =
        if (!remembered) folders.sortedBy { it.archived }.map { keys.getValue(it.id) }.distinct()
        else sequence

    fun move(visible: List<JoinedProject>, from: Int, to: Int): List<String> {
        val ordered = visible.map { keys.getValue(it.id) }.toMutableList()
        val shown = ordered.toSet()
        val moving = ordered.removeAt(from)
        ordered.add(to, moving)
        val next = ordered.iterator()
        return capture().map { if (it in shown) next.next() else it }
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
    if (manual && order.corrected != null)
        LaunchedEffect(order) {
            if (reading.folderOrder == saved && reading.folderOrderMode == "manual")
                reading.correctFolders(order.corrected)
        }
    return order
}
