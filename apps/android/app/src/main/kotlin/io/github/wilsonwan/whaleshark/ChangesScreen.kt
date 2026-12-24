package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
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
import io.github.wilsonwan.whaleshark.protocol.GitRepository
import io.github.wilsonwan.whaleshark.theme.LineIcons

private fun GitRepository.title(): String {
    val files = entries.size + unlisted
    return when {
        files == 0L || !complete -> "Changes"
        files == 1L -> "1 file changed"
        else -> "$files files changed"
    }
}

/** All that changed since the last commit, on one page. [close] can bring a request along. */
@Composable
internal fun ChangesPage(
    machine: MachineSessions,
    changes: SessionChanges,
    session: String,
    links: HeaderAction?,
    close: (request: String?) -> Unit,
) {
    val list = rememberLazyListState()
    val comments = changes.comments
    ForgetsRemoved(comments)
    Page(
        changes.status?.repository?.title() ?: "Changes",
        { close(null) },
        Modifier.testTag("changes-page"),
        menu = reviewMenu(changes, list) { close(null) } + gitMenu(changes),
        actions = listOfNotNull(links),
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
            if (comments.open != null) null
            else
                ({ room ->
                    Column {
                        CommentPanel(comments) { close(null) }
                        if (comments.waiting.isEmpty()) GitPanel(machine, changes, room, close)
                    }
                }),
    ) {
        ChangesList(machine, changes, list)
    }
}

@Composable
private fun reviewMenu(
    changes: SessionChanges,
    list: LazyListState,
    close: () -> Unit,
): List<MenuEntry> {
    if (changes.status?.repository?.entries.isNullOrEmpty()) return emptyList()
    val work = changes.work
    val folded = changes.allFolded
    val choosing = changes.choosing || !work.allChosen
    return listOfNotNull(
        MenuEntry(
                "Add to message",
                LineIcons.messageSquare,
                enabled = !changes.comments.sending,
                tag = "comments-add",
            ) {
                changes.comments.addToMessage()
                close()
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
        MenuEntry(
                if (choosing) "Commit all files" else "Choose files",
                LineIcons.circleCheck,
                enabled = work.running == null,
                tag = "choose-files",
            ) {
                changes.choosing = !choosing
                if (choosing) work.chooseAll(true)
            }
            .takeIf { work.choosable.isNotEmpty() },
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
    changes.failure?.let {
        Column(Modifier.padding(horizontal = reviewSide).padding(top = cornerRoom())) {
            MessageLine(it)
            Action("Try again", "changes-retry", onClick = changes::load)
        }
    }
    when {
        status == null -> if (changes.loading) Quiet(LineIcons.clock, "Loading changes…")
        repository == null -> {
            Quiet(LineIcons.gitBranch, "This session's folder is not in a Git repository.")
            Refresh(changes)
        }
        repository.entries.isEmpty() && repository.unlisted == 0L -> {
            Column(Modifier.padding(horizontal = reviewSide).padding(top = cornerRoom())) {
                BranchLine(repository, Modifier.padding(vertical = 8.dp))
                AgentWorking(machine, changes.session)
            }
            Quiet(LineIcons.circleCheck, "No changes")
            LostComments(changes.comments, changes.comments.waiting)
            Refresh(changes)
        }
        else ->
            PullToRefreshBox(changes.loading, changes::load, Modifier.weight(1f)) {
                val choosing = changes.choosing || !changes.work.allChosen
                LazyColumn(Modifier.fillMaxSize().testTag("changes"), list) {
                    item("top", "top") {
                        Row(
                            Modifier.fillMaxWidth()
                                .padding(end = reviewSide)
                                .padding(top = cornerRoom()),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (choosing) ChooseAll(changes.work)
                            Column(
                                Modifier.weight(1f)
                                    .padding(start = if (choosing) 0.dp else reviewSide)
                            ) {
                                BranchLine(repository, Modifier)
                                AgentWorking(machine, changes.session)
                            }
                        }
                    }
                    review(changes, repository.entries, choosing, list)
                    if (repository.truncated || repository.unlisted > 0 || !repository.complete)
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
private fun BranchLine(repository: GitRepository, modifier: Modifier) =
    Column(modifier) {
        Caption(fileLabel(repository.branch ?: "Detached head").text)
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
private fun ChooseAll(work: GitWork) {
    if (work.choosable.isEmpty()) return
    val chosen = work.chosen.size
    TriStateCheckbox(
        when (chosen) {
            0 -> ToggleableState.Off
            work.choosable.size -> ToggleableState.On
            else -> ToggleableState.Indeterminate
        },
        { work.chooseAll(!work.allChosen) },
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
