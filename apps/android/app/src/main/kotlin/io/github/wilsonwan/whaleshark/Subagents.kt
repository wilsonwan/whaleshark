package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import kotlinx.coroutines.launch

internal enum class SubagentState(val words: String) {
    ASKS("Needs you"),
    RUNNING("Running"),
    DONE("Done"),
    FAILED("Failed"),
    STOPPED("Stopped"),
}

internal val ItemContent.Subagent.state
    get() =
        when (status) {
            SubagentStatus.RUNNING -> SubagentState.RUNNING
            SubagentStatus.DONE -> SubagentState.DONE
            SubagentStatus.FAILED -> SubagentState.FAILED
            SubagentStatus.STOPPED -> SubagentState.STOPPED
        }

internal val EntityData.Session.subagentState
    get() =
        when {
            state == SessionState.NEEDS_YOU -> SubagentState.ASKS
            state == SessionState.WORKING || hold != null -> SubagentState.RUNNING
            state == SessionState.ERROR -> SubagentState.FAILED
            state == SessionState.STOPPED -> SubagentState.STOPPED
            else -> SubagentState.DONE
        }

/** The run of a session of its own carries that session's agent where others say what was asked. */
internal fun ItemContent.Subagent.title(agents: Set<String>): String {
    val asked = description.ifBlank { task.orEmpty() }.oneLine()
    val own = name?.oneLine().orEmpty()
    if (on != null || model == description) return own.ifEmpty { asked }.ifEmpty { "Subagent" }
    return if (asked.isEmpty() || own.isNotEmpty() && description in agents)
        own.ifEmpty { "Subagent" }
    else asked
}

internal sealed interface Subagent {
    val key: String
    val state: SubagentState

    /** One with a session of its own, which holds its steps. */
    data class Child(val row: SessionRow) : Subagent {
        override val key
            get() = row.id

        override val state
            get() = row.session.subagentState
    }

    /** One inside its parent, known only by what the parent's conversation tells. */
    data class Task(val item: TimelineItem, val content: ItemContent.Subagent) : Subagent {
        override val key
            get() = item.id

        override val state
            get() = content.state
    }
}

private const val DEEPEST = 8

/** The sessions above [id], the nearest first, or null when they lead back to themselves. */
internal fun parents(id: String, parentOf: (String) -> String?): List<String>? {
    val above = mutableListOf<String>()
    var next = parentOf(id)
    while (next != null) {
        if (above.size == DEEPEST || next == id || next in above) return null
        above += next
        next = parentOf(next)
    }
    return above
}

internal fun DirectorySnapshot.parentOf(id: String) =
    (session(id)?.data as? EntityData.Session)?.parent

/** Every session that [id] or one of its subagents started, the last active first. */
internal fun DirectorySnapshot.subagents(id: String): List<SessionRow> =
    entities.values
        .filter { entity ->
            (entity.data as? EntityData.Session)?.parent != null &&
                parents(entity.id, ::parentOf)?.contains(id) == true
        }
        .mapNotNull(::sessionRow)
        .sortedWith(compareByDescending<SessionRow> { it.session.lastActivity }.thenBy { it.id })

internal fun String.runTitle(): String {
    val limit = ProtocolLimits.MAX_SUBAGENT_NAME_LENGTH
    val title = oneLine()
    if (title.codePointCount(0, title.length) <= limit) return title
    return title.substring(0, title.offsetByCodePoints(0, limit - 1)) + "…"
}

internal fun ItemContent.Subagent.matchingChildren(
    parent: String,
    children: List<SessionRow>,
    forBackground: Boolean = false,
): Sequence<SessionRow> {
    if (on != null) return emptySequence()
    val direct = children.asSequence().filter { it.session.parent == parent }
    if (child != null) return direct.filter { it.id == child }
    val title = name?.oneLine()?.takeIf { it.isNotBlank() } ?: return emptySequence()
    val sameAgent = direct.filter { it.session.agent == description }
    if (forBackground) {
        val prefix = title.removeSuffix("…")
        return sameAgent.filter {
            prefix.isNotBlank() && it.session.title.oneLine().startsWith(prefix)
        }
    }
    return sameAgent.filter { it.session.title.runTitle() == title }
}

/** Those that wait for the person come first, then those that run, then the rest. */
internal fun subagentList(
    session: String,
    children: List<SessionRow>,
    runs: List<Subagent.Task>,
): List<Subagent> {
    val tasks =
        runs
            .filter { it.content.matchingChildren(session, children).singleOrNull() == null }
            .sortedByDescending { it.item.seq }
            .distinctBy { it.identity }
    return (children.map { Subagent.Child(it) } + tasks).sortedBy {
        minOf(it.state, SubagentState.DONE)
    }
}

internal fun runningSubagents(count: Int) =
    when (count) {
        0 -> null
        1 -> "1 subagent running"
        else -> "$count subagents running"
    }

/**
 * Puts a session of a subagent under the listed one it works for. It stays in the list only while
 * it needs the person itself.
 */
