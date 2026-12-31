package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.GitBranch
import io.github.wilsonwan.whaleshark.protocol.GitComparison
import io.github.wilsonwan.whaleshark.protocol.gitBranches
import io.github.wilsonwan.whaleshark.protocol.validBranchName
import io.github.wilsonwan.whaleshark.sessions.SessionResult

@Composable
internal fun ReviewBase(machine: MachineSessions, changes: SessionChanges) {
    val connection = machine.connection ?: return
    var open by remember(connection, changes) { mutableStateOf(false) }
    val choice = changes.comparison
    val automatic = changes.resolved?.let { "Automatic · $it" } ?: "Automatic"
    val label = if (choice.name == null) automatic else choice.label
    Caption(
        "Base · ${fileLabel(label).text}",
        Modifier.fillMaxWidth()
            .testTag("review-base")
            .clickable(onClickLabel = "Choose a base branch") { open = true }
            .heightIn(min = touchTarget)
            .padding(horizontal = reviewSide, vertical = 12.dp),
    )
    if (!open) return
    var branches by remember { mutableStateOf<List<GitBranch>?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(connection, attempt) {
        failure = null
        val target = FileTarget.Session(changes.session)
        when (val result = machine.actions.write(connection) { send(gitBranches(target, true)) }) {
            is SessionResult.Success -> branches = result.value
            is SessionResult.Failure -> failure = result.displayMessage()
            null -> open = false
        }
    }
    fun choose(next: GitComparison) {
        open = false
        changes.chooseBase(next)
    }
    Sheet("Choose a base branch", { open = false }, tall = true) {
        val search = rememberTextFieldState()
        SheetSearch(search, "Search branches", "review-search")
        val matches = branches.orEmpty().filter { it.label.contains(search.text.trim(), true) }
        LazyColumn(Modifier.weight(1f, fill = false)) {
            item {
                Option("Automatic", "review-auto", choice.name == null) { choose(GitComparison()) }
            }
            failure?.let { why ->
                item { FailureLine(why, "branches-retry") { attempt++ } }
            }
            if (branches == null && failure == null) item { Caption("Loading branches…") }
            if (branches != null && matches.isEmpty()) item { Caption("No matching branches") }
            for (local in listOf(true, false)) {
                val group = matches.filter { (it.remote == null) == local }
                if (group.isEmpty()) continue
                item { Group(if (local) "Local branches" else "Remote branches") }
                items(group) { branch ->
                    Option(
                        fileLabel(branch.label).text,
                        "review-${branch.label}",
                        choice.name == branch.name && choice.remote == branch.remote,
                        enabled =
                            validBranchName(branch.name) &&
                                branch.remote?.let(::validBranchName) != false,
                        detail = "In another worktree".takeIf { branch.inUse },
                    ) {
                        choose(GitComparison(branch.name, branch.remote))
                    }
                }
            }
        }
    }
}

private fun SessionChanges.heading(path: String): Int {
    val paths = entries.readablePaths()
    val waiting = comments.waiting
    var row = if (waiting.any { it.path !in paths || it.path in failures }) 2 else 1
    for (entry in entries) {
        val key = entry.path
        if (key == path) return row
        row++
        if (key in failures) row++
        val file = files[key] ?: continue
        if (folded(key)) continue
        row += file.items.size
        val own = waiting.filter { it.path == key && key !in failures }
        if (own.isNotEmpty() && placeComments(own, file.items).values.sumOf { it.size } < own.size)
            row++
    }
    return 0
}

@Composable
internal fun JumpToFile(changes: SessionChanges, list: LazyListState, close: () -> Unit) {
    Sheet("Jump to file", close, tall = true) {
        LazyColumn(Modifier.weight(1f, fill = false)) {
            itemsIndexed(changes.entries) { index, entry ->
                Row(
                    Modifier.fillMaxWidth()
                        .testTag("jump-$index")
                        .clickable {
                            changes.fold(entry.path, false)
                            list.requestScrollToItem(changes.heading(entry.path))
                            close()
                        }
                        .heightIn(min = touchTarget)
                        .padding(horizontal = reviewSide, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(fileLabel(entry.path), Modifier.weight(1f), inlineContent = marks)
                    changes.files[entry.path]?.count?.let { ChangedLines(it) }
                }
            }
        }
    }
}
