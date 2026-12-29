package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot

/**
 * The page of its project that a session was opened from, which is where Back leads. The overview
 * has the page of an automation over it if the session was opened there.
 */
internal enum class ThreadFrom {
    CHAT,
    OVERVIEW,
}

/** The page on the screen when a session is opened. */
internal sealed interface OpenedOn {
    data class Overview(val mission: String) : OpenedOn

    data class Session(val id: String) : OpenedOn

    /** The page of an automation inside a project. */
    data class Automation(val mission: String) : OpenedOn
}

/** Whether the session [id] belongs to a project without being the chat with its coordinator. */
internal fun MissionOf.isThread(id: String) = part != null || session != id

/**
 * Where Back leads from the session [id] of this directory once it is opened. [on] is null for
 * every page outside the projects of this directory, and [before] is where Back led until now.
 *
 * Any session can be opened from the page of an automation, also one outside the project. Only the
 * chat of the project itself does not lead back there.
 */
internal fun DirectorySnapshot.threadFrom(
    id: String,
    on: OpenedOn?,
    before: ThreadFrom,
): ThreadFrom {
    val of = missionOf(id)
    val back =
        when (on) {
            null -> false
            is OpenedOn.Automation ->
                mission(on.mission)?.session != id && (of?.mission != on.mission || of.isThread(id))
            is OpenedOn.Overview -> on.mission == of?.mission
            is OpenedOn.Session -> before == ThreadFrom.OVERVIEW && goesOn(on.id, id)
        }
    return if (back) ThreadFrom.OVERVIEW else ThreadFrom.CHAT
}

/** Whether both belong together, so that Back leads where it did before [from] opened [to]. */
private fun DirectorySnapshot.goesOn(from: String, to: String): Boolean {
    val of = missionOf(to) ?: return eldest(from) == eldest(to)
    val other = missionOf(from) ?: return false
    return other.mission == of.mission && other.isThread(from) && of.isThread(to)
}

private fun DirectorySnapshot.eldest(id: String) = parents(id, ::parentOf)?.lastOrNull() ?: id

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
