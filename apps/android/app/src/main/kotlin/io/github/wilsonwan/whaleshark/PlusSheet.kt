package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.cardCorner

private const val DISABLED_ALPHA = 0.38f

/** Where a file for the message can come from. */
internal class FileSource(
    val name: String,
    val tag: String,
    val icon: ImageVector,
    val choose: () -> Unit,
)

internal fun fileSources(
    images: Boolean,
    camera: () -> Unit,
    photos: () -> Unit,
    files: () -> Unit,
) = buildList {
    if (images) {
        add(FileSource("Camera", "attach-camera", LineIcons.camera, camera))
        add(FileSource("Photos", "attach-photo", LineIcons.image, photos))
    }
    add(FileSource("Files", "attach-file", LineIcons.paperclip, files))
}

@Composable
internal fun PlusButton(tag: String, enabled: Boolean = true, press: () -> Unit) {
    Box(
        Modifier.size(touchTarget)
            .clip(CircleShape)
            .clickable(enabled, role = Role.Button, onClick = press)
            .testTag(tag)
            .semantics { contentDescription = "Add" },
        contentAlignment = Alignment.Center,
    ) {
        val color = LocalContentColor.current
        QuietDisc {
            Icon(
                LineIcons.plus,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = if (enabled) color else color.copy(alpha = DISABLED_ALPHA),
            )
        }
    }
}

/** The plus button with its sheet: the [sources] as large buttons, and the [rows] below them. */
@Composable
internal fun PlusMenu(
    open: Boolean,
    change: (Boolean) -> Unit,
    enabled: Boolean = true,
    sources: List<FileSource>,
    rows: @Composable ColumnScope.() -> Unit = {},
) {
    PlusButton("attach", enabled) { change(true) }
    if (!open) return
    Sheet("Add", { change(false) }, heading = false, middle = true) {
        SheetHeader("Add", LineIcons.x, "Close", "close-sheet") { change(false) }
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(start = sheetMargin, top = 8.dp, end = sheetMargin, bottom = 16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            if (sources.isNotEmpty())
                Row(
                    Modifier.fillMaxWidth().height(IntrinsicSize.Max),
                    Arrangement.spacedBy(8.dp),
                ) {
                    for (source in sources) LargeButton(source, Modifier.weight(1f).fillMaxHeight())
                }
            SheetGroup(content = rows)
        }
    }
}

@Composable
private fun LargeButton(source: FileSource, modifier: Modifier) =
    Column(
        modifier
            .clip(RoundedCornerShape(cardCorner))
            .clickable(role = Role.Button, onClick = source.choose)
            .rowFill()
            .testTag(source.tag)
            .heightIn(min = 88.dp)
            .padding(horizontal = 4.dp, vertical = 16.dp),
        Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Icon(source.icon, contentDescription = null, Modifier.size(24.dp))
        Text(
            source.name,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.labelLarge,
        )
    }

/** A row of the sheet of the plus button. */
@Composable
internal fun PlusRow(name: String, tag: String, icon: ImageVector, choose: () -> Unit) =
    SheetRow(name, tag, opens { choose() }, icon = { SheetIcon(icon) })

@Composable
internal fun SheetIcon(icon: ImageVector) =
    Icon(
        icon,
        contentDescription = null,
        Modifier.size(24.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
