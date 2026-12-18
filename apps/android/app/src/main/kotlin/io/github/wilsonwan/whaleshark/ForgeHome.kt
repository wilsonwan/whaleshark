package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ForgeFilter
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine

/** An item open beside or over the list, to mark its row. */
internal data class ForgeOpened(val machine: String, val project: String, val key: String)

private class ForgeMachine(
    val machine: Machine,
    val state: MachineState?,
    val stale: Boolean,
    val sources: List<ForgeSource>,
) {
    val online
        get() = state is Connected
}

@Composable
private fun forgeMachines(all: List<Machine>): List<ForgeMachine> {
    val result = mutableListOf<ForgeMachine>()
    for (machine in all) {
        val sessions = machine.sessions
        key(machine.entry.id) {
            val state = machine.state()
            val directory = machine.directory()
            val sources =
                remember(directory, machine.name, sessions) {
                    if (sessions == null) return@remember emptyList()
                    directory.projectList(null).projects.mapNotNull { project ->
                        project.id
                            ?.takeIf { '\u0000' !in it }
                            ?.let {
                                ForgeSource(
                                    machine.entry.id,
                                    machine.name,
                                    sessions,
                                    it,
                                    project.name,
                                )
                            }
                    }
                }
            result += ForgeMachine(machine, state, directory.cursor != null, sources)
        }
    }
    return result
}

/** The forge list of every project on every connection, or of the one project chosen. */
@Composable
internal fun ForgeHome(
    frame: Frame,
    all: List<Machine>,
    overview: ForgeOverview,
    opened: ForgeOpened?,
    open: (Machine, ForgeSource, String) -> Unit,
    create: (Machine, ForgeSource) -> Unit,
) {
    val machines = forgeMachines(all)
    val chosen = overview.chosen
    val shown = machines.flatMap { m ->
        m.sources.filter {
            chosen == null || chosen.first == it.machine && chosen.second == it.project
        }
    }
    val reachable = shown.filter { s ->
        machines.any { it.online && it.machine.entry.id == s.machine }
    }
    val tab = overview.tab
    val filter = overview.filter()
    val works = remember(reachable) { reachable.map { it.sessions.drafts.forge }.distinct() }
    val written by
        remember(works) { combine(works.map { it.written }) { it.toList() } }
            .collectAsState(emptyList())
    LifecycleResumeEffect(reachable, tab, filter, written) {
        overview.load(reachable)
        onPauseOrDispose {}
    }
    val sheet = overview.sheet
    var searching by rememberSaveable(tab) { mutableStateOf(filter.query != null) }
    var typed by rememberSaveable(tab) { mutableStateOf(filter.query.orEmpty()) }
    LaunchedEffect(typed) {
        val query = typed.ifBlank { null }
        if (query == overview.filter().query) return@LaunchedEffect
        delay(400)
        overview.setFilter(overview.filter().copy(query = query))
    }
    val only = machines.source(chosen)
    TabPage(
        frame,
        listOfNotNull(
            HeaderAction(
                    LineIcons.search,
                    "Search",
                    "forge-search-open",
                    active = typed.isNotEmpty(),
                ) {
                    searching = true
                }
                .takeIf { tab != ForgeTab.RUNS },
            HeaderAction(
                    LineIcons.squarePen,
                    "New issue",
                    "forge-new",
                    enabled = reachable.isNotEmpty(),
                ) {
                    val machine = machines.find { it.machine.entry.id == only?.machine }
                    if (only != null && machine != null) create(machine.machine, only)
                    else overview.sheet = ForgeSheet.CREATE
                }
                .takeIf { tab == ForgeTab.ISSUES },
            HeaderAction(
                LineIcons.funnel,
                "Filters",
                "forge-filters",
                active = chosen != null || filter.copy(query = null) != ForgeFilter(),
            ) {
                overview.sheet = ForgeSheet.FILTER
            },
        ),
        search =
            HeaderSearch(
                    typed,
                    "Search ${tab.items}",
                    "forge-search",
                    { typed = it },
                    {
                        overview.setFilter(overview.filter().copy(query = typed.ifBlank { null }))
                    },
                ) {
                    searching = false
                    typed = ""
                }
                .takeIf { searching && tab != ForgeTab.RUNS },
    ) {
        Segments(
            ForgeTab.entries.map { Segment(it.label, "forge-$it") },
            ForgeTab.entries.indexOf(tab),
            Modifier.padding(start = 20.dp, top = 4.dp, end = 20.dp),
            fit = true,
        ) {
            overview.select(ForgeTab.entries[it])
        }
        if (only != null)
            Text(
                forgeLine(only.place(machines)),
                Modifier.padding(start = 20.dp, top = 10.dp, end = 20.dp).testTag("forge-chosen"),
                inlineContent = marks,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
            )
        ForgeRows(machines, shown, chosen != null, overview, opened, open)
    }
    if (sheet == ForgeSheet.CREATE)
        ForgeProjects("New issue in", machines, chosen, false, { overview.sheet = null }) { source
            ->
            if (source != null)
                machines
                    .find { it.machine.entry.id == source.machine }
                    ?.let { create(it.machine, source) }
        }
    if (sheet == ForgeSheet.FILTER)
        key(tab) {
            var project by remember { mutableStateOf(chosen) }
            var choosing by remember { mutableStateOf(false) }
            val source = machines.source(project)
            LaunchedEffect(source) { if (source != null) overview.loadChoices(source) }
            ForgeFilters(
                tab,
                filter,
                source?.let { overview.choices(it) },
                project != chosen,
                { project = null },
                { overview.sheet = null },
                { ProjectField(project != null, source, machines) { choosing = true } },
            ) {
                overview.choose(project)
                overview.setFilter(it)
            }
            if (choosing)
                ForgeProjects("Project", machines, project, true, { choosing = false }) {
                    project = it?.let { it.machine to it.project }
                }
        }
}

