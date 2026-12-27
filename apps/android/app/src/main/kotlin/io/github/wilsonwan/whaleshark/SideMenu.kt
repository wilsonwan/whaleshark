package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.setup.UpdateStage
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.pageTitle

internal class SideMenuActions(
    val open: (page: String) -> Unit,
    val archives: () -> Unit,
    val add: () -> Unit,
)

@Composable
internal fun ColumnScope.SideMenu(
    sources: List<HomeSource>,
    machines: List<Machine>,
    actions: SideMenuActions,
) {
    Text(
        "Whaleshark",
        Modifier.padding(start = 20.dp, top = 24.dp, end = 20.dp, bottom = 8.dp).semantics {
            heading()
        },
        style = pageTitle.copy(fontSize = 26.sp, lineHeight = 32.sp),
    )
    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).testTag("side-menu")) {
        val updates = machines.associate { it.entry.id to it.updateStage() }
        val one = sources.singleOrNull()
        val machine = one?.let { source -> machines.find { it.entry.id == source.id } }
        val line = one?.line(updates[one.id] ?: UpdateStage.None, machine)
        NavRow(
            "Connections",
            "menu-connections",
            detail = connectionSummary(sources, updates, line),
            detailLines = Int.MAX_VALUE,
            leading = { Icon(LineIcons.server, null, Modifier.size(iconSize)) },
            trailing = {
                IconAction(LineIcons.plus, "Add a connection", "add", onClick = actions.add)
            },
        ) {
            actions.open("connections")
        }
        if (sources.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            SectionHeading("Manage", side = 20.dp)
            NavRow("Folders", "manage-projects", LineIcons.folder) { actions.open("projects") }
            NavRow("Agents", "manage-agents", LineIcons.squareTerminal) { actions.open("agents") }
            NavRow(
                "Archived sessions",
                "manage-archives",
                LineIcons.archive,
                enabled = sources.any { it.sessions != null },
                onClick = actions.archives,
            )
        }
    }
    Surface(
        { actions.open("settings") },
        Modifier.padding(16.dp).testTag("settings-open"),
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Row(
            Modifier.heightIn(min = touchTarget).padding(start = 18.dp, end = 22.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(LineIcons.settings, contentDescription = null, Modifier.size(iconSize))
            Text("Settings", style = MaterialTheme.typography.titleMedium)
        }
    }
}

/** Installation or update status, or null to show the connection state. */
@Composable
private fun HomeSource.line(update: UpdateStage, machine: Machine?): String? =
    when {
        installs -> "Installing…"
        update is UpdateStage.Older -> "Update available"
        update is UpdateStage.Waiting || update is UpdateStage.Updating ->
            machine?.updateWords(update)
        update is UpdateStage.Failed -> "Update did not work"
        else -> null
    }

/** Whether nothing goes on with a connection until the person does something. */
internal fun HomeSource.waitsForPerson(update: UpdateStage) =
    !installs &&
        update !is UpdateStage.Waiting &&
        update !is UpdateStage.Updating &&
        (state == null ||
            state is MachineState.NeedsPerson ||
            state is MachineState.NotInstalled ||
            state is MachineState.Incompatible)

internal fun connectionSummary(
    sources: List<HomeSource>,
    updates: Map<String, UpdateStage>,
    line: String? = null,
): String {
    fun stage(source: HomeSource) = updates[source.id] ?: UpdateStage.None
    val waiting = sources.firstOrNull { it.waitsForPerson(stage(it)) }
    if (waiting != null) return "${waiting.name} needs you"
    if (sources.isEmpty()) return "No connections yet"
    val one = sources.singleOrNull()
    if (one != null) return "${one.name} · ${line ?: one.state.brief()}"
    return "${sources.count { it.connected != null }} of ${sources.size} connected"
}
