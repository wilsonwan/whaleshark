package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import java.text.Normalizer

internal const val MAX_FOUND_THREADS = 10

/** What a search finds among the projects, in the order of its list. */
internal sealed interface KnownPlace {
    val key: String
    val archivedAt: Long?
    val active: Long
}

internal class KnownMission(
    val at: MissionAt,
    val mission: EntityData.Mission,
    val chat: EntityData.Session?,
    /** The last activity of the project and of all its sessions. */
    override val active: Long,
) : KnownPlace {
    val connection
        get() = at.connection

    override val key = "mission/${at.connection}/${at.mission}"
    override val archivedAt = mission.archivedAt
    val name = mission.title.oneLine()
}

internal class KnownThread(
    val mission: KnownMission,
    val id: String,
    val name: String,
    /** The session it opens. Null until it has started. */
    val opens: String?,
    /** Null while it has no session, or none that the phone has. */
    val row: SessionRow?,
    /** Null when only its session is known. */
    val state: MissionThreadState?,
    override val archivedAt: Long?,
    override val active: Long,
) : KnownPlace {
    override val key = "thread/${mission.connection}/${mission.at.mission}/$id"
    val session = opens?.let { SessionAt(mission.connection, it) }
}

private val byAge =
    compareBy<KnownPlace> { it.archivedAt != null }
        .thenByDescending { it.archivedAt ?: it.active }
        .thenBy { it.key }

private val accents = Regex("[\\u0300-\\u036f]")
private val gaps = Regex("\\s+")

/** The text as a search compares it: without regard to case and accents. */
internal fun String.folded() =
    Normalizer.normalize(this, Normalizer.Form.NFD).replace(accents, "").lowercase()

private class SearchedText(
    val text: String,
    /** Said when only this has the words. */
    val reason: String?,
)

private class Hit(val exact: Boolean, val reason: String?)

private fun EntityData.Session.links(): List<SearchedText> {
    val branch = search?.branch
    return listOfNotNull(branch?.let { SearchedText(it.folded(), it) }) +
        search?.links.orEmpty().map { SearchedText(it.title.folded(), it.label()) }
}

/** A whole number or a whole branch. */
private fun EntityData.Session.exactly(word: String): Hit? {
    val number = word.removePrefix("#")
    val link = search?.links.orEmpty().find { "${it.number}" == number }
    if (link != null) return Hit(true, link.label())
    return search?.branch?.takeIf { it.equals(word, ignoreCase = true) }?.let { Hit(true, it) }
}

private class Searched(
    val thread: KnownThread,
    /** Its name, and then what else is its own. */
    val own: List<SearchedText>,
    /** What it stands in. This alone does not find it. */
    val around: List<SearchedText>,
    val linked: EntityData.Session?,
) {
    fun hit(query: String, words: List<String>): Hit? {
        linked
            ?.takeIf { words.size == 1 }
            ?.exactly(query)
            ?.let {
                return it
            }
        own.find { place -> words.all { it in place.text } }
            ?.let {
                return Hit(false, it.reason)
            }
        val places = own + around
        fun List<SearchedText>.hold(word: String) = any { word in it.text }
        if (words.none(own::hold) || !words.all(places::hold)) return null
        val shown = places.filter { it.reason == null }
        val further = words.find { !shown.hold(it) }
        return Hit(false, further?.let { places.find { place -> it in place.text } }?.reason)
    }
}

internal class FoundMission(val mission: KnownMission, val reason: String?)

internal class FoundThread(val thread: KnownThread, val reason: String?, val exact: Boolean)

internal class FoundMissions(
    /** Those that are not archived first, the last active first. */
    val missions: List<FoundMission> = emptyList(),
    /** Whole numbers and branches first, then as [missions]. */
    val threads: List<FoundThread> = emptyList(),
) {
    val first
        get() = missions.firstOrNull()?.mission ?: threads.firstOrNull()?.thread
}

