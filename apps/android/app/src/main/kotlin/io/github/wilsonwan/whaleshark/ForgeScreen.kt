package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Composable
internal fun ForgeScreen(
    frame: Frame,
    machine: Machine,
    back: () -> Unit,
    active: () -> Boolean,
    create: () -> Unit,
    linked: (String) -> Unit,
    choose: @Composable () -> Unit,
    side: (@Composable () -> Unit)?,
) {
    val sessions = machine.sessions
    val state = machine.state()
    val directory = machine.directory()
    val online = state is Connected
    val status: @Composable () -> Unit = {
        if (!online)
            Box(Modifier.padding(horizontal = 16.dp)) {
                ConnectionStatus(state, directory.cursor != null)
            }
    }
    @Composable
    fun Choosing(content: @Composable () -> Unit) =
        Panes(
            frame.listWidth,
            {
                TabPage(frame) {
                    choose()
                    status()
                    Box(Modifier.weight(1f)) { content() }
                }
            },
            side,
        )
    Box(Modifier.fillMaxSize().testTag("forge")) {
        if (sessions == null) {
            Choosing {}
            return@Box
        }
        val nav = sessions.forge
        RetainedEffect(nav) { onRetire { nav.close() } }
        var project by rememberSaveable(machine.entry.id) { mutableStateOf<String?>(null) }
        var selected by rememberSaveable(machine.entry.id) { mutableStateOf<String?>(null) }
        var tab by rememberSaveable(machine.entry.id) { mutableStateOf(ForgeTab.PULLS.name) }
        val store = nav.store
        var restoring by remember { mutableStateOf(store == null && project != null) }
        val projects =
            remember(directory) { directory.projectList(null).projects.filter { it.id != null } }
        if (store == null) {
            LaunchedEffect(directory.cursor, project, online) {
                if (!restoring) {
                    project = null
                    return@LaunchedEffect
                }
                val id = project ?: return@LaunchedEffect
                if (!online || directory.cursor == null) return@LaunchedEffect
                restoring = false
                if (active() && projects.any { it.id == id })
                    nav.open(
                        id,
                        ForgeTab.entries.find { it.name == tab } ?: ForgeTab.PULLS,
                        selected,
                    )
                project = null
            }
            Choosing {
                if (projects.isEmpty())
                    Quiet(
                        LineIcons.gitPullRequest,
                        "No projects on ${machine.name}. Add a project to browse its forge.",
                    )
                LazyColumn {
                    items(projects.sortedByDescending { it.id == nav.last }) { choice ->
                        NavRow(
                            choice.name,
                            "forge-project-${choice.id}",
                            LineIcons.folder,
                            if (choice.id == nav.last) "Last opened" else null,
                            online && '\u0000' !in checkNotNull(choice.id),
                        ) {
                            nav.open(checkNotNull(choice.id))
                        }
                    }
                }
            }
            return@Box
        }
        val view by key(store) { store.state.collectAsState() }
        if (view.retired || !store.current()) {
            LaunchedEffect(store) {
                if (nav.store === store) {
                    project = null
                    nav.close()
                }
            }
            return@Box
        }
        SideEffect {
            project = store.project
            selected = view.item
            tab = view.tab.name
        }
        val enabled = online && Part.ACCOUNT !in view.busy && view.login != null
        val positions = retain(store, view.item, view.tab) { mutableMapOf<String, LazyListState>() }
        val folded = retain(store, view.item, view.version) { mutableStateMapOf<String, Boolean>() }
        val diffPosition = retain(store, view.selection.path) { LazyListState() }
        val refresh =
            HeaderAction(
                LineIcons.refreshCw,
                "Refresh",
                "forge-refresh",
                online && Part.ACCOUNT !in view.busy,
                onClick = store::refresh,
            )
        val actions: @Composable () -> Unit = {
            ForgeActions(store, view) { active() && nav.store === store }
        }
        val detail: @Composable () -> Unit = {
            key(store, view.item, view.tab) {
                val proposal =
                    retain(store, view.version, view.proposalRevision, state) {
                        IssueProposal(sessions, store, active, create)
                    }
                SideEffect {
                    proposal.active = { active() && nav.store === store }
                    proposal.opened = create
                }
                ForgeDetailPane(
                    sessions,
                    store,
                    view,
                    enabled,
                    proposal,
                    positions,
                    folded,
                    diffPosition,
                ) {
                    if (
                        active() &&
                            nav.store === store &&
                            store.current() &&
                            view.version == store.state.value.version
                    )
                        store.leaving { linked(it) }
                }
            }
        }
        val whole = view.selection.path != null || view.selection.log != null
        val open = view.item != null || view.form != null
        val list: @Composable () -> Unit = {
            var filters by remember(store, view.tab) { mutableStateOf(false) }
            var searching by rememberSaveable(view.tab) { mutableStateOf(false) }
            val query = view.list.filter.query.orEmpty()
            TabPage(
                frame,
                listOfNotNull(
                    HeaderAction(
                            LineIcons.search,
                            "Search",
                            "forge-search-open",
                            enabled,
                            query.isNotEmpty(),
                        ) {
                            searching = true
                        }
                        .takeIf { view.tab != ForgeTab.RUNS },
                    HeaderAction(
                        LineIcons.funnel,
                        "Filters",
                        "forge-filters",
                        enabled,
                        view.list.filter.copy(query = null) != ForgeFilter(),
                    ) {
                        filters = true
                        store.choices()
                    },
                ),
                search =
                    HeaderSearch(
                            query,
                            "Search ${view.tab.label.lowercase()}",
                            "forge-search",
                            store::search,
                            {
                                store.search(store.state.value.list.filter.query.orEmpty(), true)
                            },
                        ) {
                            searching = false
                            if (query.isNotEmpty()) store.search("", true)
                        }
                        .takeIf { searching && view.tab != ForgeTab.RUNS },
            ) {
                status()
                ForgeStatus(store, view, Part.ACCOUNT, online)
                if (!open) actions()
                ForgeList(
                    sessions,
                    nav,
                    store,
                    view,
                    enabled,
                    projects.find { it.id == store.project }?.name.orEmpty(),
                    refresh,
                ) {
                    store.leaving {
                        project = null
                        nav.close()
                    }
                }
            }
            if (filters) ForgeFilters(store, view, enabled) { filters = false }
        }
        val item: @Composable () -> Unit = {
            Page(
                view.heading(),
                back.takeIf {
                    !frame.wide ||
                        whole ||
                        view.selection.runId != null && view.tab == ForgeTab.PULLS
                },
                actions = listOf(refresh).takeIf { !frame.wide || whole }.orEmpty(),
            ) {
                if (!frame.wide || whole) {
                    status()
                    ForgeStatus(store, view, Part.ACCOUNT, online)
                }
                actions()
                if (view.form == null) detail()
            }
        }
        if (whole) item() else Panes(frame.listWidth, list, side ?: item.takeIf { open })
    }
}

