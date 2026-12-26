package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.projectsIcon

private const val PROJECTS_ARE_FOR =
    "Say what the goal is. A coordinator splits the work, gives each part to a session of its own, follows them, and comes to you only when it needs you."

/** A project in the list of all connections. */
internal class MissionRow(val source: HomeSource, val id: String, val mission: EntityData.Mission) {
    val key
        get() = "${source.id}/$id"

    val stale
        get() = source.trouble != null && source.connected == null

    val waits
        get() = mission.needsYou.takeIf { it > 0 && mission.archivedAt == null }
}

/** The newest first. */
internal fun List<HomeSource>.missions(): List<MissionRow> = flatMap { source ->
    source.directory.entities.values.mapNotNull { entity ->
        (entity.data as? EntityData.Mission)?.let { MissionRow(source, entity.id, it) }
    }
}
    .sortedByDescending { it.mission.createdAt }

internal val HomeSource.takesMissions
    get() = connected != null && sessions?.missions?.old == false

@Composable
internal fun MissionsScreen(
    frame: Frame,
    sources: List<HomeSource>,
    selected: String?,
    refresh: Refresh?,
    open: (MissionRow) -> Unit,
    create: () -> Unit,
) {
    var showsArchived by rememberSaveable { mutableStateOf(false) }
    val rows = sources.missions()
    val (archived, current) = rows.partition { it.mission.archivedAt != null }
    val able = sources.any { it.takesMissions }
    TabPage(
        frame,
        if (current.isEmpty()) emptyList()
        else
            listOf(
                HeaderAction(LineIcons.plus, "New project", "project-new", able, onClick = create)
            ),
        refresh = refresh,
    ) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("projects").refreshes(refresh),
            contentPadding = PaddingValues(top = 8.dp, bottom = 12.dp),
        ) {
            if (current.isEmpty()) item("about") { NoMissions(able, create) }
            fun list(rows: List<MissionRow>) =
                items(rows, { it.key }, { "project" }) { row ->
                    MissionItem(row, sources.size > 1, selected == row.key) { open(row) }
                }
            list(current)
            if (archived.isNotEmpty())
                item("archived") {
                    FoldedHeading("Archived", archived.size, showsArchived, "projects-archived") {
                        showsArchived = !showsArchived
                    }
                }
            if (showsArchived) list(archived)
            connections(sources)
        }
    }
}

@Composable
private fun NoMissions(able: Boolean, create: () -> Unit) =
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            "Give away a stream of work",
            Modifier.semantics { heading() },
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.titleMedium,
        )
        Text(
            PROJECTS_ARE_FOR,
            Modifier.padding(top = 8.dp, bottom = 16.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Action(
            "New project",
            "project-new",
            enabled = able,
            look = Look.FILLED,
            onClick = create,
        )
    }

/** The picture that the person gave the project, or the one of all projects. */
@Composable
internal fun MissionIcon(icon: String) =
    if (icon.isEmpty())
        Icon(
            projectsIcon,
            contentDescription = null,
            Modifier.size(iconSize),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    else
        Text(
            icon,
            Modifier.clearAndSetSemantics {},
            maxLines = 1,
            style = MaterialTheme.typography.titleLarge,
        )

@Composable
private fun MissionItem(
    row: MissionRow,
    showConnection: Boolean,
    selected: Boolean,
    open: () -> Unit,
) {
    val mission = row.mission
    val waits = row.waits
    val state = mission.end ?: progressWords(mission.done, mission.total)
    Box(Modifier.alpha(if (row.stale) STALE_ALPHA else 1f)) {
        NavRow(
            mission.title.oneLine(),
            "project-${row.id}",
            listOfNotNull(state, row.source.name.takeIf { showConnection }).joinToString(" · "),
            selected = selected,
            leading = { MissionIcon(mission.icon) },
            trailing =
                waits?.let {
                    {
                        Text(
                            "$it for you",
                            color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                },
            onClick = open,
        )
    }
}

/** What a connection that shows no projects, or old ones, needs. */
private fun LazyListScope.connections(sources: List<HomeSource>) {
    for (source in sources) {
        val old = source.sessions?.missions?.old == true
        if (source.connected != null && !old) continue
        item("connection-${source.id}", "connection") {
            Column(
                Modifier.fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 8.dp)
                    .testTag("projects-of-${source.id}")
                    .semantics(mergeDescendants = true) {}
            ) {
                if (sources.size > 1) Caption(source.name)
                if (source.connected == null)
                    ConnectionStatus(source.state, source.directory.cursor != null)
                if (old) {
                    Text(
                        MISSIONS_UPDATE,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Spacer(Modifier.size(4.dp))
                    UpdateHere({ it.entry.id == source.id })
                }
            }
        }
    }
}
