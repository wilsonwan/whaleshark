package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.vector.ImageVector
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.CHECKED_SESSION_ACTIONS
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_MOVES
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREADS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_NAMES
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.SUGGEST_NAME
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.TitleWriter
import io.github.wilsonwan.whaleshark.protocol.sessionTitle
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.launch

/** What the person can do to a thread of a project. */
internal enum class ThreadAct(override val label: String, override val icon: ImageVector) :
    SwipeChoice {
    RESOLVE("Resolve", LineIcons.check),
    REOPEN("Open again", LineIcons.rotateCcw),
    RENAME("Rename", LineIcons.pencil),
    PIN("Pin", LineIcons.pin),
    UNPIN("Unpin", LineIcons.pin),
    READ("Mark as read", LineIcons.circleCheck),
    UNREAD("Mark as unread", LineIcons.circleDot),
    SUGGEST("Suggest a new name", LineIcons.wandSparkles),
    TAKE_OUT("Take out of the project", LineIcons.logOut);

    /** Says that it could not be done to the thread [name]. */
    fun failed(name: String) =
        when (this) {
            RESOLVE -> "Could not resolve $name."
            REOPEN -> "Could not open $name again."
            RENAME -> "Could not rename $name."
            PIN -> "Could not pin $name."
            UNPIN -> "Could not unpin $name."
            READ -> "Could not mark $name as read."
            UNREAD -> "Could not mark $name as unread."
            SUGGEST -> "Could not suggest a new name for $name."
            TAKE_OUT -> "Could not take $name out of the project."
        }
}

internal val endsThread = setOf(ThreadAct.RESOLVE, ThreadAct.REOPEN)
internal val pinsThread = setOf(ThreadAct.PIN, ThreadAct.UNPIN)
internal val marksThread = setOf(ThreadAct.READ, ThreadAct.UNREAD)

/** What keeps a thread from being resolved now. */
internal enum class ThreadHold(val words: String) {
    ASKS("It asks for something else first. Answer that, or stop it."),
    WORKS("It is still at work. Stop it first, or wait."),
}

internal const val STAYS_IN_PROJECT = "It began in this project and stays in it."
private const val MOVED_IN = "moved"

private val EntityData.Session.asks
    get() = state == SessionState.NEEDS_YOU

private val EntityData.Session.asksQuestion
    get() = asks && request?.kind == "question"

private val EntityData.Session.works
    get() =
        state == SessionState.WORKING ||
            hold != null ||
            limitAction != null ||
            (queue?.count ?: 0) > 0 && state != SessionState.STOPPED

/** The thread [id] of a project as it stands now, with the sessions that matter for its actions. */
@Immutable
internal data class ThreadNow(
    val mission: String,
    val id: String,
    val title: String,
    val state: ThreadState,
    /** The id of its own session. */
    val own: String?,
    /** Its own session, or null while the computer does not list it. */
    val session: EntityData.Session?,
    /**
     * Whether it was a session of its own before, so that it can leave the project. Null while that
     * is not known.
     */
    val movedIn: Boolean? = null,
    /** Its sessions that are not archived, with their subagents. */
    val members: List<EntityData.Session> = emptyList(),
) {
    val resolved
        get() = state == ThreadState.RESOLVED

    val hold
        get() =
            when {
                members.any { it.asks && !it.asksQuestion } -> ThreadHold.ASKS
                members.any { it.works } -> ThreadHold.WORKS
                else -> null
            }

    val waitsForAnswer
        get() = members.any { it.asksQuestion }

    /** What can be done to it on a server with these [features], now or once it is at rest. */
    fun offers(
        project: EntityData.Mission?,
        features: Collection<String>,
        suggests: Boolean = false,
    ): List<ThreadAct> = buildList {
        if (project == null || project.archivedAt != null || own == null) return@buildList
        if (state == ThreadState.ARCHIVED || state == ThreadState.SUGGESTED) return@buildList
        if (session?.archivedAt != null) return@buildList
        if (MISSION_THREAD_EDITS in features)
            add(if (resolved) ThreadAct.REOPEN else ThreadAct.RESOLVE)
        if (session == null) return@buildList
        val names = MISSION_THREAD_NAMES in features
        if (names) add(ThreadAct.RENAME)
        if (!resolved) {
            add(if (session.pinnedAt == null) ThreadAct.PIN else ThreadAct.UNPIN)
            add(if (session.unread) ThreadAct.READ else ThreadAct.UNREAD)
        }
        if (names && suggests) add(ThreadAct.SUGGEST)
        if (MISSION_MOVES in features) add(ThreadAct.TAKE_OUT)
    }
}

