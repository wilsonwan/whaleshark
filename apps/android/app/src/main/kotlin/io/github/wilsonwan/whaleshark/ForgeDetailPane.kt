package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import java.net.URI

internal fun githubLink(value: String?): String? {
    if (value == null || value.codePointCount(0, value.length) > 2000 || '\\' in value) return null
    if (
        value.codePoints().anyMatch {
            Character.isISOControl(it) ||
                Character.isWhitespace(it) ||
                Character.isSpaceChar(it) ||
                Character.getType(it) == Character.FORMAT.toInt()
        }
    )
        return null
    val uri = runCatching { URI(value) }.getOrNull() ?: return null
    return value.takeIf {
        uri.scheme.equals("https", true) &&
            !uri.host.isNullOrEmpty() &&
            uri.rawUserInfo == null &&
            uri.port <= 65535
    }
}

@Composable
internal fun GitHub(url: String?, tag: String = "forge-url") {
    val link = githubLink(url) ?: return
    var show by remember(link) { mutableStateOf(false) }
    Action("Open on GitHub", tag) { show = true }
    if (show) LinkDialog(link) { show = false }
}

@Composable
private fun Related(label: String, issue: ForgeRelated, store: ForgeStore, enabled: Boolean) {
    ForgeButton(
        "$label #${issue.number} ${issue.title} · ${issue.state}",
        "related-${issue.number}",
        enabled,
    ) {
        store.open(issue.number.toString())
    }
}

