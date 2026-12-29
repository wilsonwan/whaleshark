package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.AwaySession
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData

/** What a session belongs to instead of the lists of the person's sessions. */
internal sealed interface SessionOwner {
    /** What a search calls a session that stands in no list. */
    val label
        get() =
            when (this) {
                is RunOf -> OF_AUTOMATION
                is MissionOf -> OF_PROJECT
            }
}

internal const val OF_AUTOMATION = "Automation"
internal const val OF_PROJECT = "Project"

/**
 * Null for one of the person's own sessions, and every list of them starts from those. A subagent
 * belongs where its eldest parent does.
 */
internal fun DirectorySnapshot.ownerOf(id: String): SessionOwner? =
    missionOf(id) ?: runOf(id)?.takeUnless { it.kept }

/** The id of a project is its own only within its connection. */
internal data class MissionAt(val connection: String, val mission: String)

private const val MAX_COMPUTERS = 8

/**
 * The sessions of all computers that the app knows, also of those that a filter hides, by the
 * connection. [computers] has the server ids that are known.
 */
internal data class SessionsAcross(
    private val directories: Map<String, DirectorySnapshot> = emptyMap(),
    private val computers: Map<String, String> = emptyMap(),
) {
    private fun starterOf(at: SessionAt): SessionAt? {
        val session = directories[at.connection]?.session(at.session)?.data as? EntityData.Session
        val starter = session?.startedBy?.let(AwaySession::ofStarter) ?: return null
        return computers
            .filter { (id, computer) -> computer == starter.computer && id != at.connection }
            .map { (id) -> SessionAt(id, starter.session) }
            .find { directories[it.connection]?.session(it.session) != null }
    }

    /**
     * The sessions above [at], the nearest first: its parents, then the one on another computer
     * that started the eldest, and so on. Null when they lead back to themselves or over more than
     * [MAX_COMPUTERS] computers.
     */
    fun above(at: SessionAt): List<SessionAt>? {
        val way = mutableListOf<SessionAt>()
        var here = at
        repeat(MAX_COMPUTERS) {
            val directory = directories[here.connection] ?: return way
            val parents = parents(here.session, directory::parentOf) ?: return null
            val eldest = parents.map { SessionAt(here.connection, it) }.also { way += it }
            val starter = starterOf(eldest.lastOrNull() ?: here) ?: return way
            if (starter == at || starter in way) return null
            way += starter
            here = starter
        }
        return null
    }

    private fun eldest(at: SessionAt) = above(at)?.lastOrNull() ?: at

    /** What [at] belongs to: that of the eldest session above it, on whatever computer that is. */
    fun ownerOf(at: SessionAt): SessionOwner? {
        val eldest = eldest(at)
        return directories[eldest.connection]?.ownerOf(eldest.session)
    }

    /** The project that [at] belongs to, also through a session of another computer. */
    fun missionOf(at: SessionAt): MissionAt? {
        val eldest = eldest(at)
        val of = directories[eldest.connection]?.missionOf(eldest.session) ?: return null
        return MissionAt(eldest.connection, of.mission)
    }
}

internal fun List<HomeSource>.across() =
    SessionsAcross(
        associate { it.id to it.directory },
        buildMap {
            for (source in this@across.sortedByDescending { it.connected != null }) source.computer
                ?.let { put(source.id, it) }
        },
    )
