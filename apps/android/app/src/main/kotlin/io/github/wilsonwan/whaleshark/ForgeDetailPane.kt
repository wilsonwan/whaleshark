package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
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
    archived: Boolean,
    proposal: IssueProposal,
    positions: MutableMap<String, LazyListState>,
    folded: MutableMap<String, Boolean>,
    viewed: MutableMap<LookKey, FileLook>,
    diffPosition: LazyListState,
    linked: (String) -> Unit,
) {
    val detail = view.detail
    val selection = view.selection
    val pull = selection.pull
    val run = selection.run
    if (pull != null && selection.runId == null && !view.stale)
        LaunchedEffect(store, pull, view.version, view.visit) { store.lookupLinked(view) }
    val row = view.shown()
    val cache =
        remember(store, view.repository, view.item, view.version, view.expanded?.id) {
            MarkdownCache()
        }
    val focus = remember { FocusRequester() }
    val position =
        positions.getOrPut(if (selection.runId != null) "run" else selection.section.name) {
            LazyListState()
        }
    val pullMode = pull != null && selection.runId == null
    val stack by store.stackDialog.collectAsState()
    val stackFocus = remember { FocusRequester() }
    var returnToStack by remember { mutableStateOf(false) }
    stack?.let { dialog ->
        StackSheet(store, dialog) {
            returnToStack = dialog is StackDialog.Confirm || dialog is StackDialog.Loading
            store.dismissStack()
        }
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
    val now = remember(view.version, view.visit) { System.currentTimeMillis() }
    @Composable
    fun DiscussionText(id: String, version: Long, text: String) {
        val end =
            remember(text) {
                var lines = 0
                val sixth = text.indexOfFirst { it == '\n' && ++lines == 6 }
                val limit = if (sixth < 0) text.length else sixth
                if (text.codePointCount(0, limit) > 400) text.offsetByCodePoints(0, 400) else limit
            }
        val open = folded[id] == true
        val short = end < text.length && !open
        Column(Modifier.padding(start = 30.dp)) {
            Markdown(
                source("$id/$short", version, if (short) text.take(end) + "…" else text),
                cache,
            ) {}
            if (end < text.length)
                Action(
                    if (open) "Show less" else "Show more",
                    "fold-$id",
                    Modifier.foldable(open) { folded[id] = !open },
                ) {
                    folded[id] = !open
                }
        }
    }
    @Composable
    fun Comment(original: ForgeComment, inThread: Boolean = false) {
        val expanded = view.expanded?.takeIf { it.id == original.id }
        val note = expanded ?: original
        Column(
            Modifier.fillMaxWidth()
                .then(
                    if (inThread) Modifier.padding(horizontal = 15.dp, vertical = 6.dp)
                    else
                        Modifier.bleed(4.dp)
                            .clip(RoundedCornerShape(20.dp))
                            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                            .padding(horizontal = 15.dp, vertical = 12.dp)
                )
                .testTag("comment-${note.id}"),
            Arrangement.spacedBy(6.dp),
        ) {
            PersonLine(
                note.author?.login ?: "ghost",
                note.createdAt,
                now,
                "Sent from Whaleshark".takeIf { note.fromApp == true },
            )
            DiscussionText("comment/${note.id}/${expanded != null}", note.updatedAt, note.body)
            if (note.cut) {
                Text("Comment shortened", Modifier.padding(start = 30.dp))
                if (expanded == null)
                    Action(
                        "Show the whole comment",
                        "expand-${note.id}",
                        Modifier.padding(start = 30.dp),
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
        val where = buildString {
            thread.line?.let { end ->
                append("line ")
                thread.startLine?.let { append("$it–") }
                append(end)
            }
            if (thread.side == "old") append(if (isEmpty()) "old side" else " · old side")
            if (thread.outdated) append(if (isEmpty()) "Outdated" else " · Outdated")
        }
        val state =
            if (thread.resolved)
                ForgeState(LineIcons.circleCheck, "Resolved", ColorTokens.statusDone)
            else ForgeState(LineIcons.messagesSquare, "Open", ColorTokens.statusApprBadgeFg)
        ForgeCard(Modifier.bleed(4.dp)) {
            ThreadHeading(
                thread.path,
                where,
                state,
                Modifier.testTag("thread-${thread.id}"),
                if (open) "Fold" else "Show",
            ) {
                folded[thread.id] = !open
            }
            if (open) {
                for (note in thread.comments) Comment(note, inThread = true)
                if (thread.commentsMore)
                    Text(
                        "More comments on GitHub",
                        Modifier.padding(horizontal = 15.dp, vertical = 4.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 13.sp,
                    )
                val pending by store.work.pending.collectAsState()
                val here = store.place(view)
                val offered =
                    listOf(
                            ForgeOperation.REPLY,
                            ForgeOperation.RESOLVE,
                            ForgeOperation.UNRESOLVE,
                        )
                        .filter { selection.pull?.offers(it, thread.id) == true }
                if (offered.isNotEmpty())
                    Row(
                        Modifier.padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 12.dp),
                        Arrangement.spacedBy(8.dp),
                    ) {
                        for (action in offered) {
                            val focusReply = remember(thread.id, action) { FocusRequester() }
                            val enabledAction =
                                here != null &&
                                    store.ready(view) &&
                                    pending.none { it.conflicts(here) }
                            Box(
                                Modifier.weight(1f).focusRequester(focusReply).focusProperties {
                                    canFocus = enabledAction
                                }
                            ) {
                                Action(
                                    action.label,
                                    "write-$action-${thread.id}",
                                    Modifier.fillMaxWidth(),
                                    enabled = enabledAction,
                                    look = Look.TONAL,
                                    icon =
                                        if (action == ForgeOperation.RESOLVE) LineIcons.check
                                        else null,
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
                    }
            }
        }
    }
    if (selection.log != null) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.padding(horizontal = pageEdge)) {
                ForgeStatus(store, view, Part.RUN, enabled)
                ForgeStatus(store, view, Part.DETAIL, enabled)
            }
            LogPane(store, view, interactive)
        }
        return
    }
    if (selection.path != null) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.padding(horizontal = pageEdge)) {
                ForgeStatus(store, view, Part.DETAIL, enabled)
            }
            DiffPane(store, view, interactive, diffPosition, viewed) { ThreadCard(it) }
        }
        return
    }
    PullToRefreshBox(
        Part.DETAIL in view.busy,
        { if (enabled) store.refresh() },
        Modifier.fillMaxSize(),
    ) {
        val time = rememberTimeWords()
        LazyColumn(
            Modifier.fillMaxSize().testTag("forge-detail"),
            state = position,
            contentPadding = PaddingValues(horizontal = pageEdge, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                ForgeStatus(store, view, Part.DETAIL, enabled)
                ForgeStatus(store, view, Part.RUN, enabled)
                view.wrongKind?.let {
                    Action(
                        if (it == ForgeTab.PULLS) "Open PR" else "Open issue",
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
                    !machine.links.visiting &&
                        !selection.outsideList &&
                        view.tab != ForgeTab.ISSUES &&
                        view.list.page?.incomplete == false &&
                        view.row == null &&
                        Part.LIST !in view.busy &&
                        Part.LIST !in view.errors
                )
                    Text("This item is no longer in the list.")
                if (row != null) {
                    val description = row.description(time).forgePlain()
                    val titleModifier =
                        Modifier.testTag("forge-title").focusRequester(focus).focusable().semantics(
                            mergeDescendants = true
                        ) {
                            contentDescription = revealHidden(description).text
                            heading()
                        }
                    if (pullMode && row is ForgePull)
                        PullHeader(
                            row,
                            row.pullState(pull.asks(view.login), pull.waitingFor() != null),
                            remember(row) { System.currentTimeMillis() },
                            titleModifier.bleed(20.dp),
                        )
                    else
                        ForgeHeader(
                            row,
                            remember(row) { System.currentTimeMillis() },
                            titleModifier.padding(bottom = 4.dp),
                        )
                    if (pull != null && pullMode && pull.chain.isNotEmpty())
                        Column {
                            for (layer in pull.chain) {
                                val here = layer.number == pull.summary.number
                                val label = "#${layer.number} ${layer.title} · ${layer.state}"
                                Text(
                                    forgeLine(if (here) "$label · Here" else label),
                                    Modifier.fillMaxWidth()
                                        .testTag("chain-${layer.number}")
                                        .clickable(enabled = interactive && !here) {
                                            store.open(layer.number.toString())
                                        }
                                        .padding(vertical = 8.dp),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = MaterialTheme.typography.bodySmall,
                                    inlineContent = marks,
                                )
                            }
                            if (store.offersStack(pull)) {
                                Action(
                                    "Merge stack",
                                    "merge-stack",
                                    Modifier.focusRequester(stackFocus),
                                    enabled = interactive && store.ready() && stack == null,
                                    onClick = store::previewStack,
                                )
                                LaunchedEffect(stack, returnToStack) {
                                    if (stack == null && returnToStack) {
                                        returnToStack = false
                                        stackFocus.requestFocus()
                                    }
                                }
                            }
                        }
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
                    if (row is ForgePull && !pullMode)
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
                stickyHeader(key = "pull-tabs", contentType = "tabs") {
                    PullTabs(
                        selection.section,
                        pull.reviews.size + pull.threads.size + pull.summary.comments.toInt(),
                        pull.summary.changedFiles,
                        interactive,
                        Modifier.bleed(20.dp),
                    ) {
                        store.section(it)
                    }
                }
                item(contentType = "status") {
                    ForgeStatus(store, view, Part.START, enabled)
                    proposal.warning?.let { Revealed(it) }
                }
                when (selection.section) {
                    PullTab.Overview ->
                        overviewItems(store, view, pull, interactive, folded, !archived) { lead ->
                            if (enabled && Part.START !in view.busy)
                                store.leaving { proposal.prepare(lead) }
                        }
                    PullTab.Activity -> {
                        val entries =
                            activityEntries(pull, view.commentPage?.items.orEmpty(), view.login)
                        if (entries.isEmpty())
                            item(contentType = "quiet") { ForgeQuiet("Nothing has happened yet.") }
                        items(entries, contentType = { it::class }) { entry ->
                            when (entry) {
                                is ActivityEntry.Pushed ->
                                    QuietLine(
                                        LineIcons.circleDot,
                                        entry.login,
                                        if (entry.count == 1) "added a commit"
                                        else "added ${entry.count} commits",
                                        entry.at,
                                        now,
                                        entry.key,
                                    )
                                is ActivityEntry.Reviewed -> {
                                    QuietLine(
                                        if (entry.review.state == "approved") LineIcons.circleCheck
                                        else LineIcons.messagesSquare,
                                        entry.login,
                                        entry.words(),
                                        entry.at,
                                        now,
                                        entry.key,
                                    )
                                    val text = entry.review.body
                                    if (!text.isNullOrBlank())
                                        DiscussionText(entry.key, entry.at, text)
                                    if (entry.review.cut || text == null)
                                        Text(
                                            if (entry.review.cut) "Review shortened on the server"
                                            else "Review text unavailable",
                                            Modifier.padding(start = 30.dp),
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            fontSize = 13.sp,
                                        )
                                }
                                is ActivityEntry.Said -> Comment(entry.comment)
                                is ActivityEntry.Discussed -> ThreadCard(entry.thread)
                                is ActivityEntry.Asked ->
                                    QuietLine(
                                        if (entry.you) LineIcons.needsYou else LineIcons.circle,
                                        null,
                                        entry.words(),
                                        null,
                                        now,
                                        entry.key,
                                    )
                            }
                        }
                        if (pull.threadsMore)
                            item(contentType = "quiet") { ForgeQuiet("More threads on GitHub") }
                    }
                    PullTab.Files -> {
                        fileItems(store, view, interactive, viewed)
                        commitItems(pull, now)
                    }
                }
                if (selection.section == PullTab.Overview) {
                    val pr = pull.summary
                    if (pr.sessions.isNotEmpty())
                        item(contentType = "linked") {
                            ForgeCard(Modifier.bleed(4.dp)) {
                                SessionLines(machine, pr.sessions, enabled, linked)
                                if (row is ForgePull)
                                    PullWatchRows(
                                        machine,
                                        store,
                                        view,
                                        row,
                                        interactive,
                                        card = true,
                                    )
                            }
                        }
                    item(contentType = "body") {
                        Markdown(source("body", pr.updatedAt, pull.body), cache) {}
                        if (pull.cut) Text("Description shortened")
                        ForgeStatus(store, view, Part.EXPAND, enabled)
                    }
                }
            }
            if (detail != null) {
                item {
                    ForgeStatus(store, view, Part.START, enabled)
                    proposal.warning?.let { Revealed(it) }
                    detail.parent?.let { Related("Parent", it, store, enabled) }
                    Markdown(source("body", detail.updatedAt, detail.body), cache) {}
                    if (detail.cut) Text("Description shortened")
                    for (child in detail.subIssueItems) Related("Sub-issue", child, store, enabled)
                    if (detail.subIssuesMore) Text("More sub-issues on GitHub")
                    ForgeStatus(store, view, Part.EXPAND, enabled)
                }
                if (detail.startedSessions.isNotEmpty())
                    item(contentType = "linked") {
                        ForgeCard(Modifier.bleed(4.dp)) {
                            SessionLines(machine, detail.startedSessions, enabled, linked)
                        }
                    }
            }
            val comments = view.commentPage
            if (
                comments != null &&
                    (pull == null || selection.section == PullTab.Activity) &&
                    selection.runId == null
            ) {
                if (pull == null)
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
            val waiting =
                pull?.requestedReviewers.orEmpty().map { it.login } +
                    pull?.requestedTeams.orEmpty().map { "${view.repository?.owner}/${it.slug}" }
            val facts =
                when {
                    selection.runId != null -> null
                    pull != null && selection.section == PullTab.Overview ->
                        pull.summary.let { pr ->
                            listOfNotNull(
                                "Created" to time.dated(pr.createdAt),
                                "Updated" to time.dated(pr.updatedAt),
                                "Head" to
                                    pr.headCommit.take(7) +
                                        if (pr.fromFork) " · from a fork" else "",
                                pr.labels
                                    .takeIf { it.isNotEmpty() }
                                    ?.let { "Labels" to it.joinToString { l -> l.name } },
                                pr.milestone?.let { "Milestone" to it.title },
                                if (!pull.offers(ForgeOperation.ASK))
                                    "Reviewers" to
                                        waiting.joinToString().ifEmpty { "None requested" }
                                else null,
                                "Assignees" to
                                    pr.assignees.joinToString { it.login }.ifEmpty { "None" },
                            )
                        }
                    detail != null ->
                        listOfNotNull(
                            "Created" to time.dated(detail.createdAt),
                            detail.stateReason?.let { "Reason" to it },
                            detail.milestone?.let { "Milestone" to it.title },
                            "Assignees" to
                                detail.assignees.joinToString { it.login }.ifEmpty { "None" },
                        )
                    else -> null
                }
            if (facts != null)
                item {
                    ForgeHeading("Details")
                    ForgeFacts(facts)
                    if (
                        pull != null &&
                            selection.section == PullTab.Overview &&
                            pull.offers(ForgeOperation.ASK)
                    ) {
                        val ready = interactive && forgeReady(store, view)
                        ForgeHeading("Reviewers")
                        val reviewed =
                            pull.reviews
                                .mapNotNull { it.author?.login }
                                .distinct()
                                .filter { pull.available(it) }
                        for (name in waiting + reviewed) {
                            val action =
                                if (name in waiting) ForgeOperation.WITHDRAW
                                else ForgeOperation.AGAIN
                            ReviewerRow(name) {
                                ForgeButton(action.label, "reviewer-$name", ready) {
                                    store.begin(action, view, reviewer = name)
                                }
                            }
                        }
                        ForgeButton(ForgeOperation.ASK.label, "write-ASK", ready) {
                            store.begin(ForgeOperation.ASK, view)
                        }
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

@Composable
private fun SessionLines(
    machine: MachineSessions,
    ids: List<String>,
    enabled: Boolean,
    linked: (String) -> Unit,
) {
    val directory by machine.link.directory.snapshot.collectAsState()
    ids.forEachIndexed { index, id ->
        val session = directory.session(id)?.let(directory::sessionRow)
        val status = session?.session?.status()
        CardLine(
            PullStatusLine(
                ForgeState(LineIcons.messagesSquare, "", status?.color),
                session?.title ?: "A session on ${machine.name}",
                listOfNotNull(machine.name, status?.words).joinToString(" · "),
            ),
            if (index == 0) "forge-linked" else "forge-linked-$index",
            divided = index > 0,
        ) {
            if (enabled) linked(id)
        }
    }
}

/** The pull request, issue or run the page shows, from its details or else from the list. */
internal fun Browser.shown(): ForgeRow? =
    when {
        tab == ForgeTab.ISSUES -> detail
        selection.runId != null -> selection.run?.summary ?: row as? ForgeRun
        else -> selection.pull?.summary ?: row
    }
