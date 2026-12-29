package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot

/** The page of its project that a session was opened from, which is where Back leads. */
internal enum class ThreadFrom {
    CHAT,
    OVERVIEW,
}

/** The page on the screen when a session is opened. */
internal sealed interface OpenedOn {
    data class Overview(val mission: String) : OpenedOn

    data class Session(val id: String) : OpenedOn
}

/** Whether the session [id] belongs to a project without being the chat with its coordinator. */
internal fun MissionOf.isThread(id: String) = part != null || session != id

/**
 * Where Back leads from the session [id] of this directory once it is opened. [on] is null for
 * every page outside the projects of this directory, and [before] is where Back led until now.
 */
internal fun DirectorySnapshot.threadFrom(
    id: String,
    on: OpenedOn?,
    before: ThreadFrom,
): ThreadFrom {
    val mission = missionOf(id)?.mission ?: return ThreadFrom.CHAT
    return when (on) {
        null -> ThreadFrom.CHAT
        is OpenedOn.Overview -> if (on.mission == mission) ThreadFrom.OVERVIEW else ThreadFrom.CHAT
        is OpenedOn.Session -> {
            val other = missionOf(on.id)
            if (other?.mission == mission && other.isThread(on.id)) before else ThreadFrom.CHAT
        }
    }
}

/** Saves an entry by its name. A saved value without an entry is read as [usual]. */
internal inline fun <reified T : Enum<T>> nameSaver(usual: T) =
    Saver<T, Any>(
        { it.name },
        { saved -> enumValues<T>().find { it.name == saved.toString() } ?: usual },
    )

internal val sessionPlaceSaver =
    listSaver<SessionPlace?, Any?>(
        { place -> place?.run { listOf(session, item, seq, above) }.orEmpty() },
        { saved ->
            val session = saved.getOrNull(0) as? String
            val item = saved.getOrNull(1) as? String
            val seq = saved.getOrNull(2) as? Long
            if (session == null || item == null || seq == null) null
            else SessionPlace(session, item, seq, saved.getOrNull(3) as? Int)
        },
    )