/**
 * The sessions of each thread of the project [mission] that are not archived, by the id of the
 * thread. A subagent counts for the thread of the session that it belongs to.
 */
internal fun DirectorySnapshot.threadMembers(
    mission: String
): Map<String, List<EntityData.Session>> {
    val found = mutableMapOf<String, MutableList<EntityData.Session>>()
    for (entity in entities.values) {
        val session = entity.data as? EntityData.Session ?: continue
        if (session.archivedAt != null) continue
        val of = session.mission
        val part =
            if (of != null) of.part.takeIf { of.id == mission }
            else if (session.parent == null) null
            else missionOf(entity.id)?.takeIf { it.mission == mission }?.part
        if (part != null) found.getOrPut(part) { mutableListOf() } += session
    }
    return found
}

private fun DirectorySnapshot.liveSession(id: String?) = id?.let {
    session(it)?.data as? EntityData.Session
}

private fun ThreadNow.with(members: List<EntityData.Session>?): ThreadNow {
    val all = members.orEmpty()
    val counted = session?.takeIf { it.archivedAt == null && it !in all }
    return copy(members = all + listOfNotNull(counted))
}

internal fun MissionThread.now(
    mission: String,
    members: Map<String, List<EntityData.Session>> = emptyMap(),
) =
    ThreadNow(mission, id, title, state, own, session, origin?.let { it == MOVED_IN })
        .with(members[id])

/** The thread as the server lists it, without its other sessions. Null when it lists none. */
internal fun DirectorySnapshot.listedThread(mission: String, id: String): ThreadNow? =
    threadOf(mission, id)?.let {
        ThreadNow(
            mission,
            id,
            it.title,
            it.shownState,
            it.session,
            liveSession(it.session),
            it.origin == MOVED_IN,
        )
    }

/** The thread [id] of the project [mission] as it is known now, or null while it is not. */
internal fun MachineSessions.threadNow(mission: String, id: String): ThreadNow? {
    val directory = shownDirectory()
    val listed = directory.listedThread(mission, id)
    if (listed != null) return listed.with(directory.threadMembers(mission)[id])
    val detail = missions.desk(mission).detail ?: return null
    return missionThreads(detail, directory)
        .threads
        .find { it.id == id }
        ?.now(mission, directory.threadMembers(mission))
}

/** Whether the server can write a new name for [session] now. */
internal fun MachineSessions.canSuggest(
    connection: Connected,
    session: EntityData.Session,
    apiReady: Boolean,
): Boolean {
    if (SUGGEST_NAME !in connection.features || sessionTitle(session.title) == null) return false
    val agent =
        when (val writer = serverSettings.current?.titleWriter) {
            TitleWriter.Api -> return apiReady
            is TitleWriter.Chosen -> writer.agent
            TitleWriter.Session -> session.agent
            TitleWriter.Unknown,
            null -> return false
        }
    return titleAgentProblem(agents.agent(connection, agent)) == null
}

private val doneSoFar = AtomicLong()

/** Counts what can be undone on all computers, so that the newest of it is known. */
internal fun nextDone() = doneSoFar.incrementAndGet()

/** What was done last to a thread and can be taken back. */
internal sealed class ThreadDone(val mission: String, val thread: String) {
    val order = nextDone()

    /** Whether the computer said since that it is so. */
    var known = false

    abstract val text: String

    abstract fun holds(now: ThreadNow): Boolean

    /** Whether somebody changed it since. Until the computer told of it, that cannot be known. */
    open fun isOver(now: ThreadNow) = known && !holds(now)

    class Resolved(now: ThreadNow) : ThreadDone(now.mission, now.id) {
        override val text = "Resolved ${now.name}."
        val closedQuestion = now.waitsForAnswer

        override fun holds(now: ThreadNow) = now.resolved
    }

    class Named(now: ThreadNow, val name: String) : ThreadDone(now.mission, now.id) {
        val before = now.title
        override val text = "Renamed to ${quoted(name)}."

        override fun holds(now: ThreadNow) = now.title == name

