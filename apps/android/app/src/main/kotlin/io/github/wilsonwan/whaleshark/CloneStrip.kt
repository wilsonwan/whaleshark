package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.util.Locale
import kotlinx.coroutines.delay

private fun transferSize(bytes: Long): String {
    if (bytes < 1024) return "$bytes B"
    val mib = bytes >= 1024 * 1024
    val number = bytes / (if (mib) 1048576.0 else 1024.0)
    return String.format(Locale.ROOT, "%.1f", number).removeSuffix(".0") +
        if (mib) " MiB" else " KiB"
}

@Composable
internal fun CloneStrip(
    machine: MachineSessions,
    draft: IncomingClone,
    connection: Connected?,
    directory: DirectorySnapshot,
    focus: () -> Unit,
) {
    val clones = machine.clones
    val job = draft.job
    val state = job?.state
    val live = connection != null && clones.known != null && !clones.busy(draft.id)
    val changed = draft.changed
    var stalled by remember(draft, state, changed) { mutableStateOf(false) }
    var details by remember(draft) { mutableStateOf(false) }
    var reviewing by remember(draft) { mutableStateOf(true) }
    val trust = draft.trust
    val running = state == null || state is CloneState.Running
    if (running && !draft.unknown)
        LaunchedEffect(draft, state, changed) {
            delay((10000L - changed.elapsedNow().inWholeMilliseconds).coerceAtLeast(0))
            stalled = true
        }
    val text =
        when {
            draft.unknown -> "The clone outcome is unknown. Check Folders for recent clones."
            state is CloneState.Failed -> state.message.oneLine()
            state == CloneState.Cancelled -> "Cloning stopped. You can try again."
            trust != null -> "Choose whether to trust this folder."
            state is CloneState.Done -> "Waiting for the folder…"
            else -> {
                val progress = state as? CloneState.Running
                listOfNotNull(
                        progress?.phase?.words ?: "Connecting",
                        progress?.percent?.let { "$it%" },
                        progress?.received?.let(::transferSize),
                        job?.bytesPerSecond?.let { transferSize(it) + "/s" },
                        "No progress".takeIf { live && stalled },
                    )
                    .joinToString(" · ")
            }
        }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("clone-strip")) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
        ) {
            Text(
                text,
                Modifier.weight(1f),
                color =
                    when {
                        state is CloneState.Failed || draft.unknown ->
                            MaterialTheme.colorScheme.error
                        state == CloneState.Cancelled ->
                            LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                    },
                style = MaterialTheme.typography.bodySmall,
                maxLines = if (state is CloneState.Failed) 1 else Int.MAX_VALUE,
                overflow = TextOverflow.Ellipsis,
            )
            if (running && !draft.unknown)
                Action("Cancel", "stop-draft-clone", enabled = live) { clones.cancel(draft.id) }
        }
        if (connection == null) Text("Disconnected")
        else if (clones.known == null) Text("Refreshing clone information…")
        clones.problems[draft.id]?.let { MessageLine(it.marked()) }
        if (draft.waiting != null)
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text("Will send when cloning finishes.", Modifier.weight(1f))
                Action("Edit", "edit-clone") {
                    draft.edit()
                    focus()
                }
            }
        if (state is CloneState.Failed || state == CloneState.Cancelled)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (state is CloneState.Failed) {
                    Action("Details", "clone-details") { details = true }
                    if (
                        state.code == AUTHENTICATION_FAILED &&
                            machine.gitHub.offered &&
                            (repositoryAddress(job.url) as? RepositoryAddress.Found)?.gitHub != null
                    )
                        Action("Sign in to GitHub", "draft-sign-in", enabled = live) {
                            machine.gitHub.open { clones.again(draft.id) }
                        }
                }
                Action("Try again", "retry-draft-clone", enabled = live) {
                    clones.again(draft.id)
                }
            }
        if (details && job != null && state is CloneState.Failed)
            Sheet("Clone details", { details = false }) {
                Text(
                    (job.gitDetails ?: state.message).lines().joinToString("\n") { it.marked() },
                    Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                )
            }
        if (trust != null) {
            val project = directory.project(trust)
            if (reviewing && project != null)
                Sheet("Trust this folder?", { reviewing = false }) {
                    TrustStep(machine.projects, trust, project, live)
                }
            else Action("Review folder", "review-clone") { reviewing = true }
        }
    }
}
