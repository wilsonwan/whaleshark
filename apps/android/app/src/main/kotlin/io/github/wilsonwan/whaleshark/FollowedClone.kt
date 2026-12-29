package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*

private const val UNKNOWN_CLONE = "The clone outcome is unknown. Check Folders for recent clones."

private const val STARTS_IN_CLONE =
    "You can leave this page. The clone goes on, and the folder is chosen for a new session when it is done."

/** The clone that was just started, until it is a project, failed or was cancelled. */
@Composable
internal fun FollowedClone(
    machine: MachineSessions,
    finder: ProjectFinder,
    connection: Connected,
    others: List<Machine>,
    /** What happens when the person leaves before it is done. */
    leaving: String = STARTS_IN_CLONE,
) {
    val clone = finder.following?.let(machine.clones::find)
    val state = clone?.state
    LaunchedEffect(state) { if (state == CloneState.Cancelled) finder.follow(null) }
    val lost = finder.following?.let(machine.clones::lost) == true
    Column(
        Modifier.padding(horizontal = 16.dp)
            .fillMaxWidth()
            .padding(vertical = 12.dp)
            .testTag("following-clone"),
        Arrangement.spacedBy(12.dp),
    ) {
        if (clone == null)
            Text(
                if (lost) UNKNOWN_CLONE else "Starting the clone…",
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        else
            CloneItem(machine, clone, connection, begun = finder::follow) {
                Action("Back", "clone-back") {
                    machine.clones.dismiss(clone.id)
                    finder.follow(null)
                }
            }
        if (clone != null) {
            val waiting by machine.bringing.list.all.collectAsState()
            for (other in others) key(other.entry.id) {
                val entry = waiting.find {
                    it.machine == other.entry.id && it.isBroughtBy(clone)
                }
                val sessions = other.sessions
                if (entry != null && sessions != null)
                    Column {
                        Text(other.name, style = MaterialTheme.typography.titleSmall)
                        BringingState(sessions, entry, other.state() is Connected)
                    }
            }
        }
        if (lost) Action("Back", "clone-back") { finder.follow(null) }
        else if (state !is CloneState.Failed)
            Text(
                leaving,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
    }
}
