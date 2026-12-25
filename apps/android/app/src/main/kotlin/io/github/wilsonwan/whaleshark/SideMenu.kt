package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.sessionsGoOn
import io.github.wilsonwan.whaleshark.setup.UpdateStage
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.pageTitle
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal class SideMenuActions(
    val open: (page: String) -> Unit,
    val archives: () -> Unit,
    val connection: (id: String) -> Unit,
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
        SectionHeading("Connections", side = 20.dp)
        for (source in sources) ConnectionLink(
            source,
            machines.find { it.entry.id == source.id }?.updateStage() ?: UpdateStage.None,
        ) {
            actions.connection(source.id)
        }
        NavRow("Add a connection", "add", LineIcons.plus, onClick = actions.add)
        if (sources.isNotEmpty()) {
            Spacer(Modifier.height(12.dp))
            SectionHeading("Manage", side = 20.dp)
            NavRow("Projects", "manage-projects", LineIcons.folder) { actions.open("projects") }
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

/** The one line under the name of a connection, or null while there is nothing to say. */
internal fun HomeSource.line(update: UpdateStage): String? =
    when {
        installs -> "Installing…"
        update is UpdateStage.Older -> "Update available"
        update is UpdateStage.Waiting ->
            if (state.sessionsGoOn) QUIET_WORDS else "Updates when its work is done"
        update is UpdateStage.Updating -> "Updating…"
        update is UpdateStage.Failed -> "Update did not work"
        else -> state.brief().takeIf { it != CONNECTED }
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

/** Leads to the page of a connection, where everything that can be done with it is. */
@Composable
private fun ConnectionLink(source: HomeSource, update: UpdateStage, open: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val tokens = LocalWhalesharkColors.current
    val line = source.line(update)
    val connected = source.state is MachineState.Connected
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .clickable(role = Role.Button, onClick = open)
            .testTag("open-${source.id}")
            .then(if (connected) Modifier.semantics { stateDescription = CONNECTED } else Modifier)
            .heightIn(min = 56.dp)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
            Box(Modifier.widthIn(min = 24.dp)) {
                ProvideTextStyle(MaterialTheme.typography.bodyLarge) {
                    ConnectionIcon(source.icon)
                }
            }
        }
        Column(Modifier.weight(1f)) {
            Text(
                source.name,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            if (line != null)
                Text(
                    line,
                    color =
                        if (source.waitsForPerson(update)) tokens[ColorTokens.statusApprBadgeFg]
                        else colors.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
        if (connected)
            Box(Modifier.size(8.dp).background(tokens[ColorTokens.statusDone], CircleShape))
    }
}
