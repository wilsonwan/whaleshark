package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionAsk
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.MissionPart
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.ThreadElsewhere
import io.github.wilsonwan.whaleshark.theme.ColorTokens

internal const val STOPPED_BY_PAUSE = "Stopped by the pause"

/** The groups in the order of the page. What the person folds is stored by the [key]. */
internal enum class ThreadGroup(
    val key: String,
    val title: String,
    val folded: Boolean = false,
) {
    PINNED("pinned", "Pinned"),
    WAITING("waiting", "Waiting on you"),
    REVIEW("review", "Ready for review"),
    WORKING("working", "Working"),
    LANDING("landing", "Landing"),
    IDLE("idle", "Idle"),
    SUGGESTED("suggested", "Suggested"),
    RESOLVED("resolved", "Resolved", folded = true),
    ARCHIVED("archived", "Archived", folded = true),
}

internal const val STARTS_LATER = "Starts when there is room"

internal enum class ThreadState(val group: ThreadGroup) {
    WAITING(ThreadGroup.WAITING),
    REVIEW(ThreadGroup.REVIEW),
    WORKING(ThreadGroup.WORKING),
    QUEUED(ThreadGroup.WORKING),
    LANDING(ThreadGroup.LANDING),
    IDLE(ThreadGroup.IDLE),
    SUGGESTED(ThreadGroup.SUGGESTED),
    RESOLVED(ThreadGroup.RESOLVED),
    ARCHIVED(ThreadGroup.ARCHIVED),
    IN_ARCHIVED_PROJECT(ThreadGroup.ARCHIVED),
}

internal class ThreadSession(val id: String, val session: EntityData.Session) {
    val asks
        get() = session.state == SessionState.NEEDS_YOU && session.archivedAt == null

    val at
        get() = session.request?.at ?: session.lastActivity
}

private val oldestFirst = compareBy<ThreadSession>({ it.at }, { it.id })

private val shownStates =
    mapOf(
        MissionThreadState.ARCHIVED to ThreadState.ARCHIVED,
        MissionThreadState.RESOLVED to ThreadState.RESOLVED,
        MissionThreadState.QUEUED to ThreadState.QUEUED,
        MissionThreadState.SUGGESTED to ThreadState.SUGGESTED,
        MissionThreadState.WAITING to ThreadState.WAITING,
        MissionThreadState.WORKING to ThreadState.WORKING,
        MissionThreadState.LANDING to ThreadState.LANDING,
        MissionThreadState.REVIEW to ThreadState.REVIEW,
        MissionThreadState.IDLE to ThreadState.IDLE,
    )

internal val EntityData.MissionThread.shownState
    get() =
        if (on != null && state == MissionThreadState.ARCHIVED) ThreadState.IN_ARCHIVED_PROJECT
        else shownStates.getValue(state)

/** On which computer the thread runs, such as "On Desk". */
internal val ThreadElsewhere.place
    get() = "On ${name.oneLine()}${if (unreachable) ", which is away" else ""}"

/** The thread [id] of the project [mission], as the server lists it now. */
internal fun DirectorySnapshot.threadOf(mission: String, id: String) =
    missionThread(id)?.takeIf { it.mission == mission }