private fun List<ForgeMachine>.source(project: Pair<String, String>?) =
    project?.let { (machine, id) ->
        firstNotNullOfOrNull { m ->
            m.sources.find { it.machine == machine && it.project == id }
        }
    }

private fun ForgeSource.place(machines: List<ForgeMachine>) =
    listOfNotNull(machineName.takeIf { machines.size > 1 }, projectName).joinToString(" · ")

@Composable
private fun ProjectField(
    chosen: Boolean,
    source: ForgeSource?,
    machines: List<ForgeMachine>,
    open: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        open,
        Modifier.fillMaxWidth().testTag("filter-project"),
        shape = MaterialTheme.shapes.extraSmall,
        color = Color.Transparent,
        border = BorderStroke(1.dp, colors.outline),
    ) {
        Row(
            Modifier.heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            if (source != null)
                ProjectMark(source.sessions, source.project, source.projectName, size = 24.dp)
            else Icon(LineIcons.folder, contentDescription = null, Modifier.size(24.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    "Project",
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    when {
                        source != null -> forgeLine(source.place(machines))
                        chosen -> AnnotatedString("Not available now")
                        else -> AnnotatedString("All projects")
                    },
                    inlineContent = marks,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyLarge,
                )
            }
            RowEnd(LineIcons.chevronDown)
        }
    }
}

