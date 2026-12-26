package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.ForgeFilter
import io.github.wilsonwan.whaleshark.protocol.ForgePull
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine

/** An item open beside or over the list, to mark its row. */
internal data class ForgeOpened(val machine: String, val project: String, val key: String)

private class ForgeMachine(
    val machine: Machine,
    val state: MachineState?,
    val stale: Boolean,
    val sources: List<ForgeSource>,
    val ranks: Map<String, Int>,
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
            val ranks = directory.pinRanks(state as? Connected)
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
            result += ForgeMachine(machine, state, directory.cursor != null, sources, ranks)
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
    addProject: (Machine) -> Unit,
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
    AfterGitHubSignIn(machines.sumOf { it.machine.sessions?.gitHub?.succeeded ?: 0 }) {
        overview.load(reachable, fresh = true)
    }
    val sheet = overview.sheet
    var searching by rememberSaveable(tab) { mutableStateOf(filter.query != null) }
    var searchKey by rememberSaveable(tab) { mutableStateOf(0) }
    var typed by rememberSaveable(tab) { mutableStateOf(filter.query.orEmpty()) }
    val query = typed.ifBlank { null }
    val searchError = if (tab == ForgeTab.RUNS) null else forgeTextError(typed, 256)
    fun submitSearch() {
        if (tab != ForgeTab.RUNS && searchError == null)
            overview.setFilter(overview.filter().copy(query = query))
    }
    LaunchedEffect(tab, typed) {
        if (tab == ForgeTab.RUNS || searchError != null || query == overview.filter().query)
            return@LaunchedEffect
        delay(400)
        submitSearch()
    }
    val only = machines.source(chosen)
    val filtered =
        filter.copy(
            query = null,
            state = filter.state.takeUnless { it == "open" },
            sort = filter.sort.takeUnless { it == "updated" },
        ) != ForgeFilter()
    val loading = shown.any { overview.loading(it) }
    var pulled by remember { mutableStateOf(false) }
    LaunchedEffect(loading) { if (!loading) pulled = false }
    val refresh =
        Refresh(pulled && loading) {
            pulled = true
            overview.load(reachable, fresh = true)
        }
    TabPage(
        frame,
        listOfNotNull(
            HeaderAction(
                    LineIcons.squarePen,
                    "New issue",
                    "forge-new",
                    enabled = reachable.isNotEmpty(),
                ) {
                    val machine = machines.find { it.machine.entry.id == only?.machine }
                    if (only != null && machine != null) create(machine.machine, only)
                    else overview.sheet = ForgeSheet.Create
                }
                .takeIf { tab == ForgeTab.ISSUES },
            HeaderAction(LineIcons.search, "Search", "forge-search-open") { searching = true },
        ),
        search =
            HeaderSearch(
                    typed,
                    "Search ${tab.items}",
                    "forge-search",
                    { typed = it },
                    ::submitSearch,
                    {
                        ForgeChips(machines, chosen, filtered, overview::openFilters) {
                            overview.choose(it)
                        }
                    },
                    searchKey = tab to searchKey,
                ) {
                    searching = false
                    typed = ""
                }
                .takeIf { searching },
        refresh = refresh,
        switch = {
            Segments(
                ForgeTab.entries.map { Segment(it.label, "forge-$it") },
                ForgeTab.entries.indexOf(tab),
                Modifier.padding(switchRoom()),
                fit = true,
            ) {
                overview.select(ForgeTab.entries[it])
            }
        },
    ) {
        if (searching && searchError != null)
            Text(
                searchError,
                Modifier.padding(horizontal = 16.dp),
                color = MaterialTheme.colorScheme.error,
            )
        if (!searching && (chosen != null || filtered))
            Row(
                Modifier.fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                if (chosen != null)
                    Chip(
                        only?.place(machines)?.forgePlain()?.oneLine() ?: "Not available now",
                        "forge-chosen",
                        icon = {
                            Icon(LineIcons.folder, contentDescription = null, Modifier.size(14.dp))
                        },
                        removes = true,
                    ) {
                        overview.choose(null)
                    }
                if (filtered)
                    Chip(
                        "Filters",
                        "forge-filtered",
                        icon = {
                            Icon(LineIcons.funnel, contentDescription = null, Modifier.size(14.dp))
                        },
                        opens = true,
                    ) {
                        overview.openFilters()
                    }
            }
        ForgeRows(
            machines,
            shown,
            chosen != null,
            overview,
            addProject,
            opened,
            open,
            loading,
            refresh,
            typed.trim().takeIf { searching && tab == ForgeTab.RUNS }.orEmpty(),
        )
    }
    if (sheet == ForgeSheet.Create)
        ForgeProjects("New issue in", machines, chosen, { overview.sheet = null }) { source ->
            machines
                .find { it.machine.entry.id == source.machine }
                ?.let { create(it.machine, source) }
        }
    if (sheet is ForgeSheet.Filters)
        key(tab) {
            LaunchedEffect(only) { if (only != null) overview.loadChoices(only) }
            val canKeep = machines.any { machine ->
                shown.any { it.machine == machine.machine.entry.id } &&
                    (machine.state as? Connected)?.features?.contains(SavedSettings.KEPT_FILTERS) ==
                        true
            }
            ForgeFilters(
                sheet,
                only?.let { overview.choices(it) },
                { overview.sheet = null },
                query = query,
                restore =
                    if (canKeep)
                        { kept ->
                            if (kept.query.orEmpty() != typed) {
                                searchKey++
                                typed = kept.query.orEmpty()
                                searching = typed.isNotEmpty()
                            }
                            overview.setFilter(kept)
                        }
                    else null,
            ) {
                overview.setFilter(it.copy(query = overview.filter().query))
            }
        }
}

