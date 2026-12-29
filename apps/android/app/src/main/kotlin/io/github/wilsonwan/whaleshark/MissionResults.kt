package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MissionThreadState
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** So many show until the person asks for all. */
internal const val FIRST_FOUND = 5

/** What the rows need of the list they stand in. */
internal class MissionResults(
    val sources: Map<String, HomeSource>,
    val now: Long,
    val selected: String?,
    val several: Boolean,
    val menu: MutableState<RowMenu?>,
    val swipes: Swipes?,
)

/** The projects that a search found and then their threads. */
internal fun LazyListScope.missionResults(
    found: FoundMissions,
    view: HomeView,
    list: MissionResults,
    actions: HomeActions,
) {
    group(
        "Projects",
        found.missions,
        { it.mission.key },
        view.allMissions,
        { view.allMissions = true },
    ) { row ->
        FoundMissionRow(row, list) {
            actions.openMission(row.mission.connection, row.mission.at.mission, null)
        }
    }
    group(
        "Threads",
        found.threads,
        { it.thread.key },
        view.allThreads,
        { view.allThreads = true },
    ) { row ->
        val mission = row.thread.mission
        FoundThreadRow(row, list) {
            val session = row.thread.opens
            if (session != null) actions.open(mission.connection, session, null)
            else actions.openMission(mission.connection, mission.at.mission, OVERVIEW)
        }
    }
}

private fun <T> LazyListScope.group(
    title: String,
    rows: List<T>,
    key: (T) -> String,
    all: Boolean,
    showAll: () -> Unit,
    row: @Composable (T) -> Unit,
) {
    if (rows.isEmpty()) return
    item("found-$title", "section") { SectionHeading(title) }
    items(if (all) rows else rows.take(FIRST_FOUND), key, { title }) { row(it) }
    if (!all && rows.size > FIRST_FOUND)
        item("all-$title", "all") {
            NavRow("Show all ${rows.size}", "all-${title.lowercase()}", quiet = true) { showAll() }
        }
}

@Composable
private fun FoundMissionRow(found: FoundMission, list: MissionResults, open: () -> Unit) {
    val known = found.mission
    val source = list.sources.getValue(known.connection)
    val row = source.missionRow(known.at.mission, known.mission, list.several)
    val archived = known.archivedAt != null
    Box(Modifier.alpha(if (row.stale) STALE_ALPHA else 1f)) {
        NavRow(
            known.name,
            "found-project-${row.id}",
            listOfNotNull(
                    found.reason?.let { revealHidden(it).text },
                    "Archived".takeIf { archived },
                    source.name.takeIf { list.several },
                )
                .joinToString(" · ")
                .ifEmpty { null },
            selected = list.selected == "${source.id}/${known.mission.session}",
            leading = { MissionIcon(row.icon, row.color) },
            trailing = {
                Column(horizontalAlignment = Alignment.End) {
                    Text(
                        ago(known.archivedAt ?: known.active, list.now),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    if (row.waits > 0)
                        Text(
                            "${row.waits} for you",
                            color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
                            style = MaterialTheme.typography.bodyMedium,
                        )
                }
            },
            quiet = archived,
            onClick = open,
        )
    }
}

@Composable
private fun FoundThreadRow(found: FoundThread, list: MissionResults, open: () -> Unit) {
    val thread = found.thread
    val source = list.sources.getValue(thread.mission.connection)
    val stale = source.last || source.away
    val sign: @Composable () -> Unit = {
        val state = thread.sign
        if (state == null) Box(Modifier.size(signSize)) else ThreadSign(state, stale)
    }
    val row = thread.row
    if (row != null)
        return SessionItem(
            row.copy(name = thread.name, place = thread.mission.name),
            source,
            list.now,
            list.selected == "${source.id}/${row.id}",
            list.several,
            list.menu,
            swipes = list.swipes,
            showProject = false,
            reason = found.reason,
            leading = sign,
        ) {
            open()
        }
    Box(Modifier.alpha(if (stale) STALE_ALPHA else 1f)) {
        NavRow(
            thread.name,
            "found-thread-${thread.id}",
            listOfNotNull(
                    found.reason?.let { revealHidden(it).text },
                    thread.mission.name,
                    source.name.takeIf { list.several },
                )
                .joinToString(" · "),
            when {
                thread.opens != null -> ago(thread.archivedAt ?: thread.active, list.now)
                thread.state == MissionThreadState.QUEUED -> "Waiting for room"
                else -> thread.sign?.group?.title
            },
            leading = { Box(Modifier.padding(start = 4.dp)) { sign() } },
            quiet = thread.archivedAt != null,
            onClick = open,
        )
    }
}

/** Null for a session that is not archived and whose thread is not known. */
private val KnownThread.sign
    get() =
        when (state) {
            MissionThreadState.ARCHIVED -> ThreadState.ARCHIVED
            MissionThreadState.RESOLVED -> ThreadState.RESOLVED
            MissionThreadState.QUEUED,
            MissionThreadState.WORKING -> ThreadState.WORKING
            MissionThreadState.SUGGESTED -> ThreadState.SUGGESTED
            MissionThreadState.WAITING -> ThreadState.WAITING
            MissionThreadState.LANDING -> ThreadState.LANDING
            MissionThreadState.REVIEW -> ThreadState.REVIEW
            MissionThreadState.IDLE -> ThreadState.IDLE
            null -> ThreadState.ARCHIVED.takeIf { archivedAt != null }
        }