/** One part of a project with the sessions that work on it. */
internal class MissionThread(
    val part: MissionPart,
    /** The id of its own session, also when the directory does not list it. */
    val own: String?,
    val session: EntityData.Session?,
    sessions: List<ThreadSession>,
    /** What the coordinator asks about it. */
    val asks: List<MissionAsk>,
    /** Null for a thread at rest that the server does not list any more. */
    private val listed: EntityData.MissionThread?,
    /** Whether a pause cut off its own session, which did nothing since. */
    private val isCutOff: Boolean = false,
    /** The other computer that it runs on, or null for one that runs here. */
    val on: ThreadElsewhere? = null,
    inArchive: Boolean = false,
) {
    val id
        get() = part.id

    val title = listed?.title ?: part.title

    /** Null while the server does not list it. */
    val origin = listed?.origin

    /** The sessions that wait for an answer, the longest waiting first. */
    val requests = sessions.filter { it.asks }.sortedWith(oldestFirst)

    private val live =
        (sessions.map { it.session } + listOfNotNull(session)).filter { it.archivedAt == null }
    private val asking = live.filter { it.state == SessionState.NEEDS_YOU }
    private val works = live.any { it.state == SessionState.WORKING || it.hold != null }
    private val stopsAtLimit = session?.state == SessionState.ERROR && session.limitAction != null
    private val failed = session?.state == SessionState.ERROR && !stopsAtLimit
    private val queues =
        session != null && session.state != SessionState.STOPPED && (session.queue?.count ?: 0) > 0

    private val workedOut =
        when {
            own != null && (session == null || session.archivedAt != null) -> ThreadState.ARCHIVED
            on != null && inArchive -> ThreadState.IN_ARCHIVED_PROJECT
            part.state == PartState.DONE && !works && asking.isEmpty() -> ThreadState.RESOLVED
            own == null && on == null -> ThreadState.SUGGESTED
            failed || asking.isNotEmpty() || asks.any { !it.look } -> ThreadState.WAITING
            works || stopsAtLimit || queues -> ThreadState.WORKING
            session?.pullRequest?.state == "open" || asks.isNotEmpty() -> ThreadState.REVIEW
            else -> ThreadState.IDLE
        }

    val state = listed?.shownState ?: workedOut

    private val isPutAway = own == null && state == ThreadState.ARCHIVED

    /** Whether it is a suggestion, a planned part, or one that waits in line or was put away. */
    val isNotStarted =
        own == null && (state == ThreadState.SUGGESTED || state == ThreadState.QUEUED || isPutAway)

    /** One line of the server about it, or why it could not start. */
    val about = listed?.about?.ifBlank { null }

    val keepsAsks = workedOut == ThreadState.WAITING || workedOut == ThreadState.REVIEW

    val group =
        if (session?.pinnedAt != null && !state.group.folded) ThreadGroup.PINNED else state.group

    /** When it was last active, in milliseconds since the epoch. */
    val active =
        session?.lastActivity?.takeIf { state != ThreadState.RESOLVED }
            ?: listed?.takeIf { it.on != null }?.since
            ?: part.updatedAt

    /** Since when it waits for the person, or else when it was last active. */
    val since =
        if (state != ThreadState.WAITING) active
        else (requests.map { it.at } + asks.filter { !it.look }.map { it.at }).minOrNull() ?: active

    val unread
        get() = session?.unread == true && state != ThreadState.RESOLVED

    val linked = session?.linked()?.takeUnless { it.issuesOnly || state == ThreadState.RESOLVED }

    /** What stands below its name, or null when there is nothing to say. */
    fun line(): Status? {
        val place = on?.place ?: return ownLine()
        val own = ownLine() ?: return Status(place, ColorTokens.textMuted)
        return own.copy(words = "$place · ${own.words}")
    }

    private fun ownLine(): Status? {
        if (state == ThreadState.RESOLVED) return null
        val suggestion = listed?.suggestion
        if (state == ThreadState.QUEUED)
            return Status(
                if (suggestion.isStarting) "Starting" else STARTS_LATER,
                ColorTokens.textMuted,
            )
        if (isPutAway) return Status(PUT_AWAY_LINE, ColorTokens.textMuted)
        if (state == ThreadState.SUGGESTED && about != null)
            return Status(
                about.oneLine(),
                if (suggestion?.failed == true) ColorTokens.statusError else ColorTokens.textMuted,
            )
        val asks = requests.firstOrNull()?.session ?: asking.firstOrNull()
        val words =
            session?.line?.text?.oneLine()?.ifBlank { null }
                ?: part.note.oneLine().ifBlank { null }
                ?: part.pulls.joinToString { "#$it" }.ifEmpty { null }
        return with(ColorTokens) {
            when {
                asks != null -> Status(asks.saying().orEmpty(), statusApprBadgeFg)
                failed -> Status("Stopped with an error", statusError)
                isCutOff -> Status(STOPPED_BY_PAUSE, textMuted)
                stopsAtLimit -> Status("Waits for the usage limit", textMuted)
                session?.state == SessionState.STOPPED -> Status("Stopped", textMuted)
                else -> words?.let { Status(it, textMuted) }
            }
        }
    }

    /** What a screen reader says for its row. */
    fun label(now: Long): String {
        val age = lasting(now - since).let { if (it == JUST_NOW) it else "$it ago" }
        return listOfNotNull(
                title.oneLine(),
                state.group.title.lowercase(),
                line()?.words,
                "unread".takeIf { unread },
                linked?.label,
                age.takeIf { state != ThreadState.SUGGESTED },
            )
            .joinToString { revealHidden(it).text }
    }
}

