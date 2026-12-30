package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionDetail
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import kotlinx.coroutines.flow.combine

/** How a thread stands now. */
@Immutable
internal data class ThreadFace(
    val title: String,
    /** Null while it is not known, and for a thread that the project does not have. */
    val state: ThreadState? = null,
    /** Whether the person stopped it, and it rests since. */
    val stopped: Boolean = false,
    /** The session to open, or null when the computer lists none. */
    val session: String? = null,
    /** Whether something can be done to it, so that holding its line opens a menu. */
    val hasMenu: Boolean = false,
    /** On which other computer it runs, such as "On Desk", or null for one that runs here. */
    val place: String? = null,
)

/**
 * The threads of the project [mission] as the lines of its chat show them. Each line reads only the
 * state of its own thread.
 */
@Stable
internal class ChatThreads(
    private val machine: MachineSessions,
    val mission: String,
    val menu: ThreadMenuPlace,
    val open: (String) -> Unit,
    openRules: () -> Unit,
) {
    val rules = ChatRules(machine, mission, openRules)

    private val faces = mutableMapOf<ThreadMention, MutableState<ThreadFace>>()
    private val firsts = mutableMapOf<Long, MutableState<Boolean>>()
    private val shown = mutableListOf<String>()

    /** Whether the computer is away, so that nothing here moves. */
    var still by mutableStateOf(machine.connection == null)
        private set

    /** Whether a line on the page names a thread that only the project itself knows. */
    var needsProject by mutableStateOf(false)
        private set

    private val directory
        get() = machine.shownDirectory()

    private val detail
        get() = machine.missions.desk(mission).detail

    fun face(thread: ThreadMention): State<ThreadFace> =
        faces.getOrPut(thread) {
            mutableStateOf(directory.face(mission, thread, detail, machine::hasThreadMenu))
        }

    /** Whether no thread of the project began before [since]. False while that is not known. */
    fun areFirst(since: Long): State<Boolean> =
        firsts.getOrPut(since) { mutableStateOf(directory.beganAfter(mission, since)) }

    /** Tells that a line names the thread [id] until the returned function is called. */
    fun show(id: String): () -> Unit {
        shown += id
        lookFor(directory, listOf(id))
        return { shown -= id }
    }

    private fun lookFor(directory: DirectorySnapshot, ids: List<String>) {
        if (directory.cursor != null && ids.any { directory.threadOf(mission, it) == null })
            needsProject = true
    }

    fun observe() {
        val directory = directory
        val detail = detail
        still = machine.connection == null
        rules.observe()
        val threads = lazy { detail?.let { missionThreads(it, directory).threads }.orEmpty() }
        for ((thread, face) in faces) face.value =
            directory.face(mission, thread, threads, machine::hasThreadMenu)
        for ((since, first) in firsts) first.value = directory.beganAfter(mission, since)
        lookFor(directory, shown)
    }
}

internal fun DirectorySnapshot.face(
    mission: String,
    thread: ThreadMention,
    detail: MissionDetail?,
    hasMenu: (ThreadNow) -> Boolean = { false },
) =
    face(
        mission,
        thread,
        lazy { detail?.let { missionThreads(it, this).threads }.orEmpty() },
        hasMenu,
    )

private fun DirectorySnapshot.face(
    mission: String,
    thread: ThreadMention,
    threads: Lazy<List<MissionThread>>,
    hasMenu: (ThreadNow) -> Boolean,
): ThreadFace {
    fun listed(id: String?) = id?.takeIf { session(it) != null }
    val now = threadOf(mission, thread.id)
    val read = if (now == null) threads.value.find { it.id == thread.id } else null
    val state = now?.shownState ?: read?.state
    val own = listed(now?.session ?: read?.own)
    val works = own?.let { session(it)?.data as? EntityData.Session }
    return ThreadFace(
        now?.title ?: read?.title ?: thread.title,
        state,
        state == ThreadState.IDLE && works?.state == SessionState.STOPPED,
        own ?: listed(thread.session),
        (listedThread(mission, thread.id) ?: read?.now(mission))?.let(hasMenu) == true,
        (if (now != null) now.on else read?.on)?.place,
    )
}

private fun DirectorySnapshot.beganAfter(id: String, since: Long): Boolean {
    val mission = mission(id)?.takeIf { it.archivedAt == null } ?: return false
    val threads =
        entities.values.mapNotNull { entity ->
            (entity.data as? EntityData.MissionThread)?.takeIf { it.mission == id }
        }
    return threads.size >= mission.total &&
        threads.all { (it.session == null && it.on == null) || it.createdAt > since }
}

/** The threads of the chat with a coordinator, or null in every other conversation. */
internal val LocalChatThreads = staticCompositionLocalOf<ChatThreads?> { null }

/** Follows the threads of the project [mission] while its chat is open. */
@Composable
internal fun rememberChatThreads(
    machine: MachineSessions,
    mission: String?,
    openSession: ((String) -> Unit)?,
): ChatThreads? {
    if (mission == null) return null
    val open by rememberUpdatedState(openSession)
    val settings by rememberUpdatedState(LocalSettingsPlace.current)
    val menu = rememberThreadMenu()
    val threads =
        remember(machine, mission, menu) {
            ChatThreads(machine, mission, menu, { id -> open?.invoke(id) }) {
                settings?.openSettings(
                    machine.machineId,
                    mission,
                    SettingsSection.RULES,
                    RULES_PAGE,
                )
            }
        }
    ThreadMenu(machine, mission, menu, marksRead = false, threads.open)
    LaunchedEffect(threads) {
        combine(
                machine.link.directory.snapshot,
                machine.link.state,
                snapshotFlow {
                    machine.missions.desk(mission).detail to machine.missions.threads.features
                },
            ) { _, _, _ ->
            }
            .collect { threads.observe() }
    }
    val reads = threads.needsProject && !threads.still
    DisposableEffect(threads, reads) {
        val close = if (reads) machine.missions.open(mission) else null
        onDispose { close?.invoke() }
    }
    return threads
}
