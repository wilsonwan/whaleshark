package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.AwaySession
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal const val INTO_PROJECT_LABEL = "Move into a project…"
private const val SEARCH_PROJECTS = "Search or make a project"
private const val LISTED_MS = 2000L
private const val MOVE_LOST =
    "The connection was lost. The session may have moved already. Try again."

/** Whether the server would take the session into a project, as far as its row tells. */
internal val SessionRow.movesIntoProject
    get() =
        owner == null &&
            session.mission == null &&
            session.parent == null &&
            session.archivedAt == null &&
            session.startedBy?.let(AwaySession::ofStarter) == null

/** Where a session is to go: the project [id], or with null one that is made with the [name]. */
internal data class ProjectAhead(val id: String?, val name: String)

@Stable
internal class MoveIn(
    private val machine: MachineSessions,
    private val moves: ProjectMoves,
    val session: String,
) {
    val search = TextFieldState()

    var into by mutableStateOf<ProjectAhead?>(null)
        private set

    var busy by mutableStateOf(false)
        private set

    /** Whether the question is about a lower permission. */
    var lowers by mutableStateOf(false)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    /** Whether the project was made here, so that it is there while the session is not in it. */
    var made by mutableStateOf(false)
        private set

    var moved by mutableStateOf(false)
        private set

    private var before: Set<String>? = null

    fun choose(destination: ProjectAhead) {
        into = destination
    }

    /** Leads from the question back to the list. False when the list is there already. */
    fun back(): Boolean {
        if (into == null) return false
        if (!busy) {
            into = null
            lowers = false
            problem = null
            made = false
            before = null
        }
        return true
    }

    /** Moves the session. [plan] is that of a project that is to be made first. */
    fun move(plan: MissionPlan?) {
        val to = into ?: return
        if (busy) return
        val connection = machine.connection
        problem = null
        if (connection == null || !machine.missions.moves) lowers = false
        if (connection == null) {
            problem = NEEDS_CONNECTION
            return
        }
        if (!machine.missions.moves) {
            problem = "Whaleshark on this computer is too old to move sessions into projects."
            return
        }
        busy = true
        machine.scope.launch {
            val id = to.id ?: plan?.let { make(connection, it) }
            if (id != null) add(connection, id)
            busy = false
        }
    }

    private suspend fun make(connection: Connected, plan: MissionPlan): String? {
        val directory = machine.link.directory
        val known = before
        if (known != null) {
            withTimeoutOrNull(LISTED_MS) { directory.activity.first { it.current } }
            directory.snapshot.value
                .activeProjects()
                .find { (id, one) -> id !in known && one.title == plan.title }
                ?.let { (id) ->
                    return madeAs(id, plan.title)
                }
        }
        val there = known ?: directory.snapshot.value.activeProjects().mapTo(HashSet()) { it.first }
        val call = Missions.create(plan, nameOnly = true)
        return when (val result = machine.actions.missions(connection, call)) {
            is SessionResult.Success -> madeAs(result.value.id, plan.title)
            is SessionResult.Failure -> {
                if (result.replyLost) before = there
                problem = result.missionMessage()
                null
            }
        }
    }

    private fun madeAs(id: String, name: String): String {
        made = true
        into = ProjectAhead(id, name)
        return id
    }

    private suspend fun add(connection: Connected, id: String) {
        val call = Missions.addSession(id, session, lowerMode = lowers)
        when (val result = machine.actions.missions(connection, call)) {
            is SessionResult.Success -> {
                machine.link.directory.awaitListed(id, result.value)
                moved = true
                moves.arrived(this)
            }
            is SessionResult.Failure -> {
                lowers = result.code == "mode_too_high"
                if (!lowers) problem = if (result.replyLost) MOVE_LOST else result.message
            }
        }
    }

    private suspend fun DirectoryStore.awaitListed(mission: String, thread: String) =
        withTimeoutOrNull(LISTED_MS) {
            snapshot.first {
                it.missionOf(session) == MissionOf(mission, session, thread) &&
                    it.threadOf(mission, thread)?.session == session
            }
        }
}

@Stable
internal class ProjectMoves(private val machine: MachineSessions) {
    private val ways = mutableMapOf<String, MoveIn>()

    /** The session that has just moved in and is to be opened, until it is [opened]. */
    var opens by mutableStateOf<String?>(null)
        private set

    fun of(session: String) = ways.getOrPut(session) { MoveIn(machine, this, session) }

    fun back(session: String): Boolean {
        if (ways[session]?.back() == true) return true
        close(session)
        return false
    }

    /** Prevents a late reply from opening a session after the person left the picker. */
    fun close(session: String) {
        ways.remove(session)
    }

    fun arrived(way: MoveIn) {
        if (ways[way.session] !== way) return
        ways.remove(way.session)
        opens = way.session
    }

    fun opened() {
        opens = null
    }
}

@Composable
internal fun OpenMovedIn(moves: ProjectMoves, open: (String) -> Unit) {
    val session = moves.opens
    LaunchedEffect(moves, session) {
        if (session == null) return@LaunchedEffect
        moves.opened()
        open(session)
    }
}

private fun DirectorySnapshot.activeProjects() =
    entities.entries.mapNotNull { (key, entity) ->
        (entity.data as? EntityData.Mission)?.takeIf { it.archivedAt == null }?.let { key.id to it }
    }

