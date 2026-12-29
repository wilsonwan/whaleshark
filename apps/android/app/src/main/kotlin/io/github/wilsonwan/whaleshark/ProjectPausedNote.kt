package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

/** Says why nothing goes on in the project [mission], and lets it go on. */
@Composable
internal fun ProjectPausedNote(
    machine: MachineSessions,
    mission: String,
    connected: Boolean,
    modifier: Modifier = Modifier,
) {
    var asks by remember(machine, mission) { mutableStateOf(false) }
    var failure by remember(machine, mission) { mutableStateOf<String?>(null) }
    fun resume() {
        val connection = machine.connection ?: return
        asks = true
        failure = null
        machine.scope.launch {
            val result = machine.actions.missions(connection, Missions.pause(mission, false))
            failure = (result as? SessionResult.Failure)?.missionMessage()
            asks = false
        }
    }
    Column(modifier.fillMaxWidth().testTag("project-paused")) {
        FlowRow(
            Modifier.fillMaxWidth(),
            Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "The project is paused.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = quietText,
            )
            Action(
                "Resume",
                "project-resume",
                enabled = connected && !asks,
                look = Look.TONAL,
                onClick = ::resume,
            )
        }
        failure?.let { MessageLine(it) }
    }
}