internal class MissionThreads(
    /** In the order of the plan, and then those that were put away. */
    val threads: List<MissionThread>,
    /** The session of the coordinator while it asks for something. */
    val coordinator: ThreadSession?,
    /** The other sessions that wait for an answer and belong to no thread. */
    val strays: List<ThreadSession>,
    /** What the coordinator asks that names no thread. */
    val asks: List<MissionAsk>,
)

private fun List<ThreadSession>.own() = filter {
    it.session.parent == null
}
    .maxWithOrNull(compareBy({ it.session.created }, { it.id }))

/** Whether the part with these sessions works, as far as they can tell without its plan. */
internal fun List<ThreadSession>.works(): Boolean {
    val own = own()
    val part = MissionPart("", "", PartState.WORKING, "", own?.id, emptyList(), 0)
    return MissionThread(part, own?.id, own?.session, this, emptyList(), null).state ==
        ThreadState.WORKING
}

/** The id of the thread that each ask is about, by the id of the ask. */
internal fun MissionDetail.partsAsked(directory: DirectorySnapshot): Map<String, String> {
    val threads = missionThreads(this, directory).threads
    return buildMap { for (thread in threads) for (ask in thread.asks) put(ask.id, thread.id) }
}

/** The threads of a project, with one pass over the sessions of the [directory]. */
internal fun missionThreads(detail: MissionDetail, directory: DirectorySnapshot): MissionThreads {
    val mission = detail.mission.id
    val byPart = HashMap<String?, MutableList<ThreadSession>>()
    val parts = detail.parts.mapTo(HashSet()) { it.id }
    val putAway = mutableListOf<MissionThread>()
    for (entity in directory.entities.values) {
        val thread = entity.data as? EntityData.MissionThread
        if (thread != null && thread.isPutAwayFrom(mission) && entity.id !in parts)
            putAway +=
                MissionThread(thread.part(entity.id), null, null, emptyList(), emptyList(), thread)
        val session = entity.data as? EntityData.Session ?: continue
        val of = session.mission?.takeIf { it.id == mission } ?: continue
        byPart.getOrPut(of.part) { mutableListOf() } += ThreadSession(entity.id, session)
    }
    val partOf = HashMap<String, String>()
    val cutOff = directory.mission(mission)?.cutOff.orEmpty()
    for (part in detail.parts) {
        part.session?.let { partOf[it] = part.id }
        for (one in byPart[part.id].orEmpty()) partOf[one.id] = part.id
    }
    val asks =
        detail.asks.groupBy { ask -> ask.part?.takeIf { it in parts } ?: partOf[ask.session] }
    val threads =
        detail.parts.map { part ->
            val listed = directory.threadOf(mission, part.id)
            val on = if (listed != null) listed.on else part.on
            val sessions = if (on == null) byPart[part.id].orEmpty() else emptyList()
            val own = if (listed != null) listed.session else part.session ?: sessions.own()?.id
            val session = own?.let(directory::session)?.data as? EntityData.Session
            MissionThread(
                part,
                own,
                session,
                sessions,
                asks[part.id].orEmpty(),
                listed,
                own in cutOff || on?.let { cutOff.any(it::isSession) } == true,
                on,
                detail.mission.archivedAt != null,
            )
        }
    val others =
        byPart
            .filterKeys { it !in parts }
            .flatMap { (_, sessions) -> sessions.filter { it.asks } }
            .sortedWith(oldestFirst)
    val coordinator = directory.mission(mission)?.session ?: detail.mission.session
    return MissionThreads(
        if (putAway.isEmpty()) threads else threads + putAway,
        others.find { it.id == coordinator },
        others.filter { it.id != coordinator },
        asks[null].orEmpty(),
    )
}

/** The project itself leaves out a suggestion that was put away. */
private fun EntityData.MissionThread.isPutAwayFrom(id: String) =
    mission == id && session == null && state == MissionThreadState.ARCHIVED