@Composable
private fun ForgeRows(
    machines: List<ForgeMachine>,
    shown: List<ForgeSource>,
    single: Boolean,
    overview: ForgeOverview,
    opened: ForgeOpened?,
    open: (Machine, ForgeSource, String) -> Unit,
) {
    val tab = overview.tab
    val entries = overview.entries(shown)
    val loading = shown.any { overview.loading(it) }
    val waiting = shown.filter { overview.read(it) == null && overview.loading(it) }
    val failed = shown.mapNotNull { s -> overview.read(s)?.failure?.let { s to it } }
    val offline = machines.filter { m ->
        !m.online && (!single || m.sources.any { s -> s in shown })
    }
    var pulled by remember { mutableStateOf(false) }
    LaunchedEffect(loading) { if (!loading) pulled = false }
    val now = remember(entries) { System.currentTimeMillis() }
    val position = rememberLazyListState()
    val refresh = {
        pulled = true
        overview.load(
            shown.filter { s -> machines.any { it.online && it.machine.entry.id == s.machine } },
            fresh = true,
        )
    }
    PullToRefreshBox(pulled && loading, refresh, Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("forge-rows").semantics {
                customActions =
                    listOf(
                        CustomAccessibilityAction("Refresh") {
                            refresh()
                            true
                        }
                    )
            },
            state = position,
        ) {
            var group: String? = null
            for (entry in entries) {
                if (entry.group != group) {
                    group = entry.group
                    val heading = entry.group
                    item(key = "group-$heading", contentType = "group") { GroupHeading(heading) }
                }
                val source = entry.source
                val row = entry.row
                item(
                    key = "${source.machine}\u0000${source.project}\u0000${row.key}",
                    contentType = "row",
                ) {
                    val chosen =
                        opened?.machine == source.machine &&
                            opened.project == source.project &&
                            opened.key == row.key
                    val owner = machines.find { it.machine.entry.id == source.machine }
                    val focus = remember { FocusRequester() }
                    val last = overview.lastOpened
                    if (
                        opened == null &&
                            last != null &&
                            last.machine == source.machine &&
                            last.project == source.project &&
                            last.key == row.key
                    )
                        LaunchedEffect(Unit) {
                            withFrameNanos {}
                            focus.requestFocus()
                            overview.lastOpened = null
                        }
                    val description =
                        remember(row, source) {
                            "${source.projectName}\n${row.description()}".forgePlain()
                        }
                    ForgeItem(
                        row,
                        now,
                        Modifier.fillMaxWidth()
                            .heightIn(min = 64.dp)
                            .background(
                                if (chosen) MaterialTheme.colorScheme.secondaryContainer
                                else Color.Transparent
                            )
                            .testTag("forge-row-${row.key}")
                            .focusRequester(focus)
                            .focusable()
                            .clickable(enabled = owner?.online == true) {
                                owner?.let { open(it.machine, source, row.key) }
                            }
                            .clearAndSetSemantics {
                                contentDescription = revealHidden(description).text
                                selected = chosen
                            },
                    ) {
                        ProjectMark(source.sessions, source.project, source.projectName)
                    }
                }
            }
            if (entries.isEmpty() && waiting.isNotEmpty())
                items(6, contentType = { "placeholder" }) { Placeholder() }
            if (
                entries.isEmpty() &&
                    !loading &&
                    failed.size < shown.size &&
                    offline.isEmpty() &&
                    shown.isNotEmpty() &&
                    shown.none { overview.read(it)?.next != null }
            )
                item(key = "empty", contentType = "empty") {
                    Quiet(LineIcons.anvil, "No ${tab.items} here.")
                }
            if (shown.isEmpty() && offline.isEmpty())
                item(key = "none", contentType = "empty") {
                    Quiet(
                        LineIcons.anvil,
                        if (single) "The chosen project is not available now."
                        else "Add a project to see its PRs, issues and runs.",
                    )
                }
            items(
                offline,
                key = { "offline-${it.machine.entry.id}" },
                contentType = { "offline" },
            ) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
                    if (machines.size > 1)
                        Text(
                            it.machine.name,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontSize = 13.sp,
                        )
                    ConnectionStatus(it.state, it.stale)
                }
            }
            items(
                failed,
                key = { (s, _) -> "failed-${s.machine}\u0000${s.project}" },
                contentType = { "gray" },
            ) { (s, failure) ->
                val update = if (failure.code == "unknown_method") " Update the server." else ""
                GreyLine(
                    if (single) failure.message.shortenPulls() + update
                    else
                        "Could not read ${s.projectName}. ${failure.message.shortenPulls()}$update",
                    "retry-${s.project}",
                ) {
                    overview.load(listOf(s), fresh = true)
                }
            }
            for (s in shown) {
                val read = overview.read(s) ?: continue
                if (read.unreadable == 0L && !read.capped && read.next == null) continue
                val from = if (single) "" else "${s.projectName.forgePlain().oneLine()}: "
                item(key = "foot-${s.machine}\u0000${s.project}", contentType = "foot") {
                    Column(
                        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
                        Arrangement.spacedBy(6.dp),
                    ) {
                        if (read.unreadable > 0) ForgeQuiet("$from${read.unreadable} unreadable")
                        if (read.capped)
                            ForgeQuiet(
                                "${from}Only the first 1,000 results are available. Narrow the search to see others."
                            )
                        if (read.next != null)
                            Action(
                                if (single) "Load more"
                                else "Load more from ${s.projectName.forgePlain().oneLine()}",
                                if (single) "forge-more" else "forge-more-${s.project}",
                                Modifier.fillMaxWidth(),
                                enabled = !overview.loading(s),
                                look = Look.TONAL,
                            ) {
                                overview.more(s)
                            }
                    }
                }
            }
            item(key = "end", contentType = "end") { Spacer(Modifier.height(12.dp)) }
        }
    }
}

