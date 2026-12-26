package io.github.wilsonwan.whaleshark

import androidx.compose.material3.*
import androidx.compose.runtime.*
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
) {
    val connection = machine.link.state.collectAsState().value as? Connected ?: return
    if (PROJECT_RELOCATION !in connection.features) return
    key(machine, connection, project) {
        var checked by remember { mutableStateOf(false) }
        LaunchedEffect(missing) {
            if (missing == null) {
                val reply = machine.actions.clones(connection, projectMissing(project))
                checked = reply is SessionResult.Success && reply.value
            }
        }
        val scope = rememberCoroutineScope()
        var choosing by remember { mutableStateOf(false) }
        var busy by remember { mutableStateOf(false) }
        var problem by remember { mutableStateOf("") }
        var pending by remember { mutableStateOf<Pair<String, Relocation>?>(null) }
        fun use(path: String, confirm: String? = null) {
            choosing = false
            pending = null
            problem = ""
            busy = true
            scope.launch {
                val result =
                    machine.actions.clones(connection, relocateProject(project, path, confirm))
                busy = false
                when (result) {
                    is SessionResult.Failure -> problem = result.message
                    is SessionResult.Success -> {
                        val reply = result.value
                        if (reply.warning.isNotEmpty()) pending = path to reply
                        else {
                            if (reply.missing.isNotEmpty())
                                problem = "Worktrees not found: " + reply.missing.joinToString()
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
            pending?.let { (path, reply) ->
                Text(
                    reply.warning,
                    color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
                )
                Text(path.marked())
                Action("Use this folder anyway", "relocate-confirm") { use(path, reply.confirm) }
                Action("Cancel", "relocate-cancel") { pending = null }
            } ?: Action("Choose another place", "relocate", enabled = !busy) { choosing = true }
            if (choosing)
                FolderSheet("Choose another place", machine, connection, { choosing = false }) {
                    use(it)
                }
        }
    }
}
