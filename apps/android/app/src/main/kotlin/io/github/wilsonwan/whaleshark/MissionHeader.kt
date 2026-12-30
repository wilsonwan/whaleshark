package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.projectsIcon

/** The page over the chat with a coordinator that says how its project goes. */
internal const val OVERVIEW = "overview"

/** The project whose coordinator [row] is. */
internal fun DirectorySnapshot.coordinatedBy(row: SessionRow?): EntityData.Mission? =
    (row?.owner as? MissionOf)
        ?.takeIf { it.part == null && it.session == row.id }
        ?.let { mission(it.mission) }
        ?.takeIf { it.session == null || it.session == row.id }

@Composable
internal fun projectPress(
    connection: String?,
    id: String,
    mission: EntityData.Mission,
): TitlePress? {
    val settings = LocalSettingsPlace.current
    if (connection == null || settings == null) return null
    val mark =
        when {
            mission.archivedAt != null -> TitleMark(LineIcons.archive, "archived")
            mission.pausedAt != null -> TitleMark(LineIcons.pause, "paused")
            else -> null
        }
    return TitlePress("open the settings of the project", mark) {
        settings.openSettings(connection, id)
    }
}

private val ROOMY = 240.dp

/** Whether the header has so little room for the size of the text that only the words matter. */
@Composable
internal fun tightHeader() =
    LocalWindowInfo.current.containerDpSize.width / LocalDensity.current.fontScale < ROOMY

internal fun overviewAction(mission: EntityData.Mission?, open: () -> Unit) =
    HeaderAction(OVERVIEW) { shape -> OverviewButton(mission, shape, open) }

@Composable
private fun OverviewButton(mission: EntityData.Mission?, shape: Shape, open: () -> Unit) {
    val waits = mission?.needsYou?.takeIf { it > 0 && mission.archivedAt == null }
    val beside = LocalOverviewSwitch.current
    val close = beside?.close
    val active = close != null
    val colors = MaterialTheme.colorScheme
    HeaderSurface(
        close ?: open,
        Modifier.heightIn(min = touchTarget),
        (if (beside == null) Modifier else Modifier.focusRequester(beside.focus).focusable())
            .testTag("project-overview")
            .semantics {
                contentDescription =
                    listOfNotNull(OVERVIEW_TITLE, waits?.let { "$it for you" }).joinToString()
                if (beside != null) stateDescription = if (active) "Open" else "Closed"
            },
        enabled = true,
        shape,
        if (active) colors.primaryContainer else fillColor(),
        if (active) colors.primary else colors.onSurface,
    ) {
        Row(
            Modifier.padding(horizontal = 14.dp),
            Arrangement.spacedBy(6.dp),
            Alignment.CenterVertically,
        ) {
            if (tightHeader() || (beside != null && LocalDensity.current.fontScale > LARGE_TEXT))
                Icon(projectsIcon, contentDescription = null, Modifier.size(iconSize))
            else Text(OVERVIEW_TITLE, maxLines = 1, style = MaterialTheme.typography.labelLarge)
            if (waits != null) CountOf(waits)
        }
    }
}

/** How many things wait for the person. */
@Composable
internal fun CountOf(count: Long) =
    Text(
        "$count",
        color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
        maxLines = 1,
        style = MaterialTheme.typography.labelLarge,
    )

/** The first folder of [mission] that can be named, which its private one never is. */
internal fun DirectorySnapshot.folderOf(mission: Mission): String? =
    mission.plan.folders.mapNotNull(::project).find { !it.withoutFolder }?.name?.oneLine()

/** What stands under the title of a session of a project. */
internal fun DirectorySnapshot.missionLine(owner: MissionOf, session: String): String {
    val mission = mission(owner.mission) ?: return OF_PROJECT
    if (owner.part != null || owner.session != session) return mission.name
    return mission.line
}