        override fun isOver(now: ThreadNow) = super.isOver(now) || now.title !in setOf(before, name)
    }

    /** It goes on as [session], which the project does not list any more. */
    class Left(val now: ThreadNow, val session: String) : ThreadDone(now.mission, now.id) {
        override val text = "${now.name} left the project."

        override fun holds(now: ThreadNow) = false
    }
}

private fun quoted(name: String) = "\u201c${revealHidden(name.oneLine()).text}\u201d"

private val ThreadNow.name
    get() = quoted(title)

/** A name that the person gave a thread, on its way to the server. */
internal class ThreadNaming(val thread: String, val title: String) {
    var busy by mutableStateOf(true)
    var done by mutableStateOf(false)
    var problem by mutableStateOf<String?>(null)
}

private const val NOT_CONNECTED = "Not connected."
private const val NAME_CHANGED = "The name was changed in the meantime."

/** What the person does to the threads of all projects of one connection. */
internal class ThreadActs(private val machine: MachineSessions) {
    private val pending = mutableStateMapOf<String, Unit>()
    private val pages = mutableStateMapOf<String, Int>()
    private val moved = mutableStateMapOf<Triple<String, String, String?>, Boolean>()

    private val ThreadNow.key
        get() = Triple(mission, id, own)

    fun withOrigin(now: ThreadNow): ThreadNow {
        if (now.movedIn != null) return now
        return moved[now.key]?.let { now.copy(movedIn = it) } ?: now
    }

    /** Older resolved threads can be in the plan but missing from the directory. */
    suspend fun readOrigin(connection: Connected, now: ThreadNow) {
        var before: Long? = null
        while (true) {
            val result = machine.actions.missions(connection, Missions.threads(now.mission, before))
            if (result !is SessionResult.Success) return
            val page = result.value
            val row = page.threads.find { it.id == now.id }?.thread
            if (row != null) {
                if (row.mission == now.mission && row.session == now.own)
                    moved[now.key] = row.origin == MOVED_IN
                return
            }
            val next = page.next ?: return
            if (before != null && next >= before) return
            before = next
        }
    }

    /** What the server could do when it was connected last. */
    var features by mutableStateOf(emptyList<String>())
        private set

    /** Whether the server can write names with the API that it was given. */
    var apiReady by mutableStateOf(false)

    /** What was done last, until its time is over or it is not so any more. */
    var done by mutableStateOf<ThreadDone?>(null)
        private set

    /** What went wrong, until the person dismisses it. */
    var failure by mutableStateOf<String?>(null)
        private set

    /** The session of the thread that [failure] is about. */
    var failed by mutableStateOf<String?>(null)
        private set

    /** The last name that was given, until its field is closed. */
    var naming by mutableStateOf<ThreadNaming?>(null)
        private set

    fun busy(thread: String) = thread in pending

    fun dismissDone() {
        done = null
    }

    fun dismissFailure() {
        failure = null
    }

    fun forgetNaming() {
        naming = null
    }

    /**
     * Says that the page of the [thread] is on the screen until the returned function is called.
     */
    fun shows(thread: String): () -> Unit {
        pages[thread] = (pages[thread] ?: 0) + 1
        return {
            val left = (pages[thread] ?: 1) - 1
            if (left > 0) pages[thread] = left else pages -= thread
        }
    }

    fun isShown(thread: String) = thread in pages

    fun observe() {
        machine.connection?.let { if (it.features != features) features = it.features }
        val last = done ?: return
        if (last is ThreadDone.Left) {
            val back = machine.shownDirectory().missionOf(last.session)?.mission == last.mission
            if (!back) last.known = true else if (last.known) done = null
            return
        }
        val now = machine.threadNow(last.mission, last.thread)
        if (now == null) {
            if (last.known) done = null
        } else if (last.holds(now)) last.known = true else if (last.isOver(now)) done = null
    }

    fun offers(now: ThreadNow): List<ThreadAct> {
        val connection = machine.connection
        val suggests =
            connection != null &&
                now.session != null &&
                machine.canSuggest(connection, now.session, apiReady)
        return now.offers(machine.shownDirectory().mission(now.mission), features, suggests)
    }

    private fun fail(act: ThreadAct, now: ThreadNow, reason: String) {
        failed = now.own
        failure = "${act.failed(now.name)} $reason"
    }

