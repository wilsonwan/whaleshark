package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Composable
internal fun ForgeScreen(
    machine: Machine,
    wide: Boolean,
    back: () -> Unit,
    active: () -> Boolean,
    create: () -> Unit,
    linked: (String) -> Unit,
) {
    val sessions = machine.sessions
    val state = machine.state()
    val directory = machine.directory()
    val online = state is Connected
    Column(Modifier.fillMaxSize().testTag("forge")) {
        Header("Forge", back)
        if (!online) ConnectionStatus(state, directory.cursor != null)
        if (sessions == null) return@Column
        val nav = sessions.forge
        RetainedEffect(nav) { onRetire { nav.close() } }
        var project by rememberSaveable(machine.entry.id) { mutableStateOf<String?>(null) }
        var selected by rememberSaveable(machine.entry.id) { mutableStateOf<String?>(null) }
        var tab by rememberSaveable(machine.entry.id) { mutableStateOf(ForgeTab.PULLS.name) }
        val store = nav.store
        var restoring by remember { mutableStateOf(store == null && project != null) }
        val projects =
            remember(directory) { directory.sessionList(null).projects.filter { it.id != null } }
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
            if (projects.isEmpty())
                Text("No projects on ${machine.name}. Add a project to browse its forge.")
            LazyColumn {
                items(projects.sortedByDescending { it.id == nav.last }) { choice ->
                    ForgeButton(
                        choice.name + if (choice.id == nav.last) " · Last opened" else "",
                        "forge-project-${choice.id}",
                        online && '\u0000' !in checkNotNull(choice.id),
                    ) {
                        nav.open(checkNotNull(choice.id))
                    }
                }
            }
            return@Column
        }
        val view by key(store) { store.state.collectAsState() }
        if (view.retired || !store.current()) {
            LaunchedEffect(store) {
                if (nav.store === store) {
                    project = null
                    nav.close()
                }
            }
            return@Column
        }
        SideEffect {
            project = store.project
            selected = view.item
            tab = view.tab.name
        }
        val enabled = online && Part.ACCOUNT !in view.busy && view.login != null
        Row(Modifier.fillMaxWidth()) {
            val name = projects.find { it.id == store.project }?.name.orEmpty()
            Box(Modifier.weight(1f)) {
                ForgeButton("$name · ${view.login.orEmpty()}", "forge-choose") {
                    store.leaving {
                        project = null
                        nav.close()
                    }
                }
            }
            Action(
                "Refresh",
                "forge-refresh",
                online && Part.ACCOUNT !in view.busy,
                onClick = store::refresh,
            )
        }
        ForgeStatus(store, view, Part.ACCOUNT, online)
        ForgeActions(store, view) { active() && nav.store === store }
        val positions = retain(store, view.item, view.tab) { mutableMapOf<String, LazyListState>() }
        val folded = retain(store, view.item, view.version) { mutableStateMapOf<String, Boolean>() }
        val diffPosition = retain(store, view.selection.path) { LazyListState() }
        if (view.form != null) return@Column
        val list: @Composable () -> Unit = { ForgeList(nav, store, view, enabled) }
        if (view.item == null) list()
        else
            Panes(wide && view.selection.path == null && view.selection.log == null, list) {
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
    }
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
        Action("Try again", "retry-$part", enabled) { store.retry(part) }
    }
}

@Composable
private fun ForgeList(nav: ForgeNavigation, store: ForgeStore, view: Browser, enabled: Boolean) {
    val tab = view.tab
    val list = view.list
    val page = list.page
    var filters by remember(store, tab) { mutableStateOf(false) }
    val position = nav.position(tab, list.scrollRevision)
    val fallback = remember { FocusRequester() }
    val target = nav.focus
    val rows = page?.items.orEmpty()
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
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            for (value in ForgeTab.entries) {
                TextButton(
                    onClick = { store.select(value) },
                    enabled = enabled,
                    modifier =
                        Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("forge-$value")
                            .semantics { selected = value == tab },
                ) {
                    Text(
                        when (value) {
                            ForgeTab.PULLS -> "Pull requests"
                            ForgeTab.ISSUES -> "Issues"
                            ForgeTab.RUNS -> "Runs"
                        }
                    )
                }
            }
        }
        if (tab != ForgeTab.RUNS) {
            val query = list.filter.query.orEmpty()
            OutlinedTextField(
                query,
                { store.search(it) },
                Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("forge-search").semantics {
                    contentDescription = "Search"
                },
                enabled = enabled,
                singleLine = true,
                label = { Text("Search") },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions =
                    KeyboardActions(
                        onSearch = {
                            store.search(store.state.value.list.filter.query.orEmpty(), true)
                        }
                    ),
            )
        }
        Action("Filters", "forge-filters", enabled) {
            filters = true
            store.choices()
        }
        if (filters) ForgeFilters(store, view, enabled) { filters = false }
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
                    Column(
                        Modifier.fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .focusRequester(rowFocus)
                            .focusable()
                            .testTag("forge-row-${row.key}")
                            .clickable(enabled = enabled) { store.open(row.key) }
                            .semantics { contentDescription = revealHidden(description).text }
                            .padding(10.dp)
                    ) {
                        Revealed(description)
                        HorizontalDivider()
                    }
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
                                enabled && Part.LIST !in view.busy,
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