@Composable
private fun GroupHeading(text: String) =
    Text(
        text,
        Modifier.fillMaxWidth()
            .padding(start = 20.dp, top = 14.dp, end = 20.dp, bottom = 6.dp)
            .semantics {
                heading()
            },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        fontSize = 13.sp,
        fontWeight = FontWeight.Medium,
    )

@Composable
private fun GreyLine(text: String, tag: String, retry: () -> Unit) =
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClickLabel = "Try again", onClick = retry)
            .padding(horizontal = 20.dp, vertical = 8.dp)
            .testTag(tag),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Icon(
            LineIcons.circleAlert,
            contentDescription = null,
            Modifier.size(16.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            remember(text) { forgeLine(text) },
            Modifier.weight(1f),
            inlineContent = marks,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodyMedium,
        )
        Icon(
            LineIcons.refreshCw,
            contentDescription = null,
            Modifier.size(16.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }

@Composable
private fun Placeholder() {
    val block = MaterialTheme.colorScheme.surfaceContainerHigh
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 20.dp, vertical = 10.dp),
        Arrangement.spacedBy(13.dp),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.size(34.dp).background(block, RoundedCornerShape(10.dp)))
        Column(Modifier.weight(1f), Arrangement.spacedBy(8.dp)) {
            Box(
                Modifier.fillMaxWidth(0.7f)
                    .height(14.dp)
                    .background(block, RoundedCornerShape(4.dp))
            )
            Box(Modifier.width(120.dp).height(12.dp).background(block, RoundedCornerShape(4.dp)))
        }
    }
}

@Composable
private fun ForgeProjects(
    title: String,
    machines: List<ForgeMachine>,
    chosen: Pair<String, String>?,
    everything: Boolean,
    close: () -> Unit,
    choose: (ForgeSource?) -> Unit,
) =
    Sheet(title, close, tall = true) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            if (everything)
                NavRow(
                    "All projects",
                    "forge-project-all",
                    LineIcons.folder,
                    selected = chosen == null,
                ) {
                    choose(null)
                    close()
                }
            for (m in machines) {
                if (m.sources.isEmpty()) continue
                if (machines.size > 1) GroupHeading(m.machine.name)
                for (source in m.sources) NavRow(
                    source.projectName.forgePlain().oneLine(),
                    "forge-project-${source.project}",
                    enabled = m.online,
                    selected = chosen == source.machine to source.project,
                    leading = {
                        ProjectMark(source.sessions, source.project, source.projectName)
                    },
                ) {
                    choose(source)
                    close()
                }
            }
        }
    }
