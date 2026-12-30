package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FOLDER_CUSTOM_ICONS
import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.LETTER_ICON
import io.github.wilsonwan.whaleshark.protocol.folderMarkColors
import io.github.wilsonwan.whaleshark.protocol.projectIconTypes
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlinx.coroutines.withContext

private class FoundIcons(val images: Map<String, ImageBitmap>, val failure: String? = null)

private suspend fun StartPlace.pictures(): FoundIcons =
    when (val read = sessions.actions.iconChoices(connection, project.id)) {
        is SessionResult.Failure -> FoundIcons(emptyMap(), read.projectMessage())
        is SessionResult.Success ->
            withContext(sessions.worker) {
                FoundIcons(
                    buildMap {
                        for (choice in read.value) {
                            if (choice.type !in projectIconTypes) continue
                            decodeIcon(choice.data)?.let { put(choice.path, it) }
                        }
                    }
                )
            }
    }

@Composable
internal fun ProjectIconSheet(
    places: List<StartPlace>,
    draft: FolderIconDraft,
    saving: Boolean,
    close: () -> Unit,
    save: (FolderIconChoice) -> Unit,
) {
    val lead = places.firstOrNull()
    val marks = places.isNotEmpty() && places.all { FOLDER_CUSTOM_ICONS in it.connection.features }
    val active = if (marks) draft.part else IconPart.PICTURES
    var attempt by remember { mutableIntStateOf(0) }
    val read =
        key(lead?.connection, lead?.project?.id, attempt) {
            produceState<FoundIcons?>(null) { value = lead?.pictures() }.value
        }
    val pictures = read?.images.orEmpty()
    val choice = draft.selection(active, pictures.keys)
    val current =
        draft.path
            ?: if (draft.saved.mark == null) pictures.keys.firstOrNull() ?: LETTER_ICON else null
    val dismiss = { if (!saving) close() }
    Sheet("Change icon", dismiss, tall = true, heading = false) {
        Column(
            Modifier.fillMaxSize().onPreviewKeyEvent {
                if (it.key != Key.Escape) false
                else {
                    if (it.type == KeyEventType.KeyUp) dismiss()
                    true
                }
            }
        ) {
            IconPreview(draft, active, choice?.mark, current?.let { pictures[it] }, lead)
            if (marks)
                IconSections(active, !saving) {
                    draft.part = it
                    draft.failure = null
                }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                key(active) {
                    if (active == IconPart.PICTURES) {
                        PictureChoices(read, draft.name, current, !saving, { attempt++ }) {
                            draft.path = it
                        }
                    } else FolderMarkPicker(draft, active, !saving, choice != null)
                }
            }
            val problem = if (lead == null) "Reconnect to save this icon." else draft.failure
            if (problem != null)
                Box(
                    Modifier.heightIn(max = 72.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp)
                ) {
                    MessageLine(problem)
                }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                Arrangement.spacedBy(12.dp, Alignment.End),
            ) {
                Action("Cancel", "cancel-icon", enabled = !saving, onClick = dismiss)
                Action(
                    if (saving) "Saving…" else "Save",
                    "save-icon",
                    enabled = !saving && lead != null && choice != null,
                    look = Look.FILLED,
                ) {
                    if (choice != null) save(choice)
                }
            }
        }
    }
}

private fun FolderMark.description() =
    when (this) {
        is FolderMark.Emoji -> value
        is FolderMark.Symbol ->
            listOfNotNull(folderPictures[name]?.label, folderMarkColors.getOrNull(color)?.name)
                .joinToString(" · ")
        is FolderMark.Initials ->
            listOfNotNull(value, folderMarkColors.getOrNull(color)?.name).joinToString(" · ")
    }

@Composable
private fun IconPreview(
    draft: FolderIconDraft,
    active: IconPart,
    selected: FolderMark?,
    picture: ImageBitmap?,
    lead: StartPlace?,
) {
    val pictures = active == IconPart.PICTURES
    val path = draft.path
    val mark = if (pictures && path == null) draft.saved.mark else selected
    val description =
        when {
            mark != null -> mark.description()
            !pictures -> "Choose an icon"
            path == null -> "Automatic"
            path == LETTER_ICON -> "The first letter"
            else -> path.marked()
        }
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .testTag("icon-preview")
            .semantics { liveRegion = LiveRegionMode.Polite },
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        if (
            lead != null &&
                pictures &&
                picture == null &&
                mark == null &&
                path != LETTER_ICON &&
                path == draft.saved.path &&
                lead.project.data.iconChoice == draft.saved
        )
            ProjectMark(lead.sessions, lead.project.id, draft.name, size = 40.dp)
        else ProjectIcon(draft.name, size = 40.dp, image = picture.takeIf { pictures }, mark = mark)
        Column {
            Text(
                draft.name.marked(),
                Modifier.semantics { heading() },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                description,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

internal fun Modifier.iconOption(selected: Boolean, enabled: Boolean, choose: () -> Unit) =
    onPreviewKeyEvent {
        if (it.key != Key.Spacebar && it.key != Key.Enter && it.key != Key.NumPadEnter) false
        else {
            if (enabled && it.type == KeyEventType.KeyUp) choose()
            true
        }
    }
    .selectable(selected, enabled, Role.RadioButton, onClick = choose)

@Composable
private fun IconSections(active: IconPart, enabled: Boolean, choose: (IconPart) -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 12.dp)
            .selectableGroup(),
        horizontalArrangement = Arrangement.Center,
    ) {
        for (part in IconPart.entries) {
            val selected = part == active
            Box(
                Modifier.heightIn(min = touchTarget)
                    .clip(CircleShape)
                    .iconOption(selected, enabled) { choose(part) }
                    .testTag(part.tag),
                Alignment.Center,
            ) {
                Text(
                    part.label,
                    Modifier.background(
                            if (selected) colors.secondaryContainer else Color.Transparent,
                            CircleShape,
                        )
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    color = if (selected) colors.onSecondaryContainer else colors.onSurfaceVariant,
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

@Composable
private fun PictureChoices(
    read: FoundIcons?,
    name: String,
    current: String?,
    enabled: Boolean,
    retry: () -> Unit,
    choose: (String) -> Unit,
) {
    val pictures = read?.images.orEmpty()
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
        when {
            read == null ->
                LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = 8.dp))
            read.failure != null -> {
                MessageLine(read.failure)
                Action("Try again", "retry-icons", enabled = enabled, onClick = retry)
            }
            pictures.isEmpty() ->
                Text(
                    "There is no picture in this folder that can be used as its icon. Add a logo or an app icon to see it here."
                )
        }
        FlowRow(
            Modifier.fillMaxWidth().selectableGroup().testTag("icon-choices"),
            Arrangement.spacedBy(8.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            for (path in pictures.keys + LETTER_ICON) {
                val letter = path == LETTER_ICON
                val label = if (letter) "The letter ${tileLetter(name)}" else path.marked()
                val selected = path == current
                Column(Modifier.width(112.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        Modifier.size(64.dp)
                            .clip(RoundedCornerShape(rowCorner))
                            .background(
                                if (selected) MaterialTheme.colorScheme.secondaryContainer
                                else Color.Transparent
                            )
                            .iconOption(selected, enabled) { choose(path) }
                            .testTag("icon-$path")
                            .semantics { contentDescription = label },
                        Alignment.Center,
                    ) {
                        ProjectIcon(name, size = 40.dp, image = pictures[path])
                    }
                    Text(
                        if (letter) "The first letter" else label,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}