internal val ForgeTab.label
    get() =
        when (this) {
            ForgeTab.PULLS -> "Pull requests"
            ForgeTab.ISSUES -> "Issues"
            ForgeTab.RUNS -> "Runs"
        }

private fun Browser.heading() =
    when {
        selection.log != null -> "Log"
        selection.path != null -> "Changes"
        item == null -> "New issue"
        selection.runId != null || tab == ForgeTab.RUNS -> "Run"
        tab == ForgeTab.PULLS -> "Pull request"
        else -> "Issue"
    }

@Composable
internal fun ForgeButton(label: String, tag: String, enabled: Boolean = true, click: () -> Unit) {
    TextButton(
        onClick = click,
        enabled = enabled,
        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).testTag(tag),
    ) {
        Text(fileLabel(label), inlineContent = marks)
    }
}

@Composable
internal fun ForgeStatus(store: ForgeStore, view: Browser, part: Part, enabled: Boolean) {
    if (part in view.busy) Text("Loading…", Modifier.testTag("loading-$part"))
    view.errors[part]?.let { failure ->
        val update = if (failure.code == "unknown_method") " Update the server." else ""
        Text(fileLabel(failure.message + update), inlineContent = marks)
        Action("Try again", "retry-$part", enabled = enabled) { store.retry(part) }
    }
}

