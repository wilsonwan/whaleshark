package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

/** The phones that are connected to [machine] now, when its server can tell. */
@Composable
internal fun ConnectedPhones(machine: Machine) {
    val sessions = machine.sessions ?: return
    val connected = machine.state() as? MachineState.Connected ?: return
    if (Phones.FEATURE !in connected.features) return
    var names by remember(connected) { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(sessions, connected) {
        launch(start = CoroutineStart.UNDISPATCHED) {
            sessions.link.events.collect { event ->
                Phones.readChanged(event)?.let { names = it.connected }
            }
        }
        val reply = sessions.actions.phones(connected)
        if (reply is SessionResult.Success) names = reply.value.connected
    }
    if (names.isEmpty()) return
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.semantics(mergeDescendants = true) {}.testTag("connected-phones"),
        Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            LineIcons.smartphone,
            contentDescription = "Phones connected now",
            Modifier.padding(top = 2.dp).size(16.dp),
            tint = muted,
        )
        Text(
            names.joinToString(", ") { it.oneLine() },
            color = muted,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}
