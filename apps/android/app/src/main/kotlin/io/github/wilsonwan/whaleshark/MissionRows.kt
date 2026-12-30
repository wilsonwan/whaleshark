package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.SessionMission
import io.github.wilsonwan.whaleshark.protocol.SessionState
import java.text.Normalizer
import java.util.Locale

/** What the sessions and threads of a project say about it. */
internal data class MissionFacts(
    /** The last activity of its sessions, in milliseconds since the epoch. */
    val active: Long = 0,
    /** How many of its threads work or wait for room to start. */
    val working: Int = 0,
)

private val noFacts = MissionFacts()

private class Gathered {
    var active = 0L
    var threads = 0
    var working = 0
    val parts = HashMap<String, MutableList<ThreadSession>>()

    fun facts() =
        MissionFacts(active, if (threads > 0) working else parts.values.count { it.works() })
}

/** The facts of all projects, by their id, with one pass over the directory. */
internal fun DirectorySnapshot.missionFacts(): Map<String, MissionFacts> {
    val gathered = HashMap<String, Gathered>()
    for (entity in entities.values) when (val data = entity.data) {
        is EntityData.MissionThread ->
            gathered.getOrPut(data.mission, ::Gathered).run {
                threads++
                if (
                    data.state == MissionThreadState.WORKING ||
                        data.state == MissionThreadState.QUEUED
                )
                    working++
            }
        is EntityData.Session -> {
            val at = data.mission ?: missionAbove(entity.id, data) ?: continue
            gathered.getOrPut(at.id, ::Gathered).run {
                active = maxOf(active, data.lastActivity)
                at.part?.let {
                    parts.getOrPut(it, ::mutableListOf) += ThreadSession(entity.id, data)
                }
            }
        }
        else -> Unit
    }
    return gathered.mapValues { it.value.facts() }
}

private fun DirectorySnapshot.missionAbove(id: String, session: EntityData.Session) =
    if (session.parent == null) null else missionOf(id)?.let { SessionMission(it.mission, it.part) }

/** A project as the list shows it, so that one which looks the same is not drawn again. */
@Immutable
internal data class MissionRow(
    /** The id of the connection. */
    val connection: String,
    val id: String,
    val title: String,
    val icon: String,
    val color: MissionColor?,
    /** Whether its server keeps a colour. */
    val colors: Boolean,
    /** See [EntityData.Mission.notify]. */
    val notify: String?,
    /** The name of the computer, when there are several. */
    val computer: String?,
    val reachable: Boolean,
    val stale: Boolean,
    /** The session of the coordinator, while the directory lists it. */
    val chat: String?,
    val unread: Boolean,
    val pinned: Boolean,
    val reached: Boolean,
    /** How many things wait for the person. */
    val waits: Long,
    /** How many threads work, or 0 while only the coordinator may work. */
    val working: Int,
    val coordinates: Boolean,
    /** When it was last active, or since when it is archived. */
    val active: Long,
    val archived: Boolean,
    val paused: Boolean = false,
    val canPause: Boolean = false,
) {
    val key
        get() = "$connection/$id"

    val name = title.oneLine()

    val calls
        get() = unread || waits > 0

    private val work
        get() =
            when {
                paused -> "paused"
                working > 0 -> "$working working"
                coordinates -> "working"
                else -> null
            }

    /** What stands below the name after what waits for the person. */
    val line
        get() =
            listOfNotNull(
                if (paused) "Paused" else work,
                "Goal reached".takeIf { reached },
                computer,
            )

    /** What a screen reader says for it. */
    fun label(now: Long): String {
        val age = lasting(now - active).let { if (it == JUST_NOW) it else "$it ago" }
        return listOfNotNull(
                name,
                waits.takeIf { it > 0 }?.let { "$it for you" },
                work,
                "goal reached".takeIf { reached },
                "archived".takeIf { archived },
                "unread".takeIf { unread },
                "pinned".takeIf { pinned },
                age,
                computer?.let { "on $it" },
                "not connected".takeIf { stale },
            )
            .joinToString { revealHidden(it).text }
    }
}