    /** Does everything but [ThreadAct.RENAME], which needs a name first. */
    fun act(act: ThreadAct, mission: String, thread: String) {
        val now = machine.threadNow(mission, thread)?.let(::withOrigin) ?: return
        if (busy(thread) || act !in offers(now)) return
        val hold = now.hold.takeIf { act == ThreadAct.RESOLVE }
        val connection = machine.connection
        if (connection == null) return fail(act, now, NOT_CONNECTED)
        if (hold != null) return fail(act, now, hold.words)
        if (act == ThreadAct.TAKE_OUT && now.movedIn != true)
            return fail(act, now, STAYS_IN_PROJECT)
        failure = null
        run(thread) {
            val result = send(act, now, connection)
            if (result !is SessionResult.Success)
                return@run fail(act, now, reason(act, now, result))
            if (act == ThreadAct.RESOLVE) tell(ThreadDone.Resolved(now))
            if (act == ThreadAct.TAKE_OUT && now.own != null) tell(ThreadDone.Left(now, now.own))
            val name = result.value as? String
            if (act == ThreadAct.SUGGEST && name != null && name != now.title)
                tell(ThreadDone.Named(now, name))
        }
    }

    private fun run(thread: String, work: suspend () -> Unit) {
        pending[thread] = Unit
        machine.scope.launch {
            try {
                work()
            } finally {
                pending -= thread
            }
        }
    }

    private fun tell(what: ThreadDone) {
        done = what
        observe()
    }

    private suspend fun send(
        act: ThreadAct,
        now: ThreadNow,
        connection: Connected,
    ): SessionResult<*>? {
        if (act in endsThread)
            return machine.actions.missions(
                connection,
                Missions.resolveThread(now.mission, now.id, act == ThreadAct.RESOLVE),
            )
        if (act == ThreadAct.TAKE_OUT)
            return machine.actions.missions(connection, Missions.takeOut(now.mission, now.id))
        val own = now.own ?: return null
        val title = now.session?.title ?: return null
        if (act == ThreadAct.UNREAD) machine.reads.cancelOpening(own)
        return machine.actions.write(connection) {
            when (act) {
                ThreadAct.PIN,
                ThreadAct.UNPIN -> pin(own, act == ThreadAct.PIN)
                ThreadAct.READ -> markRead(own)
                ThreadAct.UNREAD -> markUnread(own)
                else -> suggest(own, title)
            }
        }
    }

    private fun reason(act: ThreadAct, now: ThreadNow, result: SessionResult<*>?): String {
        val refused = result as? SessionResult.Failure ?: return NOT_CONNECTED
        if (act != ThreadAct.RESOLVE || refused.code != "session_busy")
            return refused.missionMessage()
        val hold = machine.threadNow(now.mission, now.id)?.hold
        return (hold ?: ThreadHold.WORKS).words
    }

    private suspend fun rename(
        now: ThreadNow,
        title: String,
        expected: String,
        connection: Connected,
    ): SessionResult<*>? {
        val own = now.own ?: return null
        val checked = CHECKED_SESSION_ACTIONS in connection.features
        return machine.actions.write(connection) {
            rename(
                own,
                title,
                expected.takeIf { sessionTitle(it) == it || checked && it.isEmpty() },
            )
        }
    }

    /** Gives the [thread] the name [title], unless it is not called [shown] any more. */
    fun rename(mission: String, thread: String, title: String, shown: String) {
        val now = machine.threadNow(mission, thread) ?: return
        val connection = machine.connection ?: return
        if (busy(thread) || ThreadAct.RENAME !in offers(now)) return
        val current = ThreadNaming(thread, title)
        naming = current
        if (now.title != shown) {
            current.busy = false
            return
        }
        failure = null
        run(thread) {
            val result = rename(now, title, now.session?.title ?: shown, connection)
            current.busy = false
            if (result is SessionResult.Success) {
                current.done = true
                return@run
            }
            val busy = (result as? SessionResult.Failure)?.code == "session_busy"
            val problem = if (busy) NAME_CHANGED else reason(ThreadAct.RENAME, now, result)
            if (naming === current) current.problem = problem
            else fail(ThreadAct.RENAME, now, problem)
        }
    }

