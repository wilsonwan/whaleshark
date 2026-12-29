package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE

/** Says why nothing goes on in the project [mission], and lets it go on. */
@Composable
internal fun ProjectPausedNote(
    machine: MachineSessions,
    mission: String,
    modifier: Modifier = Modifier,
) {
    val acts = machine.suggestions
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
            if (MISSION_PAUSE in machine.missions.threads.features)
                Action(
                    "Resume",
                    "project-resume",
                    enabled = acts.connected && !acts.resuming(mission),
                    look = Look.TONAL,
                ) {
                    acts.resume(mission)
                }
        }
        acts.resumeFailure(mission)?.let { MessageLine(it) }
    }
}
