package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.launch

@Composable
internal fun RelocateFolder(
    machine: MachineSessions,
    project: String,
    missing: Boolean? = null,
    refresh: () -> Unit = {},
    recovery: FolderRecovery? = null,
) {
    val connection = machine.link.state.collectAsState().value as? Connected ?: return
    if (recovery == null && PROJECT_RELOCATION !in connection.features) return
    key(machine, connection, project) {
        var checked by remember { mutableStateOf(false) }
        LaunchedEffect(missing) {
            if (missing == null) {
                val reply = machine.actions.clones(connection, projectMissing(project))
                checked = reply is SessionResult.Success && reply.value
            }
        }
        val local = rememberCoroutineScope()
        val scope = if (recovery == null) local else machine.scope
        val focus = remember { FocusRequester() }
        var returning by remember { mutableStateOf(false) }
        LaunchedEffect(returning) {
            if (returning) {
                focus.requestFocus()
                returning = false
            }
        }
        var choosing by remember { mutableStateOf(false) }
        var busy by remember { mutableStateOf(false) }
        var problem by remember { mutableStateOf("") }
        var pending by remember { mutableStateOf<Pair<String, Relocation>?>(null) }
        fun cancel() {
            choosing = false
            pending = null
            returning = true
        }
        fun use(path: String, confirm: String? = null) {
            if (busy || recovery?.start("Checking the new folder…") == false) return
            choosing = false
            pending = null
            problem = ""
            busy = true
            scope.launch {
                val result =
                    machine.actions.clones(connection, relocateProject(project, path, confirm))
                busy = false
                recovery?.finish(null)
                when (result) {
                    is SessionResult.Failure ->
                        if (recovery == null) problem = result.message
                        else recovery.finish(result.displayMessage())
                    is SessionResult.Success -> {
                        val reply = result.value
                        if (reply.warning.isNotEmpty()) pending = path to reply
                        else {
                            if (reply.missing.isNotEmpty() && recovery == null)
                                problem = "Worktrees not found: " + reply.missing.joinToString()
                            machine.folderFound(project)
                            recovery?.relocated(reply.missing)
                            checked = false
                            refresh()
                        }
                    }
                }
            }
        }
        if (problem.isNotEmpty()) Text(problem.marked(), color = MaterialTheme.colorScheme.error)
        if (missing ?: checked) {
            if (missing == null) Text("This folder is gone.")
            val available = !busy && recovery?.busy != true
            val button = Modifier.focusRequester(focus).focusProperties { canFocus = available }
            if (recovery != null) {
                Action(
                    "Choose another place",
                    "relocate",
                    button,
                    enabled = available,
                    look = Look.FILLED,
                ) {
                    choosing = true
                }
                pending?.let { (path, reply) ->
                    Confirm(
                        reply.warning + "\n\n" + path.marked(),
                        "Use this folder anyway",
                        ::cancel,
                    ) {
                        use(path, reply.confirm)
                    }
                }
            } else
                pending?.let { (path, reply) ->
                    Text(
                        reply.warning,
                        color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
                    )
                    Text(path.marked())
                    Action("Use this folder anyway", "relocate-confirm") {
                        use(path, reply.confirm)
                    }
                    Action("Cancel", "relocate-cancel", onClick = ::cancel)
                }
                    ?: Action(
                        "Choose another place",
                        "relocate",
                        button,
                        enabled = available,
                    ) {
                        choosing = true
                    }
            if (choosing)
                FolderSheet(
                    "Choose another place",
                    machine,
                    connection,
                    ::cancel,
                    explanation =
                        "This choice applies to every session using this folder."
                            .takeIf { recovery != null },
                ) {
                    use(it)
                }
        }
    }
}

@Composable
internal fun FolderRecoveryCard(
    machine: MachineSessions,
    recovery: FolderRecovery,
    connection: Connected?,
) {
    val project = recovery.project ?: return
    val colors = LocalWhalesharkColors.current
    val amber = colors[ColorTokens.statusApprBadgeFg]
    val available = connection != null && !recovery.busy
    val focus = remember { FocusRequester() }
    var confirming by remember(recovery, connection) { mutableStateOf(false) }
    var returning by remember { mutableStateOf(false) }
    LaunchedEffect(returning) {
        if (returning) {
            focus.requestFocus()
            returning = false
        }
    }
    Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(12.dp)) {
        if (recovery.rejected)
            FailedTurn(
                ItemContent.TurnEnd(
                    TurnOutcome.FAILED,
                    null,
                    why = "The message could not start because the folder is missing.",
                )
            )
        Surface(
            Modifier.fillMaxWidth().testTag("folder-recovery"),
            shape = MaterialTheme.shapes.large,
            color = colors[ColorTokens.statusApprBadgeBg],
            border = BorderStroke(1.dp, amber),
        ) {
            Column(Modifier.padding(16.dp), Arrangement.spacedBy(8.dp)) {
                Text("Folder missing", color = amber, style = MaterialTheme.typography.titleMedium)
                Text(recovery.path.orEmpty().marked(), Modifier.fillMaxWidth(), softWrap = true)
                if (connection != null)
                    RelocateFolder(machine, project, missing = true, recovery = recovery)
                else
                    Action(
                        "Choose another place",
                        "relocate",
                        enabled = false,
                        look = Look.FILLED,
                    ) {}
                Action(
                    "Continue in an empty folder",
                    "continue-without-folder",
                    Modifier.focusRequester(focus).focusProperties { canFocus = available },
                    enabled = available,
                ) {
                    confirming = true
                }
                Action("Check again", "check-folder", enabled = available) {
                    if (connection != null) recovery.check(connection)
                }
                val status = recovery.progress ?: recovery.answer
                if (status != null)
                    Text(status.marked(), Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            }
        }
    }
    if (confirming && connection != null)
        Confirm(
            "Only this session will use a new empty folder. Its conversation will stay here. No files will move.",
            "Continue",
            {
                confirming = false
                returning = true
            },
        ) {
            confirming = false
            recovery.empty(connection)
        }
}
