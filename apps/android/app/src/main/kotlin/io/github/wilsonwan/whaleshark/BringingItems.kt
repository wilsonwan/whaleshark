package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.CloneState
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** A project on its way to the computer of [sessions]: how far it is, or why it stopped. */
@Composable
internal fun BringingState(
    sessions: MachineSessions,
    entry: Bringing,
    connected: Boolean,
    modifier: Modifier = Modifier,
) {
    val bringing = sessions.bringing
    val failure = entry.failure
    val running = bringing.clone(entry)?.state as? CloneState.Running
    val place = "${entry.name.marked()} on ${sessions.name}"
    fun Modifier.named(action: String) = semantics { contentDescription = "$action: $place" }
    Column(
        modifier.fillMaxWidth().testTag("bringing-${entry.machine}"),
        Arrangement.spacedBy(4.dp),
    ) {
        when {
            failure != null -> MessageLine(failure.message.marked())
            connected && running != null -> CloneProgress(running)
            else ->
                Text(
                    if (connected) "Looking for it…" else "When it is back",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (failure == null)
                Action("Cancel", "bring-cancel", Modifier.named("Cancel")) {
                    bringing.giveUp(entry)
                }
            else {
                if (failure.code == AUTHENTICATION_FAILED && connected && sessions.gitHub.offered)
                    Action("Sign in to GitHub", "bring-sign-in", look = Look.FILLED) {
                        sessions.gitHub.open { bringing.again(entry) }
                    }
                Action("Try again", "bring-again", Modifier.named("Try again")) {
                    bringing.again(entry)
                }
                Action("Dismiss", "bring-dismiss", Modifier.named("Dismiss")) {
                    bringing.giveUp(entry)
                }
            }
        }
    }
}

/** The projects that a computer did not get, except those with a key [shownElsewhere]. */
@Composable
internal fun NotBrought(
    sessions: MachineSessions,
    connection: Connected?,
    modifier: Modifier = Modifier,
    shownElsewhere: Set<String> = emptySet(),
) {
    val all by sessions.bringing.list.all.collectAsState()
    for (entry in all) {
        if (entry.machine != sessions.machineId || entry.key in shownElsewhere) continue
        if (entry.failure == null) continue
        key(entry.key) {
            Column(
                modifier
                    .fillMaxWidth()
                    .testTag("not-brought-${entry.machine}")
                    .background(fillColor(), MaterialTheme.shapes.large)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "${entry.name.marked()} on ${sessions.name}",
                    style = MaterialTheme.typography.titleSmall,
                )
                BringingState(sessions, entry, connection != null)
            }
        }
    }
}

/** The [others] that get a project too when it is added, by their connections. */
@Composable
internal fun List<Machine>.alsoOn(list: ProjectsToBring) = filter {
    list.isAlsoOn(it.entry.id, key(it.entry.id) { it.state() } is Connected)
}
    .map { it.entry.id }

/** Asks which [others] get the project too. Nothing while there is no other. */
@Composable
internal fun AlsoOn(
    others: List<Machine>,
    list: ProjectsToBring,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    if (others.isEmpty()) return
    FlowRow(
        modifier.fillMaxWidth().testTag("also-on"),
        Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            "Also on",
            Modifier.semantics { heading() },
            style = MaterialTheme.typography.labelLarge,
        )
        for (machine in others) key(machine.entry.id) {
            val id = machine.entry.id
            val connected = machine.state() is Connected
            val on = list.isAlsoOn(id, connected)
            ToggleChip(
                if (connected) machine.name else "${machine.name}, when it is back",
                "also-on-$id",
                LineIcons.check.takeIf { on },
                on,
                enabled,
            ) {
                list.alsoOn(id, it)
            }
        }
    }
}
