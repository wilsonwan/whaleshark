package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val HomeSource.takesMissions
    get() = connected != null && sessions?.missions?.old == false

/** The projects of all connections, each directory being read once. */
@Composable
private fun missionRows(sources: List<HomeSource>): Map<String, MissionRow> {
    val several = sources.size > 1
    val rows = sources.flatMap { source ->
        key(source.id) {
            val directory = source.directory
            val facts = remember(directory) { directory.missionFacts() }
            val reachable = source.connected != null
            remember(directory, source.name, reachable, source.trouble, several) {
                source.missionRows(facts, several)
            }
        }
    }
    return remember(rows) { rows.associateBy { it.key } }
}

/** What stands in the list, each with a key of its own. */
private sealed interface MissionItem {
    val key: Any

    data class Heading(val group: MissionGroup) : MissionItem {
        override val key = "group-$group"
    }

    data object NonePinned : MissionItem {
        override val key = "none-pinned"
    }

    data class Project(override val key: String) : MissionItem
}

private fun List<MissionSection>.items() = buildList {
    if (this@items.none { it.group == MissionGroup.PINNED }) {
        add(MissionItem.Heading(MissionGroup.PINNED))
        add(MissionItem.NonePinned)
    }
    for (section in this@items) {
        add(MissionItem.Heading(section.group))
        section.keys.mapTo(this) { MissionItem.Project(it) }
    }
}

@Composable
internal fun MissionsScreen(
    frame: Frame,
    sources: List<HomeSource>,
    selected: String?,
    view: MissionListState,
    refresh: Refresh?,
    open: (MissionRow) -> Unit,
    create: () -> Unit,
) {
    val rows = missionRows(sources)
    val next = remember(rows) { rows.values.toList().sections() }
    val able = sources.any { it.takesMissions }
    val rest = view.rememberRest(rows.isNotEmpty())
    val sections =
        next.after(
            rest.shownFor(Unit),
            if (rest.busy) Hold.ALL else Hold.NONE,
            rows::containsKey,
        )
    val items = remember(sections) { sections.items() }
    Follow(rest, Unit, sections, remember(items) { items.map { it.key } })
    val now = clock(60_000)
    val current by rememberUpdatedState(rows)
    val opens by rememberUpdatedState(open)
    val acts = remember(rest) { MissionRowActs { key -> rest.press { current[key]?.let(opens) } } }
    TabPage(frame, refresh = refresh) {
        if (sections.isEmpty()) {
            NoMissions(able, create, Modifier.refreshes(refresh)) { connections(sources) }
            return@TabPage
        }
        ListWithAction({
            FloatingAction("New project", "project-new", LineIcons.plus, able, create)
        }) { below ->
            LazyColumn(
                Modifier.fillMaxSize().testTag("projects").refreshes(refresh).follows(rest),
                rest.list,
                contentPadding = PaddingValues(top = 8.dp, bottom = below),
            ) {
                for (item in items) item(item.key, item::class) {
                    when (item) {
                        is MissionItem.Heading ->
                            SectionHeading(
                                item.group.title,
                                Modifier.animateItem(null, fadeOutSpec = null),
                            )
                        MissionItem.NonePinned -> NonePinned()
                        is MissionItem.Project ->
                            rows[item.key]?.let { row ->
                                MissionLine(
                                    row,
                                    ago(row.active, now),
                                    row.label(now),
                                    selected == row.key,
                                    acts,
                                    Modifier.animateItem(null, fadeOutSpec = null),
                                )
                            }
                    }
                }
                connections(sources)
            }
        }
    }
}

/**
 * A list with a button that floats over its lower end. The list is given the room it needs [below]
 * its last row to scroll that free of the button, and the lines that come up from below stay above
 * the button.
 */
@Composable
private fun ColumnScope.ListWithAction(
    action: (@Composable () -> Unit)?,
    list: @Composable (below: Dp) -> Unit,
) {
    val density = LocalDensity.current
    var foot by remember { mutableStateOf(88.dp) }
    Box(Modifier.weight(1f).fillMaxWidth()) {
        Box(Modifier.fillMaxSize().endsAboveUndo()) { list(foot) }
        if (action != null)
            Box(
                Modifier.align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .keepsLinesAbove()
                    .onSizeChanged { foot = with(density) { it.height.toDp() } }
                    .padding(16.dp),
                Alignment.BottomEnd,
            ) {
                action()
            }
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