@Composable
internal fun ColumnScope.IntoProject(
    row: SessionRow,
    sessions: MachineSessions,
    close: () -> Unit,
) {
    val way = remember(sessions, row.id) { sessions.projectMoves.of(row.id) }
    LaunchedEffect(way.moved) { if (way.moved) close() }
    val into = way.into
    if (into == null) Projects(sessions, way) else Question(row, sessions, way, into, close)
}

@Composable
private fun ColumnScope.Projects(sessions: MachineSessions, way: MoveIn) {
    val source = LocalServers.current.find { it.sessions === sessions }?.source() ?: return
    val directory = source.directory
    val rows =
        remember(directory) {
            val all = source.missionRows(directory.missionFacts(), several = false)
            val byKey = all.associateBy { it.key }
            all.sections().flatMap { it.keys }.mapNotNull(byKey::get)
        }
    val name = way.search.text.toString().oneLine().trim()
    val found = remember(rows, name) { rows.named(name) }
    val makes = name.isNotEmpty() && sessions.missions.names && rows.none { it.name == name }
    SheetSearch(way.search, SEARCH_PROJECTS, "into-project-search", focusWithoutKeyboard = true)
    LazyColumn(
        Modifier.weight(1f, fill = false).fillMaxWidth().testTag("into-projects"),
        contentPadding = PaddingValues(bottom = 16.dp),
    ) {
        if (rows.isEmpty() && name.isEmpty())
            item("none") {
                FinderWords(
                    if (sessions.missions.names)
                        "There is no project on this computer yet. Type a name to make one."
                    else "There is no project on this computer yet."
                )
            }
        else if (found.isEmpty() && !makes)
            item("not-found") { FinderWords("No project has that name.") }
        items(found, { it.key }) { row ->
            val paused = directory.mission(row.id)?.pausedAt != null
            SheetRow(
                row.name,
                "into-project-${row.id}",
                opens(!paused) { way.choose(ProjectAhead(row.id, row.name)) },
                plain = true,
                detail = "Paused. Resume it first.".takeIf { paused },
                icon = { MissionIcon(row.icon, row.color) },
            )
        }
        if (makes)
            item("make") {
                val long = name.points() > MissionLimits.TITLE
                SheetRow(
                    "Make “$name”",
                    "into-new-project",
                    opens(!long) { way.choose(ProjectAhead(null, name)) },
                    plain = true,
                    detail = "The name is too long.".takeIf { long },
                    icon = {
                        Box(Modifier.width(36.dp), Alignment.Center) { RowIcon(LineIcons.plus) }
                    },
                )
            }
    }
}

@Composable
private fun rememberNewProject(
    sessions: MachineSessions,
    name: String,
): Pair<MissionPlan, String?> {
    val connection = sessions.connection
    LaunchedEffect(connection) { connection?.let(sessions.agents::refresh) }
    val settings =
        sessions.shownDirectory().entities[EntityKey("settings", "machine")]?.data
            as? EntityData.Settings
    val start =
        sessions.startingAgent(settings, null)?.let { (agent, choice) ->
            choice.asMissionAgent(agent.id)
        } ?: MissionAgent("")
    val whole = MissionDraft().apply { title = name }.plan(start, start)
    val plan = if (sessions.missions.looks) whole else whole.copy(color = null)
    val problem =
        missionProblem(plan, null, settings?.defaultPermissionMode, names = true) { id ->
            sessions.agents.cached.find { it.id == id }
        }
    return plan to problem?.message
}

@Composable
private fun ColumnScope.Question(
    row: SessionRow,
    sessions: MachineSessions,
    way: MoveIn,
    into: ProjectAhead,
    close: () -> Unit,
) {
    val name = into.name.marked()
    val new = if (into.id == null) rememberNewProject(sessions, into.name) else null
    val refused = new?.second
    val problem = way.problem
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp)
            .padding(top = 16.dp, bottom = 20.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        Text(
            when {
                way.lowers -> "Lower the permission of ${row.isolatedTitle}?"
                into.id == null -> "Move ${row.isolatedTitle} into a new project “$name”?"
                else -> "Move ${row.isolatedTitle} into “$name”?"
            },
            Modifier.testTag("into-project-question").semantics { heading() },
            style = MaterialTheme.typography.titleMedium,
        )
        if (way.lowers) {
            Text(
                "This session may do more than the project allows. Moving it lowers its permission to that of the project."
            )
            Text("It keeps the lower permission when it leaves the project again.")
        } else {
            Text(
                "This session becomes a thread and keeps working without being copied, archived or deleted."
            )
            Text(
                "From the next message it follows the project’s rules, and the coordinator can read it and write to it."
            )
            Text("You can take it out again.")
        }
        Column(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
            if (way.made && !way.busy)
                Text(
                    if (way.lowers && problem == null)
                        "The project “$name” was made. The session is not in it yet."
                    else "The project “$name” was made, but the session could not move into it.",
                    Modifier.testTag("into-project-made"),
                )
            (refused ?: problem)?.let { MessageLine(it.marked()) }
        }
        FlowRow(
            Modifier.align(Alignment.End),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Action("Cancel", "into-project-cancel", enabled = !way.busy, onClick = close)
            Action(
                when {
                    way.busy -> "Moving…"
                    problem != null -> "Try again"
                    way.lowers -> "Move and lower it"
                    else -> "Move session"
                },
                "into-project-move",
                enabled = !way.busy && refused == null,
                look = Look.FILLED,
            ) {
                way.move(new?.first)
            }
        }
    }
}
