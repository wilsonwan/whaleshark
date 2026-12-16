package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Whether Getting started was finished or set aside on this phone. */
@Stable
internal class StartSetting(
    private val scope: CoroutineScope? = null,
    private val context: Context? = null,
) {
    /** Null until loaded. */
    var finished by mutableStateOf<Boolean?>(null)
        private set

    private fun store() = context?.getSharedPreferences("start", Context.MODE_PRIVATE)

    /** [hadConnections]: a phone that already had connections before this setting existed. */
    suspend fun load(hadConnections: () -> Boolean) {
        val stored =
            withContext(Dispatchers.IO) {
                store()?.let { if (it.contains(FINISHED)) it.getBoolean(FINISHED, false) else null }
            }
        if (finished != null) return
        finished = stored ?: hadConnections().also { if (it) save(true) }
    }

    fun finish() {
        if (finished == true) return
        finished = true
        save(true)
    }

    /** True once the page showed in this process, so that a first project does not end it. */
    var showing by mutableStateOf(false)

    /**
     * True from a reopen until the shell has gone back to Sessions; never restored with the page.
     */
    var backToSessions by mutableStateOf(false)
        private set

    fun wentBackToSessions() {
        backToSessions = false
    }

    fun reopen() {
        backToSessions = true
        showing = true
        finished = false
        save(false)
    }

    private fun save(value: Boolean) {
        scope?.launch(Dispatchers.IO) { store()?.edit { putBoolean(FINISHED, value) } }
    }

    private companion object {
        const val FINISHED = "finished"
    }
}

internal val LocalStart = staticCompositionLocalOf { StartSetting() }

/** Agents that are ready first, then the others, each group in the server's order. */
internal fun readyFirst(agents: List<Agent>) = agents.sortedBy { it.state != AgentState.READY }

@Composable
private fun Machine.projectNames(): List<String> =
    directory().entities.values.mapNotNull { (it.data as? EntityData.Project)?.name }

/**
 * True while Getting started stands in for the session list: until it is finished or set aside,
 * unless a connection already has projects when it would first show.
 */
@Composable
internal fun showsGettingStarted(machines: List<Machine>): Boolean {
    val setting = LocalStart.current
    if (setting.finished != false) return false
    val projects = machines.any { key(it.entry.id) { it.projectNames() }.isNotEmpty() }
    val shows = setting.showing || !projects
    LaunchedEffect(shows) { if (shows) setting.showing = true else setting.finish() }
    return shows
}

@Composable
internal fun GettingStarted(
    machines: List<Machine>,
    add: () -> Unit,
    scan: () -> Unit,
    open: (page: String, connection: String?) -> Unit,
) {
    val setting = LocalStart.current
    val machine = machines.firstOrNull()
    val connection = machine?.state() as? MachineState.Connected
    val agents = machine?.sessions?.agents
    LaunchedEffect(connection, agents) { if (connection != null) agents?.refresh(connection) }
    val listed =
        (connection?.let { agents?.current(it) } as? SessionResult.Success)
            ?.value
            ?.let(::readyFirst)
    val projects = machine?.let { key(it.entry.id) { it.projectNames() } }.orEmpty()
    val ready = listed.orEmpty().any { it.state == AgentState.READY }
    Column(
        Modifier.fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(vertical = 16.dp)
            .testTag("getting-started")
    ) {
        Text(
            "Getting started",
            Modifier.padding(horizontal = 20.dp).semantics { heading() },
            style = MaterialTheme.typography.headlineSmall,
        )
        Text(
            "Three steps, and the agents on your computer are ready to take work from this phone.",
            Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Step(1, "Add a connection", machine != null, machine?.let { "${it.name} is added" }) {
            Row(Modifier.padding(top = 8.dp), Arrangement.spacedBy(8.dp)) {
                Action("Add a connection", "start-add", look = Look.FILLED, onClick = add)
                Action("Scan a code", "start-scan", onClick = scan)
            }
        }
        Step(
            2,
            "Agents",
            ready,
            listed
                ?.filter { it.state == AgentState.READY }
                ?.joinToString { it.displayName }
                ?.let {
                    "Ready: $it"
                },
            open = machine != null,
        ) {
            when {
                machine == null -> Unit
                connection == null -> Line("Connect to ${machine.name} to see its agents.")
                listed == null -> Line("Checking…")
                listed.isEmpty() -> Line("No agents on ${machine.name}.")
                else -> for (agent in listed) AgentLine(agent) { open("agents", machine.entry.id) }
            }
            if (connection != null)
                NavRow("Default for new sessions", "start-default", LineIcons.squarePen) {
                    open("new-sessions", machine.entry.id)
                }
        }
        Step(
            3,
            "First project",
            projects.isNotEmpty(),
            projects.firstOrNull(),
            open = connection != null,
        ) {
            Action("Add a project", "start-project", look = Look.FILLED) {
                open("projects", machine?.entry?.id)
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 16.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            Action("Set up later", "start-later", onClick = setting::finish)
            Spacer(Modifier.weight(1f))
            Action(
                "Start",
                "start-done",
                enabled = ready && projects.isNotEmpty(),
                look = Look.FILLED,
                onClick = setting::finish,
            )
        }
    }
}

@Composable
private fun Line(text: String) =
    Text(
        text,
        Modifier.padding(vertical = 4.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun AgentLine(agent: Agent, setUp: () -> Unit) {
    val status = agent.state.status()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("start-agent-${agent.id}"),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        AgentIcon(agent.id, size = 24.dp)
        Column(Modifier.weight(1f)) {
            Text(agent.displayName.marked(), style = MaterialTheme.typography.bodyLarge)
            Text(
                status.words,
                color = LocalWhalesharkColors.current[status.color],
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        if (agent.state != AgentState.READY && agent.state != AgentState.UNKNOWN)
            Action("Set up", "start-setup-${agent.id}", onClick = setUp)
    }
}

@Composable
private fun Step(
    number: Int,
    title: String,
    done: Boolean,
    summary: String?,
    open: Boolean = true,
    content: @Composable ColumnScope.() -> Unit,
) {
    var expanded by remember(done) { mutableStateOf(!done) }
    val colors = LocalWhalesharkColors.current
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp)) {
        Row(
            Modifier.fillMaxWidth()
                .semantics(mergeDescendants = true) {
                    stateDescription = if (done) "Done" else "Not done"
                }
                .testTag("start-step-$number")
                .heightIn(min = 48.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            if (done)
                Icon(
                    LineIcons.circleCheck,
                    null,
                    Modifier.size(28.dp),
                    tint = colors[ColorTokens.statusDone],
                )
            else
                Text(
                    "$number",
                    Modifier.width(28.dp),
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.titleLarge,
                )
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleMedium)
                if (done && summary != null)
                    Text(
                        summary.oneLine(),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
            }
            if (done)
                IconAction(
                    if (expanded) LineIcons.chevronDown else LineIcons.chevronRight,
                    if (expanded) "Hide $title" else "Show $title",
                    "start-toggle-$number",
                ) {
                    expanded = !expanded
                }
        }
        if (open && (expanded || !done)) Column(Modifier.padding(start = 40.dp), content = content)
    }
}

/** Brings Getting started back on Sessions, with the finished steps ticked. */
@Composable
internal fun StartAgainRow() {
    val setting = LocalStart.current
    NavRow(
        "Getting started",
        "about-start",
        LineIcons.circleHelp,
        if (setting.finished == false) "Shown on Sessions" else null,
    ) {
        setting.reopen()
    }
}
