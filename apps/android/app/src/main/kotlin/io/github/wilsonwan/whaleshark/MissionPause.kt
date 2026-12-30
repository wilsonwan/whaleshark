package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.GoneFolder
import io.github.wilsonwan.whaleshark.protocol.MISSION_KEPT_FILES
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.sessions.PAUSED_REFUSAL
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal const val PROJECT_PAUSED_LINE = "This project is paused."
internal const val PROJECT_ARCHIVED_LINE = "This project is archived."
private const val STOPPING_FAILED = "Something could not be stopped."
private const val LINE_LINES = 2
private const val SAID = 1_000L

internal data class ProjectStanding(
    val paused: Boolean,
    val archived: Boolean,
    /** The sessions whose work a pause ended, the coordinator first. */
    val cutOff: List<String>,
    val newsWaiting: Long,
    val session: String?,
)

private val EntityData.Mission.standing
    get() = ProjectStanding(pausedAt != null, archivedAt != null, cutOff, newsWaiting, session)

internal class ProjectPause(
    private val machine: MachineSessions,
    val id: String,
    private val kept: KeptPauses,
) {
    /** Null while the list does not have the project. */
    var standing by mutableStateOf<ProjectStanding?>(null)
        private set

    var connected by mutableStateOf(false)
        private set

    /** An offline bar can wait for a connection. An older server cannot resume the project. */
    val offersResume
        get() = !connected || MISSION_PAUSE in machine.missions.features

    /** Whether nothing in it can be answered or sent now. */
    val holds by derivedStateOf { standing?.run { paused && !archived } == true }

    /** An answer may be refused before the directory reports the pause. */
    fun answerRefusal(message: String? = null) = PAUSED_REFUSAL.takeIf { holds || message == it }

    var busy by mutableStateOf(false)
        private set

    private var failure by mutableStateOf<String?>(null)
    private var failedChange by mutableStateOf<Boolean?>(null)
    val problem
        get() = failure?.let { if (failedChange == true && holds) "$STOPPING_FAILED $it" else it }

    fun observe(directory: DirectorySnapshot) {
        connected = machine.connection != null
        val next = directory.mission(id)?.standing
        val before = standing
        if (next == before) return
        standing = next
        if (next == null) return
        if (next.paused && before?.paused != true || next.archived && before?.archived != true)
            machine.endTalk(id, directory)
        if (before == null) return
        if (
            next.archived != before.archived ||
                next.paused != before.paused && !(next.paused && failedChange == true)
        )
            dismissProblem()
    }

    fun set(paused: Boolean) {
        machine.scope.launch { change(paused) }
    }

    fun retry() {
        failedChange?.let(::set)
    }

    /**
     * Pauses or resumes. The project may be paused although this fails, when something could not be
     * stopped.
     */
    suspend fun change(paused: Boolean): SessionResult<Mission> {
        val result = ask(Missions.pause(id, paused))
        if (result is SessionResult.Failure) {
            failedChange = paused
            failure = result.missionMessage()
        }
        return result
    }

    /** Lets those of the [sessions] go on that the pause stopped, or all of them with null. */
    fun goOn(sessions: List<String>? = null) = later { ask(Missions.goOn(id, sessions)) }

    fun tellNews() = later { ask(Missions.tellNews(id)) }

    fun dismissProblem() {
        failure = null
        failedChange = null
    }

    private fun later(act: suspend () -> SessionResult<*>) {
        machine.scope.launch {
            val result = act()
            if (result is SessionResult.Failure && !holds) failure = result.missionMessage()
        }
    }

    private suspend fun <T> ask(call: SessionCall<T>): SessionResult<T> {
        val connection = machine.connection ?: return SessionResult.Failure("Not connected")
        if (busy) return SessionResult.Failure("Wait until the last change is done.")
        busy = true
        dismissProblem()
        try {
            return machine.actions.missions(connection, call).also {
                val mission = (it as? SessionResult.Success)?.value as? Mission
                if (mission != null) machine.missions.desk(id).took(mission)
            }
        } finally {
            busy = false
        }
    }

    /** Puts away what the pause stopped, until the project is paused again. */
    fun putAway(now: Long) = kept.putAway(machine.machineId, id, now)

    /** Those of [ProjectStanding.cutOff] that the person did not put away. */
    fun stopped(): List<String> {
        val all = standing?.takeIf { !it.paused && !it.archived }?.cutOff.orEmpty()
        return if (!kept.ready || kept.hidden(machine.machineId, id)) emptyList() else all
    }
}

