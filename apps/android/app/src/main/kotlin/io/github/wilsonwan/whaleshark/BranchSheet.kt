package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.GIT_CREATE_BRANCH
import io.github.wilsonwan.whaleshark.protocol.GIT_SWITCH
import io.github.wilsonwan.whaleshark.protocol.GitBranch
import io.github.wilsonwan.whaleshark.protocol.gitBranches
import io.github.wilsonwan.whaleshark.protocol.validBranchName
import io.github.wilsonwan.whaleshark.sessions.SessionResult

@Composable
internal fun BranchName(machine: MachineSessions, changes: SessionChanges, current: String?) {
    val state by machine.link.state.collectAsState()
    val connection = state as? Connected
    val label = fileLabel(current ?: "Detached head").text
    if (connection == null || GIT_SWITCH !in connection.features) {
        Caption(label)
        return
    }
    val directory by machine.link.directory.snapshot.collectAsState()
    val session = directory.session(changes.session)?.data as? EntityData.Session
    val work = changes.work
    val enabled =
        session?.running != true && work.running == null && work.refusal(GitStep.SWITCH) == null
    var open by remember(connection, changes) { mutableStateOf(false) }
    Caption(
        label,
        Modifier.testTag("switch-branch")
            .clickable(enabled, onClickLabel = "Switch branch") { open = true }
            .heightIn(min = touchTarget)
            .padding(vertical = 12.dp),
    )
    if (!open) return
    var branches by remember { mutableStateOf<List<GitBranch>?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    var choosing by remember { mutableStateOf(false) }
    LaunchedEffect(connection, changes) {
        val target = FileTarget.Session(changes.session)
        when (val result = machine.actions.write(connection) { send(gitBranches(target)) }) {
            is SessionResult.Success -> branches = result.value
            is SessionResult.Failure -> failure = result.displayMessage()
            null -> open = false
        }
    }
    Sheet("Switch branch", { open = false }, tall = true) {
        val search = rememberTextFieldState()
        SheetSearch(search, "Search branches", "branch-search")
        val name = search.text.toString()
        val offer =
            branches != null &&
                GIT_CREATE_BRANCH in connection.features &&
                name.isNotEmpty() &&
                name != current &&
                branches.orEmpty().none { it.label == name }
        val warning =
            when {
                !offer -> null
                !validBranchName(name) -> "Invalid branch name"
                branches.orEmpty().any {
                    it.remote == null &&
                        (it.name.startsWith("$name/") || name.startsWith("${it.name}/"))
                } -> "Name conflicts with a local branch"
                else -> null
            }
        if (warning != null) Caption(warning, Modifier.padding(horizontal = 16.dp))
        val matches = branches.orEmpty().filter { it.label.contains(search.text.trim(), true) }
        val problem = if (choosing) work.problem?.message else failure
        val lines = remember(problem) { problem?.lines().orEmpty() }
        val list = rememberLazyListState()
        LaunchedEffect(problem) {
            if (problem != null) list.scrollToItem(0)
        }
        if (work.running == GitStep.SWITCH || branches == null && failure == null)
            LinearProgressIndicator()
        LazyColumn(Modifier.weight(1f, fill = false).testTag("branch-list"), list) {
            items(lines) { line ->
                Box(Modifier.padding(horizontal = 16.dp)) {
                    MessageLine(line)
                }
            }
            items(matches) { branch ->
                val selected = branch.remote == null && branch.name == current
                Option(
                    fileLabel(branch.label).text,
                    "branch-${branch.label}",
                    selected,
                    enabled = enabled && !branch.inUse && !selected,
                    detail = "In another worktree".takeIf { branch.inUse },
                ) {
                    choosing = true
                    work.switchBranch(branch) { open = false }
                }
            }
            if (offer && warning == null)
                item {
                    Option("New branch ${fileLabel(name).text}", "create-branch", false, enabled) {
                        choosing = true
                        work.createBranch(name) { open = false }
                    }
                }
            else if (warning == null && branches != null && matches.isEmpty())
                item { Caption("No matching branches", Modifier.padding(16.dp)) }
        }
    }
}