internal fun HomeSource.missionRow(
    id: String,
    mission: EntityData.Mission,
    several: Boolean,
    facts: MissionFacts = noFacts,
): MissionRow {
    val chat = mission.session?.let(directory::session)?.data as? EntityData.Session
    val current = mission.archivedAt == null
    return MissionRow(
        this.id,
        id,
        mission.title,
        mission.icon,
        mission.color,
        connected?.missionLooks == true,
        mission.notify.takeIf {
            MISSION_NOTICES in (sessions?.missions?.features ?: connected?.features.orEmpty())
        },
        name.takeIf { several },
        reachable = connected != null,
        stale = trouble != null && connected == null,
        chat = mission.session.takeIf { chat != null },
        unread = current && chat?.unread == true,
        pinned = current && chat?.pinnedAt != null,
        reached = current && mission.reached,
        waits = if (current) mission.needsYou else 0,
        working = if (current) facts.working else 0,
        coordinates = current && (chat?.state == SessionState.WORKING || chat?.hold != null),
        active =
            mission.archivedAt ?: maxOf(mission.updatedAt, chat?.lastActivity ?: 0, facts.active),
        archived = !current,
        paused = current && mission.pausedAt != null,
        canPause = connected?.features?.contains(MISSION_PAUSE) == true,
    )
}

internal fun HomeSource.missionRows(facts: Map<String, MissionFacts>, several: Boolean) =
    directory.entities.values.mapNotNull { entity ->
        (entity.data as? EntityData.Mission)?.let {
            missionRow(entity.id, it, several, facts[entity.id] ?: noFacts)
        }
    }

private val lastActiveFirst =
    compareByDescending<MissionRow> { it.active }
        .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name }
        .thenBy { it.id }
        .thenBy { it.connection }

/** Which projects the list shows. */
internal enum class MissionFilter(val label: String, private val kind: String) {
    ALL("All projects", ""),
    PINNED("Pinned", "pinned "),
    ARCHIVED("Archived", "archived ");

    fun takes(row: MissionRow) =
        when (this) {
            ALL -> !row.archived
            PINNED -> row.pinned
            ARCHIVED -> row.archived
        }

    val none = "No ${kind}projects."

    fun noMatch(search: String) = "No ${kind}project has \u201c$search\u201d in its name."
}

private val accents = Regex("\\p{M}+")

private fun String.plain() =
    accents
        .replace(Normalizer.normalize(this, Normalizer.Form.NFD), "")
        .lowercase(Locale.ROOT)
        .trim()

/** The rows with [search] in their name, whatever its case, accents and outer spaces. */
internal fun List<MissionRow>.named(search: String): List<MissionRow> {
    val sought = search.plain()
    return if (sought.isEmpty()) this else filter { sought in it.name.plain() }
}

internal enum class MissionGroup(val title: String) {
    PINNED("Pinned"),
    MORE("More projects"),
}

/** The rows of a [group], or of a list without groups, by their keys. */
internal data class MissionSection(val group: MissionGroup?, val keys: List<String>)

/** The groups that have rows, in the order of the page. */
internal fun List<MissionRow>.sections(
    filter: MissionFilter = MissionFilter.ALL
): List<MissionSection> {
    val rows = filter(filter::takes).sortedWith(lastActiveFirst)
    if (filter != MissionFilter.ALL)
        return listOf(MissionSection(null, rows.map { it.key })).filter { rows.isNotEmpty() }
    val (pinned, more) = rows.partition { it.pinned }
    return listOf(MissionGroup.PINNED to pinned, MissionGroup.MORE to more)
        .filter { (_, rows) -> rows.isNotEmpty() }
        .map { (group, rows) -> MissionSection(group, rows.map { it.key }) }
}

/** How much the list may change by itself. */
internal enum class Hold {
    NONE,
    /** Rows may leave, and all others keep their places. */
    PLACES,
    /** Every row keeps its place, also one that no longer belongs into the list. */
    ALL,
}

/**
 * What the list shows after [before] when it should show this. [known] says whether a project is
 * still there, whatever the list shows.
 */
internal fun List<MissionSection>.after(
    before: List<MissionSection>,
    hold: Hold,
    known: (String) -> Boolean,
): List<MissionSection> {
    if (hold == Hold.NONE || before.isEmpty()) return this
    val shown = flatMapTo(HashSet()) { it.keys }
    val stays: (String) -> Boolean = if (hold == Hold.ALL) known else shown::contains
    return before.map { it.copy(keys = it.keys.filter(stays)) }.filter { it.keys.isNotEmpty() }
}

/**
 * The first of the [visible] items that the change from [before] to [now] moved as far as most of
 * them, so that the others seem to move around it. Both give the places of the items by their keys.
 */
internal fun resting(visible: List<Any>, before: Map<Any, Int>, now: Map<Any, Int>): Any? {
    fun moved(key: Any): Int? {
        val old = before[key] ?: return null
        return now[key]?.minus(old)
    }
    val most =
        visible.mapNotNull(::moved).groupingBy { it }.eachCount().maxByOrNull { it.value }?.key
            ?: return null
    return visible.first { moved(it) == most }
}
