package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.GitRepository
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive

private fun GitRepository.title(): String {
    val files = entries.size + unlisted
    return when {
        files == 0L || !complete -> "Changes"
        files == 1L -> "1 file changed"
        else -> "$files files changed"
    }
}

/** [close] can bring a request along. */
@Composable
internal fun ChangesPage(
    machine: MachineSessions,
    changes: SessionChanges,
    session: String,
    links: HeaderAction?,
    openLinks: (() -> Unit)?,
    close: (request: String?) -> Unit,
) {
    val list = rememberLazyListState()
    val commits = rememberLazyListState()
    var jumping by remember(changes, changes.reads) { mutableStateOf(false) }
    val comments = changes.comments
    val history = changes.history
    val selected = changes.selected
    val back = {
        when {
            comments.selection != null -> comments.clearSelection()
            changes.fromAnswer -> close(null)
            changes.requestedTurn != null -> changes.reviewTurn(choose = true)
            selected != null -> changes.browse()
            history -> changes.leaveHistory()
            else -> close(null)
        }
    }
    BackHandler(history || comments.selection != null, onBack = back)
    val turn = changes.review?.selected
    LaunchedEffect(selected, changes.againstBase, changes.comparison, turn) {
        if (selected != null || changes.againstBase || turn != null) list.scrollToItem(0)
    }
    LaunchedEffect(changes.comparison) { commits.scrollToItem(0) }
    if (jumping) JumpToFile(changes, list) { jumping = false }
    DisposableEffect(changes, list) {
        changes.place = {
            ReviewPlace(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        }
        onDispose { changes.place = { ReviewPlace() } }
    }
    val readAll = changes.total != null
    LaunchedEffect(changes, readAll) {
        val place = changes.returning ?: return@LaunchedEffect
        if (!readAll) return@LaunchedEffect
        withFrameNanos {}
        list.scrollToItem(place.row, place.above)
        changes.returning = null
    }
    LaunchedEffect(changes, list) {
        snapshotFlow { list.isScrollInProgress }.first { it }
        changes.returning = null
    }
    val page = rememberCoroutineScope()
    val done = { if (page.isActive) close(null) }
    ForgetsRemoved(comments)
    Page(
        turnTitle(changes)
            ?: selected?.id?.take(8)
            ?: when {
                changes.againstBase -> "Against base branch"
                history -> "Commits"
                else -> changes.status?.repository?.title() ?: "Changes"
            },
        back,
        Modifier.testTag("changes-page"),
        menu =
            reviewMenu(changes, list, done) +
                comparisonMenu(changes) +
                if (history) emptyList() else gitMenu(machine, changes),
        actions =
            buildList {
                if (changes.entries.isNotEmpty())
                    add(
                        HeaderAction("jump-to-file") { shape ->
                            RoundAction(
                                LineIcons.file,
                                "Jump to file",
                                "jump-to-file",
                                shape = shape,
                            ) {
                                jumping = true
                            }
                        }
                    )
                if (links != null) add(links)
            },
        detail = {
            val total = changes.total
            if (total?.said() != null) ChangedLines(total)
            else
                Text(
                    fileLabel(session.prefixPoints(100)),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                )
        },
        bottom =
            if (
                history &&
                    selected == null &&
                    (!changes.reviewingTurn || changes.commitFiles == null) &&
                    !comments.unsaved &&
                    comments.open == null
            )
                null
            else
                ({ room ->
                    Column {
                        ReviewPanel(comments, room, done, changes::matches)
                        if (
                            !history &&
                                comments.waiting.isEmpty() &&
                                comments.selection == null &&
                                comments.open == null
                        )
                            GitPanel(machine, changes, room, openLinks, close)
                    }
                }),
    ) {
        if (history && selected == null && changes.offersReview) ReviewBase(machine, changes)
        when {
            changes.reviewingTurn -> TurnList(changes, list)
            history -> CommitList(changes, commits, list)
            else -> ChangesList(machine, changes, list)
        }
    }
}

private fun turnTitle(changes: SessionChanges): String? {
    if (!changes.reviewingTurn) return null
    if (changes.choosingTurn) return "Choose turn"
    if (changes.requestedTurn == null) return "Last turn"
    val turn = changes.review?.selected ?: changes.requestedTurn
    val selected = changes.review?.turns?.find { it.turn == turn }
    return if (selected == null) "Changes" else "Turn ${selected.number}"
}

@Composable
private fun ColumnScope.TurnList(changes: SessionChanges, list: LazyListState) {
    val saved = changes.review
    val time = rememberTimeWords()
    LazyColumn(
        Modifier.weight(1f).fillMaxWidth(),
        if (changes.choosingTurn) rememberLazyListState() else list,
        contentPadding = PaddingValues(top = cornerRoom()),
    ) {
        if (changes.readingHistory) item { Caption("Loading…") }
        changes.historyFailure?.let { why ->
            item { FailureLine(why, "turn-retry") { changes.retryHistory() } }
        }
        if (saved == null) return@LazyColumn
        if (changes.choosingTurn && saved.turns.isNotEmpty()) {
            items(saved.turns, key = { it.turn }) { turn ->
                Text(
                    "Turn ${turn.number} · ${time.dated(turn.at)}",
                    Modifier.fillMaxWidth()
                        .heightIn(min = touchTarget)
                        .testTag("turn-${turn.turn}")
                        .clickable { changes.reviewTurn(turn.turn) }
                        .padding(horizontal = reviewSide, vertical = 12.dp),
                )
            }
        } else if (saved.state == "pending") {
            item { Caption("Recording the files for this turn…") }
        } else if (saved.state == "unavailable") {
            item { Caption("This comparison was not saved or is no longer available.") }
            val edits = changes.reported
            if (edits.isNotEmpty()) {
                item { Caption("Reported edits only (incomplete)") }
                items(edits) { item -> item.edit?.let { ConversationDiff(it) } }
            }
        } else {
            if (saved.incomplete == true)
                item {
                    Caption(
                        "Incomplete comparison. Some incoming changes could not be separated from local work."
                    )
                }
            else if (saved.files.isEmpty()) item { Caption("No files changed during this turn.") }
            if (saved.files.any { it.uncertain })
                item {
                    Caption(
                        "Someone else may have changed files marked uncertain during this turn."
                    )
                }
            if (saved.more) item { Caption("More files changed than are shown.") }
            review(changes, changes.entries, false, list)
        }
    }
}

private fun comparisonMenu(changes: SessionChanges): List<MenuEntry> {
    if (!changes.offersCommits && !changes.offersTurns) return emptyList()
    if (!changes.offersTurns && changes.status?.repository == null) return emptyList()
    return listOfNotNull(
        if (!changes.offersReview || changes.againstBase) null
        else
            MenuEntry("Against base branch", LineIcons.gitBranch, tag = "changes-base") {
                changes.browse(base = true)
            },
        if (changes.offersTurns)
            MenuEntry("Last turn", LineIcons.history, tag = "changes-last") {
                changes.reviewTurn()
            }
        else null,
        if (changes.offersTurns)
            MenuEntry("Choose turn", LineIcons.history, tag = "changes-turns") {
                changes.reviewTurn(choose = true)
            }
        else null,
        if (
            !changes.offersCommits ||
                changes.selected == null &&
                    changes.history &&
                    !changes.againstBase &&
                    !changes.reviewingTurn
        )
            null
        else MenuEntry("Commits", LineIcons.history, tag = "changes-commits") { changes.browse() },
        if (!changes.history) null
        else
            MenuEntry("Not committed", LineIcons.gitBranch, tag = "changes-working") {
                changes.leaveHistory()
            },
    )
}

@Composable
private fun ColumnScope.CommitList(
    changes: SessionChanges,
    commits: LazyListState,
    files: LazyListState,
) {
    val selected = changes.selected
    val page = changes.page
    val time = rememberTimeWords()
    val now = remember(page) { System.currentTimeMillis() }
    LazyColumn(
        Modifier.weight(1f).fillMaxWidth(),
        if (selected == null && !changes.againstBase) commits else files,
        contentPadding = PaddingValues(top = cornerRoom()),
    ) {
        if (selected != null || changes.againstBase) {
            item {
                Column(Modifier.padding(horizontal = reviewSide, vertical = 8.dp)) {
                    val details = changes.details
                    when {
                        details != null -> {
                            Text(details.message)
                            Caption("${details.author} · ${time.dated(details.authoredAt)}")
                        }
                        selected != null -> Caption(fileLabel(selected.subject).text)
                        changes.unborn -> Caption("No commits yet. Showing uncommitted changes.")
                        changes.resolved == "HEAD" ->
                            Caption(
                                "Showing open changes against HEAD. Choose a base branch to compare."
                            )
                        changes.commitFiles != null ->
                            Caption("Includes committed changes, open edits and new files.")
                    }
                }
            }
            review(changes, changes.entries, false, files)
            if (changes.commitFiles?.isEmpty() == true) item { Caption("No changes") }
            else if (changes.commitFiles != null && changes.moreFiles)
                item { Caption("More changes are not listed here.") }
        } else if (page != null) {
            if (page.scope != null)
                item {
                    val label =
                        when {
                            page.scope == "branch" -> "Commits outside ${page.base}"
                            page.base == null && page.commits.isNotEmpty() ->
                                "Recent HEAD history · Choose a base branch to compare."
                            else -> "Recent HEAD history"
                        }
                    Caption(label, Modifier.padding(horizontal = reviewSide))
                }
            items(page.commits) { commit ->
                Column(
                    Modifier.fillMaxWidth()
                        .clickable { changes.browse(commit) }
                        .heightIn(min = touchTarget)
                        .padding(horizontal = reviewSide, vertical = 8.dp)
                ) {
                    Text(
                        fileLabel(commit.subject),
                        inlineContent = marks,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val id = commit.id.take(8)
                    Caption(
                        "$id · ${ago(commit.at, now)}",
                        Modifier.semantics {
                            contentDescription = "$id · ${time.dated(commit.at)}"
                        },
                    )
                }
            }
            if (page.commits.isEmpty())
                item {
                    Caption(
                        if (page.scope == "history") "No commits yet"
                        else if (page.base == null) "This repository names no default branch."
                        else "No commits on this branch",
                        Modifier.padding(horizontal = reviewSide),
                    )
                }
            if (page.more && !changes.readingHistory && changes.historyFailure == null)
                item { Action("Show more", "more-commits") { changes.browse(more = true) } }
        }
        if (changes.readingHistory)
            item { Caption("Loading…", Modifier.padding(horizontal = reviewSide)) }
        changes.historyFailure?.let { why ->
            item { FailureLine(why, "commits-retry") { changes.retryHistory() } }
        }
    }
}

@Composable
private fun reviewMenu(
    changes: SessionChanges,
    list: LazyListState,
    close: () -> Unit,
): List<MenuEntry> {
    if (changes.entries.isEmpty()) return emptyList()
    val folded = changes.allFolded
    return listOfNotNull(
        MenuEntry(
                "Add to message",
                LineIcons.messageSquare,
                enabled = !changes.comments.busy && changes.comments.open == null,
                tag = "comments-add",
            ) {
                changes.comments.addToMessage(close)
            }
            .takeIf { changes.comments.waiting.isNotEmpty() },
        MenuEntry(
            if (folded) "Unfold all" else "Fold all",
            if (folded) LineIcons.chevronDown else LineIcons.chevronRight,
            tag = "fold-all",
        ) {
            changes.foldAll(!folded)
            list.requestScrollToItem(0)
        },
    )
}

@Composable
private fun ColumnScope.ChangesList(
    machine: MachineSessions,
    changes: SessionChanges,
    list: LazyListState,
) {
    val status = changes.status
    val repository = status?.repository
    val directory by machine.link.directory.snapshot.collectAsState()
    val row = directory.entities[EntityKey("session", changes.session)]?.let(directory::sessionRow)
    row?.session?.let {
        RelocateFolder(
            machine,
            it.project,
            if (changes.failure == null) false else null,
            changes::load,
        )
    }
    if (repository != null && repository.root != status.folder) GitNote(INSIDE_REPOSITORY)
    changes.failure?.let {
        Column(Modifier.padding(horizontal = reviewSide).padding(top = cornerRoom())) {
            MessageLine(it)
            Action("Try again", "changes-retry", onClick = changes::load)
        }
    }
    when {
        status == null -> if (changes.loading) Quiet(LineIcons.clock, "Loading changes…")
        status.gitDirectory == true -> {
            Quiet(
                LineIcons.gitBranch,
                "This is Git’s own folder. Choose the folder that contains your project files.",
            )
            Refresh(changes)
        }
        repository == null -> {
            Quiet(LineIcons.gitBranch, "This session's folder is not in a Git repository.") {
                StartGit(machine, FileTarget.Session(changes.session), changes::load)
            }
            Refresh(changes)
        }
        repository.entries.isEmpty() && repository.unlisted == 0L -> {
            Column(Modifier.padding(horizontal = reviewSide).padding(top = cornerRoom())) {
                BranchLine(machine, changes, repository, Modifier.padding(vertical = 8.dp))
                AgentWorking(machine, changes.session)
            }
            Quiet(LineIcons.circleCheck, "No changes")
            LostComments(
                changes.comments,
                changes.comments.waiting.filter { it.place.origin == null },
            )
            Refresh(changes)
        }
        else ->
            PullToRefreshBox(changes.loading, changes::load, Modifier.weight(1f)) {
                val choosing = changes.showsChoice
                LazyColumn(Modifier.fillMaxSize().testTag("changes"), list) {
                    item("top", "top") {
                        Row(
                            Modifier.fillMaxWidth()
                                .padding(end = reviewSide)
                                .padding(top = cornerRoom()),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (choosing) ChooseAll(changes)
                            Column(
                                Modifier.weight(1f)
                                    .padding(start = if (choosing) 0.dp else reviewSide)
                            ) {
                                BranchLine(machine, changes, repository, Modifier)
                                AgentWorking(machine, changes.session)
                            }
                        }
                    }
                    review(changes, repository.entries, choosing, list)
                    if (status.next != null)
                        item("more", "action") {
                            Action(
                                "Show more",
                                "more-changes",
                                Modifier.padding(horizontal = reviewSide),
                                enabled = !changes.loading,
                                onClick = changes::moreChanges,
                            )
                        }
                    else if (
                        repository.truncated || repository.unlisted > 0 || !repository.complete
                    )
                        item("more", "words") {
                            Caption(
                                "More changes are not listed here.",
                                Modifier.padding(horizontal = reviewSide, vertical = 8.dp),
                            )
                        }
                }
            }
    }
}

@Composable
private fun BranchLine(
    machine: MachineSessions,
    changes: SessionChanges,
    repository: GitRepository,
    modifier: Modifier,
) =
    Column(modifier) {
        BranchName(machine, changes, repository.branch)
        repository.upstreamLine()?.let {
            Caption(
                fileLabel(it).text,
                Modifier.testTag("git-upstream").semantics {
                    liveRegion = LiveRegionMode.Polite
                },
            )
        }
    }

@Composable
private fun ChooseAll(changes: SessionChanges) {
    val work = changes.work
    if (work.choosable.isEmpty()) return
    val chosen = work.checkedCount
    TriStateCheckbox(
        when {
            chosen == 0 -> ToggleableState.Off
            work.allChecked -> ToggleableState.On
            else -> ToggleableState.Indeterminate
        },
        {
            changes.choosing = true
            work.chooseAll(!work.allChecked)
        },
        Modifier.size(touchTarget).testTag("choose-all").semantics {
            contentDescription = "Choose all files"
        },
        enabled = work.running == null,
    )
}

@Composable
private fun ColumnScope.Refresh(changes: SessionChanges) =
    Action(
        "Refresh",
        "changes-refresh",
        Modifier.align(Alignment.CenterHorizontally),
        enabled = !changes.loading,
        onClick = changes::load,
    )
