package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal fun DirectorySnapshot.archivedCount() =
    entities.values.firstNotNullOfOrNull { (it.data as? EntityData.Machine)?.archivedSessions }

@Composable
internal fun SectionHeading(text: String, modifier: Modifier = Modifier, count: Int? = null) {
    Row(
        modifier.padding(start = 20.dp, top = 16.dp, end = 20.dp, bottom = 6.dp).semantics(
            mergeDescendants = true
        ) {
            heading()
        },
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.titleSmall,
        )
        if (count != null) {
            val colors = LocalWhalesharkColors.current
            Box(
                Modifier.background(colors[ColorTokens.statusApprBadgeBg], CircleShape)
                    .sizeIn(minWidth = 20.dp, minHeight = 20.dp)
                    .padding(horizontal = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    "$count",
                    Modifier.testTag("waiting-count"),
                    color = colors[ColorTokens.statusApprBadgeFg],
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }
    }
}

@Composable
internal fun FilterSheet(
    sources: List<HomeSource>,
    filter: HomeFilter,
    change: (HomeFilter) -> Unit,
    archives: (String) -> Unit,
    close: () -> Unit,
) {
    val several = sources.size > 1
    val shown = sources.filter {
        filter.connection == null || it.id == filter.connection
    }
    fun choose(next: HomeFilter) {
        change(next)
        close()
    }
    Sheet("Filter sessions", close) {
        LazyColumn(
            Modifier.weight(1f, fill = false).testTag("filter-options"),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            item {
                val count = shown.sumOf { it.directory.archivedCount() ?: 0 }
                NavRow(
                    "Archived sessions" + if (count > 0) " ($count)" else "",
                    "archives",
                    LineIcons.archive,
                    enabled = shown.any { it.sessions != null },
                ) {
                    close()
                    (shown.find { it.connected != null } ?: shown.find { it.sessions != null })
                        ?.let { archives(it.id) }
                }
            }
            if (several) {
                item { SectionHeading("Connection") }
                item {
                    Option("All connections", "all-connections", filter.connection == null) {
                        choose(filter.copy(connection = null, project = null))
                    }
                }
                items(sources, { "connection/${it.id}" }) { source ->
                    Option(
                        source.name,
                        "filter-${source.id}",
                        filter.connection == source.id,
                        detail = source.trouble?.let { "Not up to date" },
                    ) {
                        choose(filter.copy(connection = source.id, project = null))
                    }
                }
            }
            item { SectionHeading("Project") }
            item {
                val count = shown.sumOf { it.directory.projectList(null).chosen.count }
                Option("All projects ($count)", "all-projects", filter.project == null) {
                    choose(filter.copy(project = null))
                }
            }
            for (source in shown) items(
                source.directory.projectList(null).projects.filter { it.id != null },
                { "project/${source.id}/${it.id}" },
            ) { project ->
                Option(
                    project.label,
                    "project-${project.id}",
                    filter.project == ProjectFilter(source.id, checkNotNull(project.id)),
                    detail = source.name.takeIf { several },
                ) {
                    choose(
                        filter.copy(project = ProjectFilter(source.id, checkNotNull(project.id)))
                    )
                }
            }
        }
    }
}

/** Shows and changes which connection a page is about. Absent while there is only one. */
@Composable
internal fun ConnectionChip(
    machines: List<Machine>,
    current: Machine,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    choose: (String) -> Unit,
) {
    if (machines.size < 2) return
    var open by rememberSaveable { mutableStateOf(false) }
    Chip(
        current.name,
        "choose-connection",
        modifier,
        label = "Connection: ${current.name}",
        icon = { ConnectionIcon(current.icon) },
        opens = true,
        enabled = enabled,
    ) {
        open = true
    }
    if (open)
        Sheet("Connection", { open = false }) {
            LazyColumn(
                Modifier.weight(1f, fill = false),
                contentPadding = PaddingValues(vertical = 8.dp),
            ) {
                items(machines, { it.entry.id }) { machine ->
                    Option(
                        machine.name,
                        "connection-${machine.entry.id}",
                        machine.entry.id == current.entry.id,
                        detail = trouble(machine.name, machine.state())?.let { "Not connected" },
                    ) {
                        open = false
                        choose(machine.entry.id)
                    }
                }
            }
        }
}
