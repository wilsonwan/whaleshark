package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlinx.coroutines.withContext

private class FoundIcon(val path: String, val image: ImageBitmap)

private class FoundIcons(val found: List<FoundIcon>, val failure: String? = null)

private suspend fun StartPlace.pictures(): FoundIcons =
    when (val read = sessions.actions.iconChoices(connection, project.id)) {
        is SessionResult.Failure -> FoundIcons(emptyList(), read.projectMessage())
        is SessionResult.Success ->
            FoundIcons(
                withContext(sessions.worker) {
                    read.value.mapNotNull { choice ->
                        decodeIcon(choice.data)?.let { FoundIcon(choice.path, it) }
                    }
                }
            )
    }

/** The pictures of the project that may be its icon, and its letter. */
@Composable
internal fun ProjectIconSheet(place: StartPlace, close: () -> Unit, choose: (String) -> Unit) {
    val data = place.project.data
    val pictures by
        produceState<FoundIcons?>(null, place.connection, place.project.id) {
            value = place.pictures()
        }
    val read = pictures
    val now = data.icon ?: read?.found?.firstOrNull()?.path ?: LETTER_ICON
    Sheet("Icon", close) {
        if (read == null)
            return@Sheet LinearProgressIndicator(Modifier.fillMaxWidth().padding(20.dp))
        read.failure?.let { Box(Modifier.padding(horizontal = 20.dp)) { MessageLine(it) } }
        FlowRow(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(16.dp)
                .selectableGroup()
                .testTag("icon-choices"),
            Arrangement.spacedBy(8.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            for (picture in read.found) IconOption(picture.path, now, data.name, picture.image) {
                close()
                choose(picture.path)
            }
            IconOption(LETTER_ICON, now, data.name, null) {
                close()
                choose(LETTER_ICON)
            }
        }
    }
}

@Composable
private fun IconOption(
    path: String,
    now: String,
    project: String,
    image: ImageBitmap?,
    choose: () -> Unit,
) {
    val selected = path == now
    val words = if (image == null) "The letter ${tileLetter(project)}" else path.marked()
    Box(
        Modifier.size(64.dp)
            .clip(RoundedCornerShape(rowCorner))
            .background(
                if (selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent
            )
            .selectable(selected, role = Role.RadioButton, onClick = choose)
            .testTag("icon-$path")
            .semantics { contentDescription = words },
        Alignment.Center,
    ) {
        ProjectIcon(project, size = 40.dp, image = image)
    }
}