private fun EntityData.MissionThread.part(id: String) =
    MissionPart(id, title, PartState.NEXT, "", null, emptyList(), since)

/** What the list draws by itself. The key stays while it moves to another group. */
internal sealed interface ThreadItem {
    val key: String

    class Heading(val group: ThreadGroup, val count: Int, val open: Boolean) : ThreadItem {
        override val key = "threads-$group"
    }

    class Thread(val thread: MissionThread) : ThreadItem {
        override val key = "thread-${thread.id}"
    }

    /** A request of a session, which stands below its [thread] if it has one. */
    class Request(val asking: ThreadSession, val thread: MissionThread?) : ThreadItem {
        override val key = "request-${asking.id}"
    }

    /** An ask of the coordinator about [thread], which may stand [below] it. */
    class Asked(val ask: MissionAsk, val thread: MissionThread?, val below: Boolean) : ThreadItem {
        override val key = "ask-${ask.id}"
    }

    class Coordinator(val at: Long) : ThreadItem {
        override val key = "coordinator-asks"
    }
}

/** A row with what stands below it. */
internal class ThreadRow(val at: Long, val id: String, val items: List<ThreadItem>)

internal class ThreadSection(val group: ThreadGroup, val rows: List<ThreadRow>) {
    /** Whether it is open until the person folds it. A request is never folded away by itself. */
    fun opens(archived: Boolean) =
        !group.folded ||
            archived && group == ThreadGroup.ARCHIVED ||
            rows.any { row -> row.items.any { it is ThreadItem.Request } }
}

private fun MissionThread.row(): ThreadRow {
    val items = buildList {
        add(ThreadItem.Thread(this@row))
        for (asking in requests) add(ThreadItem.Request(asking, this@row))
        if (keepsAsks) for (ask in asks) add(ThreadItem.Asked(ask, this@row, below = true))
    }
    return ThreadRow(if (group == ThreadGroup.WAITING) since else active, id, items)
}

private fun MissionAsk.row(thread: MissionThread?) =
    ThreadRow(at, id, listOf(ThreadItem.Asked(this, thread, below = false)))

/** The groups that have rows. */
internal fun MissionThreads.sections(): List<ThreadSection> {
    val rows = ThreadGroup.entries.associateWith { mutableListOf<ThreadRow>() }
    fun add(group: ThreadGroup, row: ThreadRow) = rows.getValue(group).add(row)
    fun add(ask: MissionAsk, thread: MissionThread?) =
        add(if (ask.look) ThreadGroup.REVIEW else ThreadGroup.WAITING, ask.row(thread))
    for (thread in threads) {
        add(thread.group, thread.row())
        if (!thread.keepsAsks) for (ask in thread.asks) add(ask, thread)
    }
    for (ask in asks) add(ask, null)
    for (stray in strays) add(
        ThreadGroup.WAITING,
        ThreadRow(stray.at, stray.id, listOf(ThreadItem.Request(stray, null))),
    )
    coordinator?.let {
        add(ThreadGroup.WAITING, ThreadRow(it.at, it.id, listOf(ThreadItem.Coordinator(it.at))))
    }
    val longestFirst = compareBy<ThreadRow>({ it.at }, { it.id })
    val latestFirst = compareByDescending<ThreadRow> { it.at }.thenBy { it.id }
    return rows.mapNotNull { (group, all) ->
        val sorted =
            when (group) {
                ThreadGroup.SUGGESTED -> all
                ThreadGroup.WAITING -> all.sortedWith(longestFirst)
                else -> all.sortedWith(latestFirst)
            }
        if (all.isEmpty()) null else ThreadSection(group, sorted)
    }
}

/** An item of the list, the group it stands in now and the time that orders its row there. */
internal class ShownThread(val group: ThreadGroup, val at: Long, val item: ThreadItem)

/** The [open] groups with their rows, and the others with only their heading. */
internal fun List<ThreadSection>.shown(open: Set<ThreadGroup>) = flatMap { section ->
    val opened = section.group in open
    val heading = ThreadItem.Heading(section.group, section.rows.size, opened)
    val rows = if (opened) section.rows else emptyList()
    listOf(ShownThread(section.group, 0, heading)) +
        rows.flatMap { row -> row.items.map { ShownThread(section.group, row.at, it) } }
}
