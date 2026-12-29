package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

/** The project of the [session] when it is archived, so that nothing can be sent there. */
internal fun DirectorySnapshot.archivedProjectOf(session: String): String? =
    missionOf(session)?.mission?.takeIf { mission(it)?.archivedAt != null }

/** Stands in the place of the message box while the [project] is archived. */
@Composable
internal fun ArchivedBar(sessions: MachineSessions, project: String, connected: Boolean) {
    val desk = sessions.missions.desk(project)
    var failure by remember(desk) { mutableStateOf<String?>(null) }
    val colors = MaterialTheme.colorScheme
    Surface(
        Modifier.fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .testTag("archived-bar"),
        shape = boxShape,
        color = LocalLookColors.current.box,
        border = BorderStroke(1.dp, LocalLookColors.current.boxLine),
    ) {
        OnBox {
            Column(Modifier.padding(start = 16.dp, top = 2.dp, end = 4.dp, bottom = 2.dp)) {
                FlowRow(
                    Modifier.fillMaxWidth(),
                    Arrangement.SpaceBetween,
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        Modifier.heightIn(min = touchTarget).padding(end = 12.dp),
                        Arrangement.spacedBy(10.dp),
                        Alignment.CenterVertically,
                    ) {
                        Icon(
                            LineIcons.archive,
                            contentDescription = null,
                            Modifier.size(18.dp),
                            tint = colors.onSurfaceVariant,
                        )
                        Text(
                            "This project is archived.",
                            color = colors.onSurfaceVariant,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    Action(
                        "Bring back",
                        "bar-bring-back",
                        enabled = connected && !desk.busy,
                        look = Look.TONAL,
                    ) {
                        failure = null
                        desk.act(Missions.archive(project, false), failed = { failure = it })
                    }
                }
                failure?.let {
                    Column(Modifier.padding(end = 12.dp, bottom = 10.dp)) { MessageLine(it) }
                }
            }
        }
    }
}