internal class MissionPauses(private val machine: MachineSessions, private val kept: KeptPauses) {
    private val pauses = mutableMapOf<String, ProjectPause>()

    fun of(mission: String) =
        pauses.getOrPut(mission) {
            ProjectPause(machine, mission, kept).also {
                it.observe(machine.shownDirectory())
            }
        }

    fun observe() {
        val directory = machine.shownDirectory()
        kept.forget(machine.machineId) { id ->
            directory.mission(id)?.run { pausedAt != null || cutOff.isEmpty() } == true
        }
        pauses.values.forEach { it.observe(directory) }
    }

    /** That of the project which [session] or the one above it works for. */
    fun holding(session: String) =
        machine.shownDirectory().missionOf(session)?.let { of(it.mission) }
}

@Composable
internal fun PauseBar(pause: ProjectPause) {
    if (!pause.holds) return
    val enabled = pause.connected && !pause.busy
    BarBox("pause-bar") {
        BarLine(PROJECT_PAUSED_LINE, LineIcons.pause, "Resume", "bar-resume", enabled) {
            pause.set(false)
        }
        pause.problem?.let {
            BarLine(it, LineIcons.circleAlert, "Try again", "bar-again", enabled) {
                pause.retry()
            }
        }
        if (pause.busy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(end = 12.dp))
    }
}

@Composable
internal fun BarBox(tag: String, content: @Composable ColumnScope.() -> Unit) {
    val look = LocalLookColors.current
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).testTag(tag),
        shape = boxShape,
        color = look.box,
        border = BorderStroke(1.dp, look.boxLine),
    ) {
        OnBox {
            Column(
                Modifier.padding(start = 16.dp, top = 2.dp, end = 4.dp, bottom = 2.dp),
                content = content,
            )
        }
    }
}

@Composable
internal fun BarLine(
    words: String,
    icon: ImageVector,
    action: String,
    tag: String,
    enabled: Boolean,
    act: () -> Unit,
) =
    FlowRow(
        Modifier.fillMaxWidth(),
        Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.heightIn(min = touchTarget).padding(end = 12.dp),
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                words,
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Action(action, tag, enabled = enabled, look = Look.TONAL, onClick = act)
    }

/**
 * Says under what answers a question that the project of [pause] is paused, with the way out.
 * Nothing while it is not. What answers is off then.
 */
