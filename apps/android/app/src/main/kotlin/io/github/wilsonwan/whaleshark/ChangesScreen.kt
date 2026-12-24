package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TriStateCheckbox
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.forge.rows
import io.github.wilsonwan.whaleshark.protocol.GitEntry
import io.github.wilsonwan.whaleshark.protocol.GitEntryKind
import io.github.wilsonwan.whaleshark.protocol.GitRepository
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private fun GitEntry.what() =
    when {
        kind == GitEntryKind.CONFLICTED -> "Conflict"
        isNew -> "New"
        staged == "deleted" || unstaged == "deleted" -> "Deleted"
        staged == "renamed" -> "Renamed"
        staged == "copied" -> "Copied"
        else -> "Changed"
    }

@Composable
internal fun ColumnScope.ChangesList(machine: MachineSessions, changes: SessionChanges) {
    val status = changes.status
    val repository = status?.repository
    changes.failure?.let {
        MessageLine(it)
        Action("Try again", "changes-retry", onClick = changes::load)
    }
    when {
        status == null -> if (changes.loading) Quiet(LineIcons.clock, "Loading changes…")
        repository == null -> {
            Quiet(LineIcons.gitBranch, "This session's folder is not in a Git repository.")
            Refresh(changes)
        }
        repository.entries.isEmpty() && repository.counts.total == 0L -> {
            BranchLines(repository, Modifier.padding(vertical = 8.dp))
            AgentWorking(machine, changes.session)
            Quiet(LineIcons.circleCheck, "No changes")
            Refresh(changes)
        }
        else ->
            PullToRefreshBox(changes.loading, changes::load, Modifier.weight(1f)) {
                LazyColumn(Modifier.fillMaxSize().testTag("changes")) {
                    item {
                        Row(
                            Modifier.fillMaxWidth().padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            ChooseAll(changes.work)
                            BranchLines(repository, Modifier.weight(1f))
                        }
                        AgentWorking(machine, changes.session)
                    }
                    itemsIndexed(repository.entries, key = { _, entry -> entry.path }) {
                        index,
                        entry ->
                        ChangeRow(entry, index, changes)
                    }
                    if (repository.truncated || repository.unlisted > 0 || !repository.complete)
                        item {
                            Text(
                                "More changes are not listed here.",
                                Modifier.padding(vertical = 8.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                }
            }
    }
}

@Composable
private fun BranchLines(repository: GitRepository, modifier: Modifier) =
    Column(modifier) {
        Caption(fileLabel(repository.summary()).text)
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

private val io.github.wilsonwan.whaleshark.protocol.GitCounts.total
    get() = conflicted + staged + unstaged + untracked

private fun GitRepository.summary() = buildString {
    append(branch ?: "Detached head")
    val changed = entries.count { it.kind == GitEntryKind.CHANGED && !it.isNew }
    val new = entries.count { it.isNew }
    val conflicted = entries.count { it.kind == GitEntryKind.CONFLICTED }
    if (changed > 0) append(" · $changed changed")
    if (new > 0) append(" · $new new")
    if (conflicted > 0) append(" · $conflicted in conflict")
}

@Composable
private fun ChangeRow(entry: GitEntry, index: Int, changes: SessionChanges) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (entry.kind == GitEntryKind.CONFLICTED) Spacer(Modifier.width(touchTarget))
        else
            Checkbox(
                changes.work.chosen(entry),
                { changes.work.choose(entry, it) },
                Modifier.size(touchTarget).testTag("choose-$index").semantics {
                    contentDescription = fileLabel(entry.path.substringAfterLast('/')).text
                },
                enabled = changes.work.running == null,
            )
        ChangeText(entry, index, changes)
    }
}

@Composable
private fun ChangeText(entry: GitEntry, index: Int, changes: SessionChanges) {
    val colors = LocalWhalesharkColors.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    LaunchedEffect(changes, entry, changes.reads) { changes.count(entry) }
    val counted = entry.path in changes.counts
    val count = changes.counts[entry.path]
    val name = fileLabel(entry.path.substringAfterLast('/'))
    val folder = entry.path.substringBeforeLast('/', "")
    val what = entry.what()
    val spoken = buildString {
        append("${name.text}, $what")
        if (folder.isNotEmpty()) append(", in ${fileLabel(folder).text}")
        count?.said()?.let { append(", $it") }
    }
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .testTag("change-$index")
            .clickable(enabled = entry.sides.isNotEmpty()) { changes.open(entry) }
            .semantics(mergeDescendants = true) { contentDescription = spoken }
            .padding(vertical = 6.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(name, inlineContent = marks, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                fileLabel(listOf(what, folder).filter { it.isNotEmpty() }.joinToString(" · ")),
                inlineContent = marks,
                color = muted,
                maxLines = 1,
                overflow = TextOverflow.StartEllipsis,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        when {
            count != null ->
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (count.added > 0)
                        Text(
                            "+${count.added}",
                            color = colors[ColorTokens.diffAddFg],
                            fontFamily = FontFamily.Monospace,
                        )
                    if (count.removed > 0)
                        Text(
                            "−${count.removed}",
                            color = colors[ColorTokens.diffDelFg],
                            fontFamily = FontFamily.Monospace,
                        )
                }
            counted -> Text("Binary", color = muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
internal fun ColumnScope.ChangeDiff(changes: SessionChanges) {
    val opened = changes.opened
    changes.openFailure?.let {
        Column(Modifier.padding(horizontal = 12.dp)) {
            MessageLine(it)
            Action("Try again", "change-retry") { changes.opening?.let(changes::open) }
        }
    }
    if (opened == null) {
        if (changes.openFailure == null) Quiet(LineIcons.clock, "Loading the diff…")
        return
    }
    val rows =
        remember(opened) {
            opened.sides.map { (side, diff) -> Triple(side, diff, diff.diff.rows(emptyList())) }
        }
    val width =
        remember(rows) {
            rows
                .maxOfOrNull { (_, _, lines) ->
                    lines.maxOfOrNull { maxOf(it.old ?: 0, it.new ?: 0) } ?: 0
                }
                ?.toString()
                ?.length ?: 1
        }
    val pictured =
        isPictureName(opened.entry.path) && changes.pictures.offers(changes.pictures.connection)
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
        val screen = maxWidth
        LazyColumn(
            Modifier.fillMaxSize().testTag("change-diff").horizontalScroll(rememberScrollState()),
            contentPadding = PaddingValues(top = cornerRoom()),
        ) {
            for ((side, diff, lines) in rows) {
                if (rows.size > 1)
                    item {
                        Text(
                            if (side == GitSide.STAGED) "Staged" else "Not staged",
                            Modifier.padding(horizontal = 12.dp, vertical = 8.dp).semantics {
                                heading()
                            },
                            style = MaterialTheme.typography.titleSmall,
                        )
                    }
                item {
                    Column(
                        Modifier.padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 12.dp)
                    ) {
                        diff.count()?.said(" · ")?.let {
                            Text(
                                it,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                        when (diff.hidden) {
                            "binary" ->
                                if (pictured)
                                    ChangedPicture(
                                        changes.pictures,
                                        changes.session,
                                        opened,
                                        side,
                                        Modifier.width(screen - 24.dp).padding(top = 8.dp),
                                    )
                                else Text("Binary file")
                            "too-large" -> Text("The diff is too large to show.")
                            "not-utf8" -> Text("The diff is not UTF-8.")
                        }
                        if (lines.isEmpty() && diff.hidden == null) Text("No line changed.")
                    }
                }
                items(lines) { row ->
                    val old = (row.old?.toString() ?: "").padStart(width)
                    val new = (row.new?.toString() ?: "").padStart(width)
                    DiffText(row.line, Modifier.widthIn(min = screen), "$old $new ", 12.dp)
                }
            }
        }
    }
}