@Composable
internal fun ForgeDetailPane(
    machine: MachineSessions,
    store: ForgeStore,
    view: Browser,
    enabled: Boolean,
    proposal: IssueProposal,
    positions: MutableMap<String, LazyListState>,
    folded: MutableMap<String, Boolean>,
    diffPosition: LazyListState,
    linked: (String) -> Unit,
) {
    val detail = view.detail
    val selection = view.selection
    val pull = selection.pull
    val run = selection.run
    if (pull != null && selection.runId == null && !view.stale)
        LaunchedEffect(store, pull, view.version, view.visit) { store.lookupLinked(view) }
    val row =
        when {
            view.tab == ForgeTab.ISSUES -> detail
            selection.runId != null -> run?.summary ?: view.row as? ForgeRun
            else -> pull?.summary ?: view.row
        }
    val cache =
        remember(store, view.repository, view.item, view.version, view.expanded?.id) {
            MarkdownCache()
        }
    val focus = remember { FocusRequester() }
    val position =
        positions.getOrPut(if (selection.runId != null) "run" else selection.section.name) {
            LazyListState()
        }
    val interactive =
        enabled &&
            Part.DETAIL !in view.busy &&
            Part.RUN !in view.busy &&
            Part.DETAIL !in view.errors &&
            Part.RUN !in view.errors
    fun source(id: String, version: Long, text: String) =
        MarkdownSource(
            "${store.project.length}:${store.project}/${view.item}/$id",
            listOf(id to version),
            text,
            false,
            reveal = true,
        )
    @Composable
    fun Comment(original: ForgeComment) {
        val expanded = view.expanded?.takeIf { it.id == original.id }
        val note = expanded ?: original
        Column(Modifier.fillMaxWidth().testTag("comment-${note.id}")) {
            HorizontalDivider()
            Revealed("${note.author?.login ?: "ghost"} · ${forgeDate(note.createdAt)}")
            if (note.fromApp == true) Text("Sent from Whaleshark")
            Markdown(
                source(
                    "comment/${note.id}/${expanded!=null}",
                    note.updatedAt,
                    note.body,
                ),
                cache,
            ) {}
            if (note.cut) {
                Text("Comment shortened")
                if (expanded == null)
                    Action(
                        "Show the whole comment",
                        "expand-${note.id}",
                        enabled = interactive && Part.EXPAND !in view.busy,
                    ) {
                        store.expand(note.id)
                    }
            }
        }
    }
    @Composable
    fun ThreadCard(thread: ForgeThread) {
        val open = folded[thread.id] ?: !thread.resolved
        val name = buildString {
            append(thread.path + " · " + thread.side)
            thread.line?.let { end ->
                append(" line ")
                thread.startLine?.let { append("$it–") }
                append(end)
            }
            if (thread.outdated) append(" · Outdated")
            append(if (thread.resolved) " · Resolved" else " · Unresolved")
        }
        Column {
            ForgeButton(name + " · " + if (open) "Fold" else "Show", "thread-${thread.id}") {
                folded[thread.id] = !open
            }
            if (open) {
                val pending by store.work.pending.collectAsState()
                val here = store.place(view)
                for (action in
                    listOf(
                        ForgeOperation.REPLY,
                        ForgeOperation.RESOLVE,
                        ForgeOperation.UNRESOLVE,
                    )) if (selection.pull?.offers(action, thread.id) == true) {
                    val focusReply = remember(thread.id, action) { FocusRequester() }
                    val enabledAction =
                        here != null && store.ready(view) && pending.none { it.conflicts(here) }
                    Box(
                        Modifier.focusRequester(focusReply).focusProperties {
                            canFocus = enabledAction
                        }
                    ) {
                        Action(
                            action.label,
                            "write-$action-${thread.id}",
                            enabled = enabledAction,
                        ) {
                            store.begin(action, view, thread = thread.id)
                        }
                    }
                    if (action == ForgeOperation.REPLY && view.restoreThread == thread.id)
                        LaunchedEffect(view.visit) {
                            withFrameNanos {}
                            if (enabledAction && store.state.value.visit == view.visit)
                                focusReply.requestFocus()
                            store.restoredThread()
                        }
                }
                for (note in thread.comments) Comment(note)
                if (thread.commentsMore) Text("More comments on GitHub")
            }
        }
    }
    if (selection.log != null) {
        Column(Modifier.fillMaxSize()) {
            ForgeStatus(store, view, Part.RUN, enabled)
            ForgeStatus(store, view, Part.DETAIL, enabled)
            LogPane(store, view, interactive)
        }
        return
    }
    if (selection.path != null) {
        Column(Modifier.fillMaxSize()) {
            ForgeStatus(store, view, Part.DETAIL, enabled)
            DiffPane(store, view, interactive, diffPosition) { ThreadCard(it) }
        }
        return
    }
    PullToRefreshBox(
        Part.DETAIL in view.busy,
        { if (enabled) store.refresh() },
        Modifier.fillMaxSize(),
    ) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("forge-detail"),
            state = position,
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                ForgeStatus(store, view, Part.DETAIL, enabled)
                ForgeStatus(store, view, Part.RUN, enabled)
                view.wrongKind?.let {
                    Action(
                        if (it == ForgeTab.PULLS) "Open pull request" else "Open issue",
                        "forge-kind",
                        enabled = enabled,
                        onClick = store::switchKind,
                    )
                }
                if (
                    row != null && (!interactive || (pull == null && run == null && detail == null))
                )
                    Text("Showing previous data")
                if (
                    view.tab != ForgeTab.ISSUES &&
                        view.list.page?.incomplete == false &&
                        view.row == null &&
                        Part.LIST !in view.busy &&
                        Part.LIST !in view.errors
                )
                    Text("This item is no longer in the list.")
                if (row != null) {
                    Text(
                        revealHidden(row.description().forgePlain()),
                        Modifier.testTag("forge-title")
                            .focusRequester(focus)
                            .focusable()
                            .semantics { heading() },
                        inlineContent = marks,
                    )
                    LaunchedEffect(row.key) {
                        if (
                            view.restoreThread == null &&
                                store.state.value.version == view.version &&
                                store.state.value.item == row.key &&
                                position.firstVisibleItemIndex == 0 &&
                                position.firstVisibleItemScrollOffset == 0
                        )
                            focus.requestFocus()
                    }
                    if (view.staleSummary != null && pull == null && run == null)
                        Text("Showing the previous summary. The refreshed list is incomplete.")
                    if (row is ForgePull && pull != null && selection.runId == null)
                        PullWatchRows(machine, store, view, row, interactive)
                    GitHub(row.url)
                    if (row is ForgePull)
                        row.sessions.forEachIndexed { index, id ->
                            Action(
                                "Linked to a session ${index+1}",
                                if (index == 0) "forge-linked" else "forge-linked-$index",
                                enabled = enabled,
                            ) {
                                linked(id)
                            }
                        }
                }
            }
            if (run != null) runItems(store, view, run, interactive)
            if (pull != null && selection.runId == null) {
                item {
                    val pr = pull.summary
                    Revealed("Created ${forgeDate(pr.createdAt)} · ${pr.headCommit}")
                    pr.milestone?.let { Revealed("Milestone ${it.title}".forgePlain()) }
                    Revealed(
                        "Requested reviewers " +
                            pull.requestedReviewers.joinToString { it.login }.ifEmpty { "none" }
                    )
                    Text("Automatic merging " + if (pr.autoMerge) "on" else "off")
                    Action(
                        "Start session",
                        "forge-start",
                        enabled = interactive && Part.START !in view.busy,
                    ) {
                        store.leaving { proposal.prepare() }
                    }
                    ForgeStatus(store, view, Part.START, enabled)
                    proposal.warning?.let { Revealed(it) }
                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                        for (tab in PullTab.entries) TextButton(
                            onClick = { store.section(tab) },
                            enabled = interactive,
                            modifier =
                                Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("pull-$tab")
                                    .semantics {
                                        role = Role.Tab
                                        selected = selection.section == tab
                                    },
                        ) {
                            Text(tab.name)
                        }
                    }
                }
                when (selection.section) {
                    PullTab.Conversation -> {
                        item {
                            Markdown(source("body", pull.summary.updatedAt, pull.body), cache) {}
                            if (pull.cut) Text("Description shortened")
                            ForgeStatus(store, view, Part.EXPAND, enabled)
                        }
                        items(pull.reviews) {
                            Revealed(
                                "${it.author?.login?:"ghost"} · ${it.state} · ${forgeDate(it.submittedAt)}"
                            )
                        }
                        item {
                            Text("Review threads")
                            if (pull.threadsMore) Text("More threads on GitHub")
                        }
                        items(pull.threads.sortedBy { it.resolved }) { ThreadCard(it) }
                        item { Text("Conversation comments") }
                    }
                    PullTab.Commits -> commitItems(pull)
                    PullTab.Checks -> checkItems(store, pull, interactive)
                    PullTab.Files -> fileItems(store, view, interactive)
                }
            }
            if (detail != null) {
                item {
                    Revealed(
                        "Created ${forgeDate(detail.createdAt)} ${detail.stateReason.orEmpty()}"
                    )
                    Action(
                        "Start session",
                        "forge-start",
                        enabled = enabled && Part.DETAIL !in view.busy && Part.START !in view.busy,
                    ) {
                        store.leaving { proposal.prepare() }
                    }
                    ForgeStatus(store, view, Part.START, enabled)
                    proposal.warning?.let { Revealed(it) }
                    detail.parent?.let { Related("Parent", it, store, enabled) }
                    Markdown(source("body", detail.updatedAt, detail.body), cache) {}
                    if (detail.cut) Text("Description shortened")
                    for (child in detail.subIssueItems) Related("Sub-issue", child, store, enabled)
                    if (detail.subIssuesMore) Text("More sub-issues on GitHub")
                    ForgeStatus(store, view, Part.EXPAND, enabled)
                }
            }
            val comments = view.commentPage
            if (
                comments != null &&
                    selection.section == PullTab.Conversation &&
                    selection.runId == null
            ) {
                items(comments.items) { original ->
                    Comment(original)
                }
                item {
                    ForgeStatus(store, view, Part.COMMENTS, enabled)
                    if (view.moreComments)
                        Action(
                            "Load more",
                            "more-comments",
                            enabled = enabled && Part.COMMENTS !in view.busy,
                            onClick = store::comments,
                        )
                    else if (comments.next != null || view.overflow)
                        Text("Showing the first 200 comments.")
                }
            }
        }
    }
    proposal.replace?.let {
        Confirm(
            "Replace the message you were writing in New session?",
            "Replace",
            proposal::cancel,
            it,
        )
    }
}