/** The projects of all computers and their threads, read once for all the searches in them. */
internal class MissionIndex
private constructor(
    private val missions: List<Pair<KnownMission, EntityData.Session?>>,
    private val threads: List<Searched>,
    private val homes: Map<SessionAt, KnownMission>,
) {
    private val byId = missions.associate { (it) -> it.at to it }
    private val working = threads.mapNotNullTo(HashSet()) { it.thread.session }

    /** With a folder chosen there are no projects, as one can have several folders. */
    fun find(query: String, filter: HomeFilter = HomeFilter()): FoundMissions {
        val typed = query.trim()
        val words = typed.folded().split(gaps).filter { it.isNotEmpty() }
        if (words.isEmpty()) return FoundMissions()
        val folder = filter.project?.places
        fun KnownMission.isShown() = filter.connection == null || filter.connection == connection
        fun KnownThread.isShown() =
            mission.isShown() &&
                (folder == null || row != null && row.session.project == folder[mission.connection])
        val found =
            if (folder != null) emptyList()
            else
                missions.mapNotNull { (mission, linked) ->
                    if (!mission.isShown()) return@mapNotNull null
                    val name = mission.name.folded()
                    if (words.all { it in name }) return@mapNotNull FoundMission(mission, null)
                    val reason =
                        linked?.takeIf { words.size == 1 }?.exactly(typed)?.reason
                            ?: linked
                                ?.links()
                                ?.find { link -> words.all { it in link.text } }
                                ?.reason
                    reason?.let { FoundMission(mission, it) }
                }
        val hits = threads.mapNotNull { one ->
            if (!one.thread.isShown()) return@mapNotNull null
            one.hit(typed, words)?.let { FoundThread(one.thread, it.reason, it.exact) }
        }
        return FoundMissions(
            found.sortedWith(compareBy(byAge) { it.mission }),
            hits
                .sortedWith(
                    compareByDescending<FoundThread> { it.exact }.thenBy(byAge) { it.thread }
                )
                .take(MAX_FOUND_THREADS),
        )
    }

    private fun missionOf(row: HomeRow) =
        homes[row.at] ?: row.row.session.mission?.let { byId[MissionAt(row.connection, it.id)] }

    private fun HomeRow.placed(): HomeRow {
        val name = missionOf(this)?.name ?: OF_PROJECT.takeIf { row.session.mission != null }
        return if (name == null) this else copy(row = row.copy(place = name))
    }

    /**
     * The [rows] that no project and no thread stands for. One that belongs to a project says
     * which.
     */
    fun others(rows: List<HomeRow>) = rows.mapNotNull { row ->
        val stands = row.at in working || row.row.session.coordinates && missionOf(row) != null
        if (stands) null else row.placed()
    }

    /** The place found, whose chat with a coordinator has the name of the project as its title. */
    fun placed(found: InsideRow): InsideRow {
        val row = found.home
        val chat =
            missionOf(row)?.takeIf { row.row.session.coordinates }
                ?: return found.copy(home = row.placed())
        return found.copy(home = row.copy(row = row.row.copy(name = chat.name, place = OF_PROJECT)))
    }

    companion object {
        /** The sessions of the [extended] computers are found by their branches and links too. */
        fun of(
            sources: List<HomeSource>,
            across: SessionsAcross,
            extended: Set<String>,
        ): MissionIndex {
            val sessions = sources.flatMap { source ->
                source.directory.entities.values.mapNotNull { entity ->
                    (entity.data as? EntityData.Session)?.let {
                        SessionAt(source.id, entity.id) to it
                    }
                }
            }
            val owners = HashMap<SessionAt, MissionAt>()
            val active = HashMap<MissionAt, Long>()
            for ((at, session) in sessions) {
                val owner = across.missionOf(at) ?: continue
                owners[at] = owner
                active.merge(owner, session.lastActivity, ::maxOf)
            }
            val missions = sources.flatMap { source ->
                source.directory.entities.values.mapNotNull { entity ->
                    val mission = entity.data as? EntityData.Mission ?: return@mapNotNull null
                    val chat = mission.session?.let(source.directory::session)
                    val at = MissionAt(source.id, entity.id)
                    KnownMission(
                        at,
                        mission,
                        chat?.data as? EntityData.Session,
                        maxOf(mission.updatedAt, active[at] ?: 0),
                    )
                }
            }
            val known = missions.associateBy { it.at }
            val homes = HashMap<SessionAt, KnownMission>()
            val newest =
                LinkedHashMap<Pair<KnownMission, String>, Pair<String, EntityData.Session>>()
            for ((at, session) in sessions) {
                val home = owners[at]?.let(known::get) ?: continue
                homes[at] = home
                val part = session.mission?.part?.takeIf { session.parent == null } ?: continue
                newest.merge(home to part, at.session to session) { a, b -> maxOf(a, b, latest) }
            }
            val threads = sources.flatMap { source ->
                val directory = source.directory
                val full = source.id in extended
                fun read(
                    mission: KnownMission,
                    id: String,
                    named: EntityData.MissionThread?,
                ): Searched {
                    val opens = named?.session ?: newest[mission to id]?.first
                    val row = opens?.let(directory::session)?.let(directory::sessionRow)
                    val session = row?.session
                    val name = (named?.title ?: session?.title.orEmpty()).oneLine()
                    val title = session?.title?.oneLine()?.takeUnless { it.isEmpty() || it == name }
                    val archived =
                        named?.since?.takeIf { named.state == MissionThreadState.ARCHIVED }
                    return Searched(
                        KnownThread(
                            mission,
                            id,
                            name.ifEmpty { "New session" },
                            opens,
                            row,
                            named?.state,
                            session?.archivedAt ?: archived ?: mission.archivedAt,
                            session?.lastActivity ?: named?.since ?: 0,
                        ),
                        listOfNotNull(
                            SearchedText(name.folded(), null),
                            title?.let { SearchedText(it.folded(), it) },
                        ) + session?.takeIf { full }?.links().orEmpty(),
                        listOfNotNull(
                            SearchedText(mission.name.folded(), null),
                            row?.takeIf { full }?.project?.let { SearchedText(it.folded(), it) },
                        ),
                        session.takeIf { full },
                    )
                }
                val named =
                    directory.entities.values.mapNotNull { entity ->
                        val thread =
                            entity.data as? EntityData.MissionThread ?: return@mapNotNull null
                        val mission =
                            known[MissionAt(source.id, thread.mission)] ?: return@mapNotNull null
                        read(mission, entity.id, thread)
                    }
                named +
                    newest.keys
                        .filter { (mission, part) ->
                            mission.connection == source.id &&
                                EntityKey("mission-thread", part) !in directory.entities
                        }
                        .map { (mission, part) -> read(mission, part, null) }
            }
            return MissionIndex(
                missions.map { it to it.chat.takeIf { _ -> it.connection in extended } },
                threads,
                homes,
            )
        }

        private val latest =
            compareBy<Pair<String, EntityData.Session>>({ it.second.created }, { it.first })
    }
}
