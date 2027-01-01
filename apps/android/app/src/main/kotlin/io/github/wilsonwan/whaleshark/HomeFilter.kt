package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FOLDER_PINS
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal fun DirectorySnapshot.archivedCount() =
    entities.values.firstNotNullOfOrNull { (it.data as? EntityData.Machine)?.archivedSessions }

@Composable
internal fun SectionHeading(text: String, modifier: Modifier = Modifier, side: Dp = 24.dp) {
    Text(
        text,
        modifier.padding(start = side, top = 20.dp, end = side, bottom = 8.dp).semantics {
            heading()
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/** A group that is one line until the person opens it in place. */
@Composable
internal fun FoldedHeading(
    text: String,
    count: Int,
    open: Boolean,
    tag: String,
    toggle: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .padding(top = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .clickable(role = Role.Button, onClick = toggle)
            .heightIn(min = touchTarget)
            .testTag(tag)
            .semantics {
                heading()
                stateDescription = if (open) "Expanded" else "Collapsed"
            }
            .padding(horizontal = 16.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        val quiet = MaterialTheme.colorScheme.onSurfaceVariant
        Text(
            text,
            Modifier.weight(1f),
            color = quiet,
            style = MaterialTheme.typography.bodyMedium,
        )
        Text("$count", color = quiet, style = MaterialTheme.typography.bodyMedium)
        RowEnd(if (open) LineIcons.chevronDown else LineIcons.chevronRight)
    }
}

@Composable
internal fun homeProjects(sources: List<HomeSource>, connection: String?): List<JoinedProject> {
    val directories = sources.map { it.id to it.directory }
    return remember(directories, connection) {
        if (connection == null) joinProjects(directories)
        else
            joinProjects(directories.sortedBy { it.first != connection }).filter {
                it.on(connection) != null
            }
    }
}

@Composable
internal fun ProjectFilter.resolve(sources: List<HomeSource>, connection: String?): ProjectFilter? {
    val (pending, live) = sources.partition { it.directory.cursor == null }
    val kept =
        pending
            .mapNotNull { source ->
                places[source.id]?.let { source.id to it }
            }
            .toMap()
    val here = connection?.takeIf { id -> live.any { it.id == id } }
    val projects = homeProjects(live, here)
    val current = projects.find { it.id == id } ?: projects.find(this::holds)
    if (current != null) {
        val updated = ProjectFilter(current)
        return updated.copy(places = kept + updated.places)
    }
    if (here != null) return null
    if (kept.isNotEmpty() || pending.isNotEmpty() && id.startsWith("shared:"))
        return copy(places = kept)
    return null
}

/** What the search looks through: everything, one connection, or one project. */
@Composable
internal fun SearchChips(
    sources: List<HomeSource>,
    filter: HomeFilter,
    change: (HomeFilter) -> Unit,
) {
    val several = sources.size > 1
    HeaderChip("All", "filter-all", !filter.active) { change(HomeFilter()) }
    if (several)
        for (source in sources) key(source.id) {
            HeaderChip(
                source.name,
                "filter-${source.id}",
                filter.connection == source.id,
                { ConnectionIcon(source.icon) },
            ) {
                change(HomeFilter(source.id))
            }
        }
    for (project in folderChoices(sources, filter)) key(project.id) {
        val first = project.places.first()
        val chosen = filter.project?.holds(project) == true
        HeaderChip(
            project.name,
            "project-${first.project.id}",
            chosen,
            label =
                if (several) "${project.name}, on ${project.computers(sources)}" else project.name,
        ) {
            if (!chosen) change(filter.copy(project = ProjectFilter(project)))
        }
    }
}

/** The folders on the chosen computer, or on all of them. */
@Composable
internal fun folderChoices(sources: List<HomeSource>, filter: HomeFilter): List<JoinedProject> {
    val connection = filter.connection
    val about = sources.filter { connection == null || connection == it.id }
    val enabled =
        about
            .filter { it.connected?.features?.contains(FOLDER_PINS) == true }
            .mapTo(mutableSetOf()) { it.id }
    val projects = homeProjects(sources, connection).joinKeptPlaces(filter.project)
    val reading = LocalReading.current
    if (
        reading.folderOrderMode == "manual" &&
            sources.mapNotNull { it.connected }.supportsFolderOrder()
    )
        return FolderOrder(projects, reading.folderOrder, true).folders
    return projects.pinsFirst(reading.pinnedFolders, enabled)
}

internal fun ProjectFilter.holds(folder: JoinedProject) =
    folder.id == id || folder.places.any { places[it.machine] == it.project.id }

private fun List<JoinedProject>.joinKeptPlaces(chosen: ProjectFilter?): List<JoinedProject> {
    if (chosen == null || chosen.places.size < 2) return this
    val copies = filter(chosen::holds)
    if (copies.size < 2) return this
    val first = copies.find { it.id == chosen.id } ?: copies.first()
    val places = first.places + (copies - first).flatMap { it.places }
    return mapNotNull {
        when (it) {
            first -> JoinedProject(chosen.id, places)
            in copies -> null
            else -> it
        }
    }
}

internal fun JoinedProject.computers(sources: List<HomeSource>) =
    sources.filter { on(it.id) != null }.joinToString { it.name }

/** A null [current] selects [automatic] in a new session, or [all] on a list. */
@Composable
internal fun ConnectionChip(
    machines: List<Machine>,
    current: Machine?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    all: (() -> Unit)? = null,
    showUse: Boolean = false,
    automatic: (() -> Unit)? = null,
    choose: (String) -> Unit,
) {
    if (machines.size < 2 && automatic == null) return
    var open by rememberSaveable { mutableStateOf(false) }
    val name = current?.name ?: if (automatic != null) "Automatic" else "All computers"
    Chip(
        name,
        "choose-connection",
        modifier,
        label = "Connection: $name",
        icon = current?.let { { ConnectionIcon(it.icon) } },
        opens = true,
        enabled = enabled,
    ) {
        open = true
    }
    if (open)
        ConnectionChoices(
            machines,
            { open = false },
            current,
            automatic,
            all,
            showUse,
            choose = choose,
        )
}

@Composable
internal fun ConnectionChoices(
    machines: List<Machine>,
    dismiss: () -> Unit,
    current: Machine? = null,
    automatic: (() -> Unit)? = null,
    all: (() -> Unit)? = null,
    showUse: Boolean = false,
    unavailable: (String) -> String? = { null },
    detail: (String) -> String? = { null },
    choose: (String) -> Unit,
) {
    Sheet("Connection", dismiss) {
        LazyColumn(
            Modifier.weight(1f, fill = false),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            if (automatic != null)
                item {
                    Option("Automatic", "connection-automatic", current == null) {
                        dismiss()
                        automatic()
                    }
                }
            if (all != null)
                item {
                    Option("All computers", "connection-all", current == null) {
                        dismiss()
                        all()
                    }
                }
            items(machines, { it.entry.id }) { machine ->
                val id = machine.entry.id
                val problem = unavailable(id)
                Option(
                    machine.name,
                    "connection-$id",
                    id == current?.entry?.id,
                    enabled = problem == null,
                    detail =
                        problem
                            ?: detail(id)
                            ?: trouble(machine.name, machine.state())?.let { "Not connected" },
                ) {
                    dismiss()
                    choose(id)
                }
                if (showUse) UseWarning(machine)
            }
        }
    }
}