@Composable
internal fun PausedNote(pause: ProjectPause?, modifier: Modifier = Modifier) {
    if (pause?.holds != true) return
    FlowRow(
        modifier.fillMaxWidth().testTag("paused-note"),
        Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            "The project is paused.",
            Modifier.padding(end = 12.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        if (pause.offersResume)
            Chip(
                "Resume",
                "note-resume",
                enabled = pause.connected && !pause.busy,
                filled = true,
            ) {
                pause.set(false)
            }
    }
}

internal fun DirectorySnapshot.pausedProjectOf(session: String) =
    missionOf(session)?.mission?.takeIf {
        val project = mission(it)
        project?.pausedAt != null && project.archivedAt == null
    }

private fun DirectorySnapshot.stoppedName(mission: String, coordinator: String?, id: String) =
    when (id) {
        coordinator -> "the coordinator"
        else -> {
            val session = session(id)?.data as? EntityData.Session
            val thread = session?.mission?.takeIf { it.id == mission }?.part
            (thread?.let { threadOf(mission, it)?.title } ?: session?.title)?.oneLine()?.ifBlank {
                null
            } ?: "a session"
        }
    }

private fun stoppedWords(names: List<String>, fits: (String) -> Boolean): String {
    val count = names.size
    if (count == 1) return "The pause stopped ${names.single()}"
    val start = "The pause stopped $count"
    val all = "$start: ${names.joinToString()}"
    if (fits(all)) return all
    var best = if (fits(start)) start else "$count stopped"
    var low = 1
    var high = count - 1
    while (low <= high) {
        val shown = (low + high) / 2
        val words = "$start: ${names.take(shown).joinToString()} and ${count - shown} more"
        if (fits(words)) {
            best = words
            low = shown + 1
        } else high = shown - 1
    }
    return best
}

private enum class ProjectWord {
    PROBLEM,
    THREAD_STOPPED,
    STOPPED,
    NEWS,
    FOLDER,
}

@Immutable
private data class ProjectNotice(
    val word: ProjectWord,
    val text: String = "",
    val stopped: List<Pair<String, String>> = emptyList(),
)

/** Work interrupted by a pause comes before reports, which come before a missing folder. */
@Composable
internal fun ProjectLine(
    machine: MachineSessions,
    directory: DirectorySnapshot,
    session: String,
    of: MissionOf,
) {
    val pause = machine.missions.pauses.of(of.mission)
    val standing = pause.standing ?: return
    if (standing.paused || standing.archived) return
    val inChat = session == standing.session
    val stopped = pause.stopped()
    val gone = if (inChat) goneFolders(machine, of.mission) else emptyList()
    val problem = pause.problem
    val count = standing.newsWaiting
    val notice =
        when {
            problem != null -> ProjectNotice(ProjectWord.PROBLEM, problem)
            !inChat && session in standing.cutOff -> {
                val what = if (of.part != null && of.session == session) "thread" else "session"
                ProjectNotice(ProjectWord.THREAD_STOPPED, "The pause stopped this $what.")
            }
            !inChat -> return
            stopped.isNotEmpty() ->
                ProjectNotice(
                    ProjectWord.STOPPED,
                    stopped =
                        stopped.map {
                            it to directory.stoppedName(of.mission, standing.session, it)
                        },
                )
            count > 0 ->
                ProjectNotice(
                    ProjectWord.NEWS,
                    if (count == 1L) "1 report waits for the coordinator."
                    else "$count reports wait for the coordinator.",
                )
            gone.isNotEmpty() -> ProjectNotice(ProjectWord.FOLDER, goneWords(gone))
            else -> return
        }
    ProjectNoticeLine(machine.machineId, session, pause, notice)
}

@Composable
private fun ProjectNoticeLine(
    machine: String,
    session: String,
    pause: ProjectPause,
    notice: ProjectNotice,
) {
    val word = notice.word
    val able = pause.connected && !pause.busy
    val now = LocalServerNow.current
    var all by rememberSaveable(session, word) { mutableStateOf(false) }
    when (word) {
        ProjectWord.PROBLEM -> Line(notice, null, pause::dismissProblem)
        ProjectWord.THREAD_STOPPED -> {
            Line(
                notice,
                LineAct("Go on", "go-on", able) { pause.goOn(listOf(session)) },
            )
        }
        ProjectWord.STOPPED -> {
            Line(
                notice,
                LineAct("Go on", "go-on", able) { pause.goOn() },
                { pause.putAway(now()) },
            ) {
                all = true
            }
            if (all) StoppedSheet(notice.stopped, able, { pause.goOn(listOf(it)) }) { all = false }
        }
        ProjectWord.NEWS -> {
            Line(
                notice,
                LineAct("Let it read them", "tell-news", able) { pause.tellNews() },
            )
        }
        ProjectWord.FOLDER -> {
            val settings = LocalSettingsPlace.current
            Line(
                notice,
                settings?.let {
                    LineAct("Choose another", "folder-gone-choose", true) {
                        it.openSettings(machine, pause.id, SettingsSection.FOLDERS)
                    }
                },
            )
        }
    }
}

private fun goneWords(gone: List<GoneFolder>) =
    if (gone.size == 1) "The folder ${gone.single().name.oneLine()} is gone"
    else "${gone.size} folders are gone"

@Composable
private fun goneFolders(
    machine: MachineSessions,
    mission: String,
): List<GoneFolder> {
    val book = machine.missions
    if (MISSION_KEPT_FILES !in book.features && MISSION_PAUSE !in book.features) return emptyList()
    DisposableEffect(book, mission) { onDispose(book.open(mission)) }
    return book.desk(mission).mission?.goneFolders.orEmpty()
}

private class LineAct(
    val words: String,
    val tag: String,
    val enabled: Boolean,
    val act: () -> Unit,
)

@Composable
private fun Line(
    notice: ProjectNotice,
    act: LineAct?,
    dismiss: (() -> Unit)? = null,
    open: (() -> Unit)? = null,
) {
    val word = notice.word
    var speaks by remember(word) { mutableStateOf(true) }
    LaunchedEffect(word) {
        delay(SAID)
        speaks = false
    }
    val style = MaterialTheme.typography.bodyMedium
    val measurer = rememberTextMeasurer()
    FlowRow(
        Modifier.fillMaxWidth()
            .padding(start = 16.dp, top = 8.dp, end = if (dismiss == null) 16.dp else 4.dp)
            .testTag("project-line-${word.name.lowercase()}"),
        Arrangement.End,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f).heightIn(min = touchTarget), Alignment.CenterStart) {
            var width by remember { mutableIntStateOf(0) }
            val shown =
                remember(notice, width, style, measurer) {
                    if (notice.stopped.isEmpty()) notice.text
                    else
                        stoppedWords(notice.stopped.map { it.second }) {
                            width == 0 ||
                                !measurer
                                    .measure(
                                        it,
                                        style,
                                        maxLines = LINE_LINES,
                                        constraints = Constraints(maxWidth = width),
                                    )
                                    .hasVisualOverflow
                        }
                }
            Text(
                shown,
                Modifier.fillMaxWidth()
                    .onSizeChanged { width = it.width }
                    .then(
                        if (open == null) Modifier
                        else
                            Modifier.clickable(
                                    onClickLabel = "Show all",
                                    role = Role.Button,
                                    onClick = open,
                                )
                                .heightIn(min = touchTarget)
                    )
                    .testTag("project-line")
                    .semantics { if (speaks) liveRegion = LiveRegionMode.Polite }
                    .padding(vertical = 4.dp),
                maxLines = if (notice.stopped.isEmpty()) Int.MAX_VALUE else LINE_LINES,
                overflow = TextOverflow.Ellipsis,
                style = style,
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (act != null)
                Chip(
                    act.words,
                    act.tag,
                    Modifier.padding(start = 8.dp),
                    enabled = act.enabled,
                    filled = true,
                    onClick = act.act,
                )
            if (dismiss != null)
                IconAction(LineIcons.x, "Dismiss", "project-line-away", onClick = dismiss)
        }
    }
}

@Composable
private fun StoppedSheet(
    stopped: List<Pair<String, String>>,
    able: Boolean,
    goOn: (String) -> Unit,
    close: () -> Unit,
) =
    Sheet("Stopped by the pause", close) {
        LazyColumn(Modifier.weight(1f, fill = false).padding(vertical = 8.dp)) {
            items(stopped, { it.first }) { (id, name) ->
                Row(
                    Modifier.fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .padding(horizontal = 20.dp)
                        .testTag("stopped-$id"),
                    Arrangement.spacedBy(12.dp),
                    Alignment.CenterVertically,
                ) {
                    Text(
                        revealHidden(name.replaceFirstChar(Char::uppercase)).text,
                        Modifier.weight(1f),
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    Chip("Go on", "go-on-$id", enabled = able, filled = true) { goOn(id) }
                }
            }
        }
    }