private fun List<ForgeMachine>.folderGroups() =
    folderGroups(map { it to it.sources }) { machine, source -> machine.ranks[source.project] }

/** The projects of the list, and the way to its other filters. */
@Composable
private fun ForgeChips(
    machines: List<ForgeMachine>,
    chosen: Pair<String, String>?,
    filtered: Boolean,
    openFilters: () -> Unit,
    choose: (Pair<String, String>?) -> Unit,
) {
    HeaderChip(
        "Filters",
        "forge-filters",
        filtered,
        { Icon(LineIcons.funnel, contentDescription = null, Modifier.size(16.dp)) },
        role = Role.Button,
    ) {
        openFilters()
    }
    HeaderChip("All", "forge-project-all", chosen == null, label = "All folders") {
        choose(null)
    }
    val choices = machines.folderGroups().flatMap { it.second }
    for (source in choices) key(source.machine, source.project) {
        val name = source.projectName.forgePlain().oneLine()
        val own = source.machine to source.project
        HeaderChip(
            name,
            "forge-project-${source.project}",
            chosen == own,
            label = if (machines.size > 1) "$name, on ${source.machineName}" else name,
        ) {
            choose(own)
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
private fun ForgeRows(
    machines: List<ForgeMachine>,
    shown: List<ForgeSource>,
    single: Boolean,
    overview: ForgeOverview,
    addProject: (Machine) -> Unit,
    opened: ForgeOpened?,
    open: (Machine, ForgeSource, String) -> Unit,
    loading: Boolean,
    refresh: Refresh,
    search: String,
) {
    val tab = overview.tab
    val runs = remember(overview, tab, overview.filter(), overview.chosen) { RunPress() }
    val all = runs.held ?: overview.entries(shown)
    SideEffect { runs.shown = all }
    val entries =
        if (search.isEmpty()) all
        else
            all.filter { entry ->
                val row = entry.row
                row.rowTitle().text.contains(search, ignoreCase = true) ||
                    row.rowFacts().text.contains(search, ignoreCase = true)
            }
    val waiting = shown.filter { overview.read(it) == null && overview.loading(it) }
    val failures = shown.mapNotNull { s -> overview.read(s)?.failure?.let { s to it } }
    val (elsewhere, broken) = failures.partition { (_, failure) -> failure.code in outsideGitHub }
    val (unsigned, failed) =
        broken.partition { (s, failure) ->
            failure.code == "forge_signed_out" && s.sessions.gitHub.offered
        }
    val signedOut = unsigned.groupBy({ it.first.sessions }, { it.first })
    val offline = machines.filter { m ->
        !m.online && (!single || m.sources.any { s -> s in shown })
    }
    val host = machines.find { it.online }?.machine
    val nothingOnGitHub = !single && offline.isEmpty() && elsewhere.size == shown.size
    val now = remember(entries) { System.currentTimeMillis() }
    LazyColumn(
        Modifier.fillMaxSize()
            .testTag("forge-rows")
            .refreshes(refresh)
            .then(if (tab == ForgeTab.RUNS) Modifier.holdsRows(runs) else Modifier),
        state = rememberLazyListState(),
    ) {
        var group: String? = null
        for (entry in entries) {
            if (entry.group != group) {
                group = entry.group
                val heading = entry.group
                item(key = "group-$heading", contentType = "group") { SectionHeading(heading) }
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
                val time = rememberTimeWords()
                val asked = entry.group == ForgeOverview.ASKED
                val description =
                    remember(row, entry.project, time, asked) {
                        val status = if (row is ForgePull) row.forgeState(asked).words else ""
                        "${entry.project}\n$status ${row.description(time)}".forgePlain()
                    }
                ForgeItem(
                    row,
                    entry.project,
                    now,
                    asked,
                    Modifier.fillMaxWidth()
                        .padding(horizontal = 8.dp)
                        .clip(RoundedCornerShape(rowCorner))
                        .heightIn(min = 64.dp)
                        .background(
                            if (chosen) MaterialTheme.colorScheme.surfaceBright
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
                )
            }
        }
        if (entries.isEmpty() && waiting.isNotEmpty())
            items(6, contentType = { "placeholder" }) { Placeholder() }
        if (
            entries.isEmpty() &&
                !loading &&
                failures.size < shown.size &&
                offline.isEmpty() &&
                shown.isNotEmpty() &&
                shown.none { overview.read(it)?.next != null }
        )
            item(key = "empty", contentType = "empty") {
                Quiet(
                    LineIcons.anvil,
                    if (search.isEmpty() || all.isEmpty()) "No ${tab.items} here."
                    else "No loaded run has “$search” in it.",
                )
            }
        if (shown.isEmpty() && offline.isEmpty())
            item(key = "none", contentType = "empty") {
                if (single) Quiet(LineIcons.anvil, "The chosen folder is not available now.")
                else EmptyForge(outside = false, host?.let { { addProject(it) } })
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
            signedOut.entries.toList(),
            key = { "signed-out-${it.key.machineId}" },
            contentType = { "signed-out" },
        ) { (sessions, sources) ->
            Column {
                GreyLine(notSignedIn(sources.first().machineName), "retry-${sessions.machineId}") {
                    overview.load(sources, fresh = true)
                }
                GitHubSignInButton(
                    sessions.gitHub,
                    "sign-in-${sessions.machineId}",
                    Modifier.padding(start = 44.dp),
                )
            }
        }
        if (elsewhere.isNotEmpty())
            item(key = "outside", contentType = "outside") {
                if (single)
                    Quiet(LineIcons.anvil, outsideText(elsewhere.first().second.code.orEmpty()))
                else if (nothingOnGitHub)
                    EmptyForge(outside = true, host?.let { { addProject(it) } })
                else
                    Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                        ForgeQuiet(
                            "Not on GitHub, so left out: " +
                                elsewhere.joinToString { (s, _) ->
                                    s.projectName.forgePlain().oneLine()
                                } +
                                "."
                        )
                    }
            }
        items(
            failed,
            key = { (s, _) -> "failed-${s.machine}\u0000${s.project}" },
            contentType = { "gray" },
        ) { (s, failure) ->
            Column {
                GreyLine(
                    if (single) failure.message.shortenPulls()
                    else "Could not read ${s.projectName}. ${failure.message.shortenPulls()}",
                    "retry-${s.project}",
                ) {
                    overview.load(listOf(s), fresh = true)
                }
                if (failure.code == "unknown_method")
                    UpdateHere({ it.entry.id == s.machine }, Modifier.padding(start = 44.dp)) {
                        overview.load(listOf(s), fresh = true)
                    }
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

internal val outsideGitHub =
    setOf(ErrorCodes.NO_REMOTE, ErrorCodes.NOT_A_REPOSITORY, "not_on_forge")

internal fun outsideText(code: String) =
    if (code == "not_on_forge") "This folder is not on GitHub. Only GitHub is supported for now."
    else "There is nothing on GitHub for this folder yet."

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
        Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 26.dp, vertical = 10.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.size(22.dp).background(block, CircleShape))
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
    close: () -> Unit,
    choose: (ForgeSource) -> Unit,
) =
    Sheet(title, close, tall = true) {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            for ((m, sources) in machines.folderGroups()) {
                if (machines.size > 1) SectionHeading(m.machine.name)
                for (source in sources) NavRow(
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