@Composable
private fun ForgeList(
    sessions: MachineSessions,
    nav: ForgeNavigation,
    store: ForgeStore,
    view: Browser,
    enabled: Boolean,
    project: String,
    refresh: HeaderAction,
    choose: () -> Unit,
) {
    val tab = view.tab
    val list = view.list
    val page = list.page
    val position = nav.position(tab, list.scrollRevision)
    val fallback = remember { FocusRequester() }
    val target = nav.focus
    val rows = page?.items.orEmpty()
    val now = remember(page) { System.currentTimeMillis() }
    val index = rows.indexOfFirst { it.key == target }

    LaunchedEffect(target, view.item) {
        if (
            target != null &&
                view.item == null &&
                nav.store === store &&
                store.state.value.version == view.version
        ) {
            if (index < 0) {
                fallback.requestFocus()
                nav.focus = null
            } else if (position.layoutInfo.visibleItemsInfo.none { it.index == index })
                position.scrollToItem(index)
        }
    }
    Column(Modifier.fillMaxSize().testTag("forge-list").focusRequester(fallback).focusable()) {
        Row(
            Modifier.horizontalScroll(rememberScrollState())
                .padding(start = 16.dp, top = 8.dp, end = 16.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            for (value in ForgeTab.entries) Chip(
                value.label,
                "forge-$value",
                selected = value == tab,
                enabled = enabled,
            ) {
                store.select(value)
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f)) {
                Chip(
                    "$project · ${view.login.orEmpty()}".marked(),
                    "forge-choose",
                    icon = { ProjectMark(sessions, store.project, project, size = 18.dp) },
                    opens = true,
                    onClick = choose,
                )
            }
            IconAction(
                refresh.icon,
                refresh.label,
                refresh.tag,
                enabled = refresh.enabled,
                onClick = refresh.onClick,
            )
        }
        ForgeStatus(store, view, Part.LIST, enabled)
        PullToRefreshBox(
            Part.LIST in view.busy,
            { if (enabled) store.refresh() },
            Modifier.fillMaxSize(),
        ) {
            LazyColumn(Modifier.fillMaxSize().testTag("forge-rows"), state = position) {
                itemsIndexed(rows) { i, row ->
                    val description = remember(row) { row.description().forgePlain() }
                    val rowFocus = remember { FocusRequester() }
                    LaunchedEffect(target, view.item, index, view.version) {
                        if (
                            index == i &&
                                target != null &&
                                view.item == null &&
                                nav.focus == target &&
                                nav.store === store &&
                                store.state.value.version == view.version
                        ) {
                            rowFocus.requestFocus()
                            nav.focus = null
                        }
                    }
                    ForgeItem(
                        row,
                        now,
                        Modifier.fillMaxWidth()
                            .heightIn(min = 60.dp)
                            .background(
                                if (row.key == view.item)
                                    MaterialTheme.colorScheme.secondaryContainer
                                else Color.Transparent
                            )
                            .focusRequester(rowFocus)
                            .focusable()
                            .testTag("forge-row-${row.key}")
                            .clickable(enabled = enabled) { store.open(row.key) }
                            .clearAndSetSemantics {
                                contentDescription = revealHidden(description).text
                                selected = row.key == view.item
                            },
                    )
                }
                item {
                    if (page != null) {
                        if (rows.isEmpty() && Part.LIST !in view.busy) Text("No results.")
                        if (page.unreadable > 0) Text("${page.unreadable} unreadable")
                        if (page.capped)
                            Text(
                                "Only the first 1,000 results are available. Narrow the search to see others."
                            )
                        if (page.next != null)
                            Action(
                                "Load more",
                                "forge-more",
                                enabled = enabled && Part.LIST !in view.busy,
                                onClick = store::more,
                            )
                    }
                }
            }
        }
    }
}

internal fun String.forgePlain() =
    replace(Regex("[\\p{Cc}&&[^\n]]")) {
        "⟨U+" + it.value.single().code.toString(16).uppercase().padStart(4, '0') + "⟩"
    }

internal fun forgeDate(millis: Long): String =
    DateTimeFormatter.ofPattern("d MMM uuuu HH:mm")
        .withZone(ZoneId.systemDefault())
        .format(Instant.ofEpochMilli(millis))

private fun labels(labels: List<ForgeLabel>, more: Boolean) =
    labels.joinToString { it.name } + if (more) " (more labels)" else ""

private fun people(assignees: List<ForgePerson>, more: Boolean) =
    assignees.joinToString { it.login } + if (more) " (more assignees)" else ""

internal fun ForgeRow.description(): String = buildString {
    fun issue(
        number: Int,
        state: String,
        author: ForgePerson?,
        tags: List<ForgeLabel>,
        tagsMore: Boolean,
        assignees: List<ForgePerson>,
        assigneesMore: Boolean,
        milestone: ForgeMilestone?,
        comments: Long,
        progress: ForgeProgress?,
    ) {
        appendLine("Issue #$number $title · $state")
        appendLine("By ${author?.login?:"ghost"} · $comments comments")
        appendLine("Labels ${labels(tags,tagsMore)}")
        appendLine("Assignees ${people(assignees,assigneesMore)}")
        milestone?.let { appendLine("Milestone ${it.title}") }
        progress?.let { appendLine("${it.completed} of ${it.total} sub-issues complete") }
    }
    when (val row = this@description) {
        is ForgeIssue ->
            with(row) {
                issue(
                    number,
                    state,
                    author,
                    labels,
                    labelsMore,
                    assignees,
                    assigneesMore,
                    milestone,
                    comments,
                    subIssues,
                )
            }
        is ForgeDetail ->
            with(row) {
                issue(
                    number,
                    state,
                    author,
                    labels,
                    labelsMore,
                    assignees,
                    assigneesMore,
                    milestone,
                    comments,
                    subIssues,
                )
            }
        is ForgePull ->
            with(row) {
                appendLine("Pull request #$number $title · $state")
                appendLine("$head into $base · By ${author?.login?:"ghost"}")
                appendLine("Labels ${labels(labels,labelsMore)}")
                appendLine("Assignees ${people(assignees,assigneesMore)}")
                appendLine(
                    "Review ${review?:"none"} · Checks ${checks.summary} · Mergeability $mergeable"
                )
                appendLine("$additions additions, $deletions deletions")
            }
        is ForgeRun ->
            with(row) {
                appendLine("Run #$number $title · $status ${result.orEmpty()}")
                appendLine("$workflow · ${branch.orEmpty()} · $event · ${actor?.login?:"ghost"}")
            }
    }
    append("Updated ${forgeDate(updatedAt)}")
}
