package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The project of the [session] when it is archived, so that nothing can be sent there. */
internal fun DirectorySnapshot.archivedProjectOf(session: String): String? =
    missionOf(session)?.mission?.takeIf { mission(it)?.archivedAt != null }

/** Stands in the place of the message box while the [project] is archived. */
@Composable
internal fun ArchivedBar(sessions: MachineSessions, project: String, connected: Boolean) {
    val desk = sessions.missions.desk(project)
    var failure by remember(desk) { mutableStateOf<String?>(null) }
    BarBox("archived-bar") {
        BarLine(
            PROJECT_ARCHIVED_LINE,
            LineIcons.archive,
            "Bring back",
            "bar-bring-back",
            connected && !desk.busy,
        ) {
            failure = null
            desk.act(Missions.archive(project, false), failed = { failure = it })
        }
        failure?.let {
            Column(Modifier.padding(end = 12.dp, bottom = 10.dp)) { MessageLine(it) }
        }
    }
}
