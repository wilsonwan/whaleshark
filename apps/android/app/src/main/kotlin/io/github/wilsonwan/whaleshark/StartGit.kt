package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.GIT_INIT
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal const val INSIDE_REPOSITORY = "This folder is inside another Git repository."
internal const val FIRST_COMMIT = "You can use a worktree after the first commit."

@Composable
internal fun GitNote(text: String) {
    Text(
        text,
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
internal fun StartGit(
    machine: MachineSessions,
    target: FileTarget,
    reload: () -> Unit,
    computer: String? = null,
) {
    val connection = machine.connection ?: return
    if (GIT_INIT !in connection.features) return
    val scope = rememberCoroutineScope()
    var busy by remember(connection, target) { mutableStateOf(false) }
    var failure by remember(connection, target) { mutableStateOf<String?>(null) }
    if (computer != null) GitNote(computer)
    failure?.let { MessageLine(it) }
    Action(
        if (busy) "Starting Git…" else "Start Git here",
        "start-git",
        Modifier.padding(horizontal = 16.dp),
        enabled = !busy,
    ) {
        busy = true
        failure = null
        scope.launch {
            val result = machine.actions.startGit(connection, target)
            if (machine.connection !== connection) return@launch
            when (result) {
                is SessionResult.Failure -> failure = result.displayMessage()
                is SessionResult.Success -> reload()
            }
            busy = false
        }
    }
}