internal fun List<HomeRow>.nested(): List<HomeRow> {
    if (none { it.row.session.parent != null }) return this
    val byKey = filter { it.row.session.archivedAt == null }.associateBy { it.key }
    val running = mutableMapOf<String, Int>()
    val kept = filter { row ->
        if (row.row.session.parent == null || row.row.session.archivedAt != null) return@filter true
        fun key(id: String) = "${row.connection}/$id"
        val listed =
            parents(row.row.id) { byKey[key(it)]?.row?.session?.parent }
                .orEmpty()
                .map(::key)
                .filter { it in byKey }
        val state = row.row.session.subagentState
        if (state == SubagentState.RUNNING)
            for (parent in listed) running[parent] = (running[parent] ?: 0) + 1
        listed.isEmpty() || state == SubagentState.ASKS
    }
    return kept.map { row ->
        val count = running[row.key] ?: return@map row
        row.copy(row = row.row.copy(subagents = count))
    }
}

/**
 * The row that each of these stands below, by its key: that of the session of another computer that
 * started it, in the same section. One that needs the person stands by itself, as a subagent does.
 */
internal fun List<HomeRow>.starters(across: SessionsAcross, now: Long): Map<String, HomeRow> {
    val listed = associateBy { it.at }
    return buildMap {
        for (row in this@starters) {
            if (row.asks) continue
            val above = across.above(row.at).orEmpty().mapNotNull(listed::get)
            val section = row.row.session.section(now)
            val place = above.lastOrNull { it.row.session.section(now) == section }
            if (place != null) put(row.key, place)
        }
    }
}

/** The stops that the person asked for, by the key of what stops. */
@Stable
internal class Stops(private val machine: MachineSessions) {
    private val running = mutableStateMapOf<String, Unit>()
    private val problems = mutableStateMapOf<String, String>()

    fun stopping(key: String) = key in running

    fun problem(key: String) = problems[key]

    /** Stops it [on] the computer where it runs. */
    fun stop(
        key: String,
        on: MachineSessions = machine,
        stop: suspend SessionActions.Writes.() -> SessionResult<Unit>,
    ) {
        val connection = on.connection ?: return
        if (key in running) return
        running[key] = Unit
        problems -= key
        machine.scope.launch {
            try {
                val result = on.actions.write(connection, stop)
                if (result is SessionResult.Failure) problems[key] = result.message
            } finally {
                running -= key
            }
        }
    }
}

private const val PAGES_PER_LOOK = 5

/**
 * What the person did with the subagents of one conversation, and the older ones found for them.
 */
@Stable
internal class SubagentBook(private val machine: MachineSessions, val session: String) {
    val stops = Stops(machine)

    var older by mutableStateOf<List<TimelineItem>>(emptyList())
        private set

    var looking by mutableStateOf(false)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    private var next by mutableStateOf<Long?>(null)
    private var ended by mutableStateOf(false)
    private var retryRefresh = false

    fun stopping(subagent: Subagent) = stops.stopping(subagent.key)

    fun problem(subagent: Subagent) = stops.problem(subagent.key)

    fun hasOlder(snapshot: TimelineSnapshot) =
        if (next == null)
            snapshot.newerUntil != null || snapshot.older && snapshot.pageBoundary != null
        else !ended

    fun lookFromLatest(connection: Connected, shown: SubagentsShown) {
        if (shown.timeline.newerUntil != null) lookBack(connection, shown, refresh = next != null)
    }

    /** Reads back until it finds one more, and stops after [PAGES_PER_LOOK] pages without any. */
    fun lookBack(
        connection: Connected,
        shown: SubagentsShown,
        refresh: Boolean = problem != null && retryRefresh,
    ) {
        if (looking) return
        looking = true
        problem = null
        machine.scope.launch {
            try {
                val seen = shown.runs.mapTo(HashSet()) { it.key }
                var pages = 0
                var found = false
                while (refresh || !found && !ended && pages++ < PAGES_PER_LOOK) {
                    val before =
                        if (refresh) null
                        else
                            next
                                ?: shown.timeline.pageBoundary.takeIf {
                                    shown.timeline.newerUntil == null
                                }
                    when (val page = machine.actions.timelinePage(connection, session, before)) {
                        is SessionResult.Failure -> {
                            retryRefresh = refresh
                            problem = page.message
                            return@launch
                        }
                        is SessionResult.Success -> {
                            val items = page.value.items
                            val more = items.mapNotNull { item ->
                                (item.content as? ItemContent.Subagent)?.let {
                                    Subagent.Task(item, it)
                                }
                            }
                            older = (more.map { it.item } + older).distinctBy { it.id }
                            if (refresh) return@launch
                            found = more.any { it.key !in seen && shown.childOf(it) == null }
                            next = items.firstOrNull()?.seq ?: before
                            ended = !page.value.older || items.isEmpty()
                        }
                    }
                }
            } finally {
                looking = false
            }
        }
    }
}
