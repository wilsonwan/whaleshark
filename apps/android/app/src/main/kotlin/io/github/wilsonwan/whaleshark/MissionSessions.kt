package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData

/** The project whose [part] the [session] works on, or whose coordinator it is without one. */
internal data class MissionOf(val mission: String, val session: String, val part: String?) :
    SessionOwner

/** The project that the session [id] or the one it is a subagent of works for. */
internal fun DirectorySnapshot.missionOf(id: String): MissionOf? {
    val eldest = parents(id, ::parentOf)?.lastOrNull() ?: id
    val mission = (session(eldest)?.data as? EntityData.Session)?.mission ?: return null
    return MissionOf(mission.id, eldest, mission.part).takeIf { mission(mission.id) != null }
}

internal val EntityData.Session.coordinates
    get() = parent == null && mission?.let { it.part == null } == true

/** The chat of the project that the [session] is a thread of. */
internal fun DirectorySnapshot.coordinatorOf(session: EntityData.Session): String? =
    session.mission
        ?.takeIf { session.parent == null && it.part != null }
        ?.let {
            mission(it.id)?.session
        }

/** How much waits for the person in all projects that are not archived. */
internal fun DirectorySnapshot.missionsWaiting(): Long =
    entities.values.sumOf { entity ->
        (entity.data as? EntityData.Mission)?.takeIf { it.archivedAt == null }?.needsYou ?: 0
    }
