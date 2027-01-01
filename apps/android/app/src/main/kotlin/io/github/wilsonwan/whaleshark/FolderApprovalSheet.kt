package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.text.DateFormat
import java.util.Date

@Composable
internal fun FolderApprovalEntry(
    sessions: MachineSessions,
    several: Boolean,
    project: String? = null,
) {
    if (!sessions.folderApprovalsSupported) return
    var open by remember(sessions, project) { mutableStateOf(false) }
    NavRow(
        "Folder approvals",
        "folder-approvals",
        if (several) sessions.name else "Review or revoke saved approvals",
    ) {
        open = true
    }
    if (open)
        Sheet("Folder approvals", { open = false }, tall = true) {
            ApprovalList(sessions, project)
        }
}

@Composable
private fun ApprovalList(sessions: MachineSessions, project: String?) {
    val state by sessions.link.state.collectAsState()
    val connection = (state as? Connected)?.takeIf { FOLDER_APPROVALS in it.features }
    val directory by sessions.link.directory.snapshot.collectAsState()
    var rows by remember { mutableStateOf(emptyList<FolderApproval>()) }
    var filter by remember { mutableStateOf(project) }
    var choosing by remember { mutableStateOf(false) }
    var confirmation by remember(connection) { mutableStateOf<List<String>?>(null) }
    var loading by remember(connection) { mutableStateOf(true) }
    var problem by remember(connection) { mutableStateOf<String?>(null) }
    var revoke by remember(connection) { mutableStateOf<List<String>?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    val enabled = !loading && connection != null
    fun refresh(ids: List<String>?) {
        if (!enabled) return
        loading = true
        problem = null
        confirmation = null
        revoke = ids
        revision++
    }
    LaunchedEffect(connection, revision) {
        if (connection == null) return@LaunchedEffect
        val ids = revoke
        if (ids != null) {
            val result = sessions.actions.write(connection) { send(revokeFolderApprovals(ids)) }
            if (connection !== sessions.connection) return@LaunchedEffect
            if (result !is SessionResult.Success) {
                problem =
                    (result as? SessionResult.Failure)?.message ?: "Could not revoke approvals."
                loading = false
                return@LaunchedEffect
            }
            rows = rows.filterNot { it.id in ids }
            revoke = null
        }
        val result = sessions.actions.write(connection) { send(listFolderApprovals()) }
        if (connection !== sessions.connection) return@LaunchedEffect
        when (result) {
            is SessionResult.Success -> rows = result.value
            is SessionResult.Failure -> problem = result.message
            null -> problem = "Could not load folder approvals."
        }
        loading = false
    }
    val folders =
        remember(directory, rows) {
            buildMap {
                for (folder in directory.projects()) {
                    val data = folder.data
                    if (!data.withoutFolder) put(folder.id, "${data.name} · ${data.path}".marked())
                }
                for (row in rows) if (row.project !in this) put(row.project, row.path.marked())
            }
        }
    val shown = rows.filter { filter == null || it.project == filter }
    val scope = filter?.let { folders[it] ?: it } ?: "All folders"
    Caption(sessions.name, Modifier.padding(horizontal = 20.dp))
    Box {
        NavRow("Filter by folder", "approval-filter", scope, enabled = enabled) { choosing = true }
        RoundMenu(choosing, { choosing = false }) {
            for ((id, name) in listOf(null to "All folders") + folders.toList()) {
                DropdownMenuItem(
                    text = { Text(name) },
                    enabled = enabled,
                    onClick = {
                        filter = id
                        confirmation = null
                        choosing = false
                        if (revoke != null) {
                            revoke = null
                            problem = null
                        }
                    },
                )
            }
        }
    }
    val side = Modifier.padding(horizontal = 20.dp, vertical = 6.dp)
    when {
        connection == null -> Caption("Disconnected. Reconnect to review approvals.", side)
        loading -> Caption("Loading folder approvals…", side)
        problem != null -> {
            Caption(problem.orEmpty(), side)
            Action("Retry", "approval-retry", side) { refresh(revoke) }
        }
        shown.isEmpty() ->
            Caption(
                "Approvals saved for a folder will appear here. You can take them back at any time.",
                side,
            )
        else ->
            Action("Revoke all shown", "revoke-shown", side) {
                confirmation = shown.map { it.id }
            }
    }
    LazyColumn(Modifier.testTag("saved-approvals")) {
        items(shown, key = { it.id }) { approval ->
            val name = directory.project(approval.project)?.name ?: approval.path
            Column(side, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    "${approval.agent} · ${name.marked()}",
                    style = MaterialTheme.typography.titleSmall,
                )
                Revealed(approval.path)
                Caption(DateFormat.getDateTimeInstance().format(Date(approval.createdAt)))
                when (val rule = approval.rule) {
                    is FolderRule.Command ->
                        Wrapped(
                            if (rule.ordinaryArguments)
                                "ls * (one ls command with ordinary arguments)"
                            else rule.command
                        )
                    is FolderRule.Tool -> {
                        Revealed("${rule.tool} from ${rule.server}")
                        Wrapped(rule.input)
                    }
                }
                Action("Revoke", "revoke-${approval.id}", enabled = enabled) {
                    refresh(listOf(approval.id))
                }
                HorizontalDivider()
            }
        }
    }
    confirmation?.let { ids ->
        val count = if (ids.size == 1) "1 approval" else "${ids.size} approvals"
        AlertDialog(
            onDismissRequest = { confirmation = null },
            title = { Text("Revoke $count?") },
            text = { Text("$scope on ${sessions.name}. The agent will ask again next time.") },
            confirmButton = { Action("Revoke", "confirm-revoke") { refresh(ids) } },
            dismissButton = { Action("Cancel", "cancel-revoke") { confirmation = null } },
        )
    }
}
