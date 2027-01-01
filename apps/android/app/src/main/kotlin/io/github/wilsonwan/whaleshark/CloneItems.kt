package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*

internal val ClonePhase.words
    get() =
        when (this) {
            ClonePhase.CONNECTING -> "Connecting"
            ClonePhase.COUNTING,
            ClonePhase.COMPRESSING -> "Preparing"
            ClonePhase.RECEIVING -> "Downloading"
            ClonePhase.RESOLVING -> "Unpacking"
            ClonePhase.CHECKING_OUT -> "Writing the files"
        }

internal const val AUTHENTICATION_FAILED = "authentication_failed"

/** A clone in progress or awaiting a decision. */
@Composable
internal fun CloneItem(
    machine: MachineSessions,
    clone: Clone,
    connection: Connected?,
    modifier: Modifier = Modifier,
    computer: String? = null,
    /** Called with the clone that "Try again" began. */
    begun: (String) -> Unit = {},
    more: @Composable () -> Unit = {},
) {
    val clones = machine.clones
    val address = repositoryAddress(clone.url) as? RepositoryAddress.Found
    val label = (address?.label ?: clone.url).marked()
    val live = connection != null && clones.known != null && !clones.busy(clone.id)
    val colors = MaterialTheme.colorScheme
    Column(
        modifier
            .fillMaxWidth()
            .testTag("clone-${clone.id}")
            .semantics { contentDescription = "Clone of $label" }
            .background(fillColor(), MaterialTheme.shapes.large)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        val writing = clones.incoming?.id == clone.id
        if (writing)
            QuietAction("Open draft · $label", "open-clone-draft") {
                clones.openDraft = true
            }
        else Text(label, style = MaterialTheme.typography.titleSmall)
        Text(
            listOfNotNull(computer, entryPath(clone.parent, clone.name))
                .joinToString(" · ")
                .marked(),
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.bodySmall,
        )
        when (val state = clone.state) {
            is CloneState.Running -> CloneProgress(state)
            is CloneState.Failed -> MessageLine(state.message.marked())
            is CloneState.Done -> if (writing) Text("Needs your answer")
            else -> Unit
        }
        clones.problems[clone.id]?.let { MessageLine(it.marked()) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            when (val state = clone.state) {
                is CloneState.Running ->
                    Action("Cancel", "cancel-clone", enabled = live) { clones.cancel(clone.id) }
                is CloneState.Failed -> {
                    val signsIn =
                        state.code == AUTHENTICATION_FAILED &&
                            address?.gitHub != null &&
                            machine.gitHub.offered
                    if (signsIn)
                        Action(
                            "Sign in to GitHub",
                            "clone-sign-in",
                            enabled = live,
                            look = Look.FILLED,
                        ) {
                            machine.gitHub.open { clones.again(clone.id, begun) }
                        }
                    Action("Try again", "clone-again", enabled = live) {
                        clones.again(clone.id, begun)
                    }
                    if (!writing) more()
                }
                else -> Unit
            }
        }
    }
}

@Composable
internal fun CloneProgress(state: CloneState.Running) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            state.phase.words,
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyMedium,
        )
        Text(
            listOfNotNull(state.percent?.let { "$it%" }, state.received?.let(::fileSize))
                .joinToString(" · "),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    val bar = Modifier.fillMaxWidth().semantics { contentDescription = "Clone progress" }
    val percent = state.percent
    if (percent == null) LinearProgressIndicator(bar)
    else LinearProgressIndicator({ percent / 100f }, bar)
}

/**
 * Running clones and clones awaiting a decision. A project that is brought there tells of its
 * failure itself, and with [apart] of its clone too.
 */
@Composable
internal fun CloneNotices(
    machine: MachineSessions,
    connection: Connected?,
    modifier: Modifier = Modifier,
    computer: String? = null,
    apart: Boolean = false,
) {
    val brought =
        machine.bringing.list.all.collectAsState().value.filter {
            it.machine == machine.machineId
        }
    val shown =
        machine.clones.open.filter { clone ->
            brought.none { it.isBroughtBy(clone) && (apart || it.failure != null) }
        }
    for (clone in shown) key(clone.id) {
        CloneItem(machine, clone, connection, modifier, computer) {
            Action("Dismiss", "dismiss-clone") { machine.clones.dismiss(clone.id) }
        }
    }
}