    /** Takes back what was done last. */
    fun undo() {
        val last = done ?: return
        val connection = machine.connection ?: return
        if (busy(last.thread)) return
        if (last is ThreadDone.Left) return bringBack(last, connection)
        val now = machine.threadNow(last.mission, last.thread)
        done = null
        if (now == null || last.isOver(now)) return
        when (last) {
            is ThreadDone.Resolved -> {
                failure = null
                run(last.thread) {
                    val result = send(ThreadAct.REOPEN, now, connection)
                    if (result !is SessionResult.Success)
                        fail(ThreadAct.REOPEN, now, reason(ThreadAct.REOPEN, now, result))
                }
            }
            is ThreadDone.Named -> {
                if (sessionTitle(last.before) == null) return
                failure = null
                run(last.thread) {
                    val result = rename(now, last.before, last.name, connection)
                    if (result !is SessionResult.Success)
                        fail(ThreadAct.RENAME, now, reason(ThreadAct.RENAME, now, result))
                }
            }
            is ThreadDone.Left -> {}
        }
    }

    private fun bringBack(left: ThreadDone.Left, connection: Connected) {
        done = null
        failure = null
        run(left.thread) {
            val call = Missions.addSession(left.mission, left.session)
            val result = machine.actions.missions(connection, call)
            if (result is SessionResult.Failure) {
                failed = left.session
                failure =
                    "Could not move ${left.now.name} back into the project. " +
                        result.missionMessage()
            }
        }
    }
}

/** A thread with what can be done to it now, for a place that shows only this one. */
@Immutable
internal data class ThreadShown(
    val now: ThreadNow,
    val offers: List<ThreadAct>,
    /** Whether something can be done to it at this moment. */
    val able: Boolean,
) {
    fun able(act: ThreadAct) =
        able &&
            when (act) {
                ThreadAct.RESOLVE -> now.hold == null
                ThreadAct.TAKE_OUT -> now.movedIn == true
                else -> true
            }
}

/** Follows the thread [id] of the project [mission]. Null while it is not known. */
@Composable
internal fun rememberThread(
    machine: MachineSessions?,
    mission: String?,
    id: String?,
): ThreadShown? {
    if (machine == null || mission == null || id == null) return null
    val acts = machine.missions.threads
    val connection = machine.link.state.collectAsState().value as? Connected
    val directory = machine.link.directory.snapshot.collectAsState().value
    val detail = machine.missions.desk(mission).detail
    val thread =
        remember(machine, directory, detail, mission, id) { machine.threadNow(mission, id) }
    val reads = connection != null && directory.threadOf(mission, id) == null
    DisposableEffect(machine, mission, reads) {
        val close = if (reads) machine.missions.open(mission) else null
        onDispose { close?.invoke() }
    }
    val now = thread?.let(acts::withOrigin) ?: return null
    val offers = acts.offers(now)
    if (
        now.movedIn == null &&
            ThreadAct.TAKE_OUT in offers &&
            connection != null &&
            MISSION_THREADS in connection.features
    )
        LaunchedEffect(machine, connection, mission, id, now.own) {
            acts.readOrigin(connection, now)
        }
    return ThreadShown(now, offers, connection != null && !acts.busy(id))
}

/** The thread whose own session is [row], or null for every other session. */
@Composable
internal fun rememberOwnThread(machine: MachineSessions?, row: SessionRow?): ThreadShown? {
    val of = row?.session?.takeIf { it.parent == null }?.mission
    return rememberThread(machine, of?.id, of?.part)?.takeIf { it.now.own == row?.id }
}

/** Learns whether the API of the server can write names, while that is who writes them. */
@Composable
internal fun LearnsTitleApi(
    machine: MachineSessions,
    connection: Connected?,
    learned: (Boolean) -> Unit,
) {
    val settings = machine.link.directory.snapshot.collectAsState().value.settings()
    if (connection == null || SUGGEST_NAME !in connection.features) return
    if (settings?.titleWriter != TitleWriter.Api) return
    var ready by
        remember(machine, connection, settings.titleApi, settings.titleKeySet) {
            mutableStateOf(false)
        }
    LaunchedEffect(machine, connection, settings.titleApi, settings.titleKeySet) {
        ready = false
        val state = machine.actions.titleApi(connection)
        ready = state is SessionResult.Success && state.value.canWriteTitles
    }
    // Whoever asks may be made anew while the answer is still the same.
    val now = ready
    SideEffect { learned(now) }
}
