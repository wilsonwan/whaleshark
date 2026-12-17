package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val MachineIcon.label
    get() =
        when (this) {
            MachineIcon.SERVER -> "Server"
            MachineIcon.CLOUD -> "Cloud"
            MachineIcon.DESKTOP -> "Desktop"
            MachineIcon.LAPTOP -> "Laptop"
            MachineIcon.MINI_PC -> "Mini PC"
            MachineIcon.WORKSTATION -> "Workstation"
            MachineIcon.LINUX -> "Linux"
            MachineIcon.BOARD -> "Raspberry Pi or other board"
            MachineIcon.CONTAINER -> "Container"
        }

private val MachineIcon.image
    get() =
        when (this) {
            MachineIcon.SERVER -> LineIcons.server
            MachineIcon.CLOUD -> LineIcons.cloud
            MachineIcon.DESKTOP -> LineIcons.monitor
            MachineIcon.LAPTOP -> LineIcons.laptop
            MachineIcon.MINI_PC -> LineIcons.miniPc
            MachineIcon.WORKSTATION -> LineIcons.pcCase
            MachineIcon.LINUX -> LineIcons.penguin
            MachineIcon.BOARD -> LineIcons.circuitBoard
            MachineIcon.CONTAINER -> LineIcons.container
        }

/** As high as a line of the text beside it, at every text size. */
@Composable
internal fun ConnectionIcon(icon: MachineIcon, modifier: Modifier = Modifier) {
    val size = with(LocalDensity.current) { LocalTextStyle.current.fontSize.toDp() * 1.25f }
    Icon(icon.image, contentDescription = null, modifier.size(size).testTag("icon-${icon.wire}"))
}

private val choiceWidth = 100.dp
private const val MAX_COLUMNS = 5

/** An empty [value] is the detected icon. */
@Composable
internal fun IconField(value: String, detected: MachineIcon, choose: (String) -> Unit) {
    Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Icon", style = MaterialTheme.typography.titleSmall)
        IconChoice(value.isEmpty(), "icon-automatic", Modifier.fillMaxWidth(), { choose("") }) {
            Row(
                Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                ConnectionIcon(detected)
                Text("Automatic (${detected.label})")
            }
        }
        BoxWithConstraints {
            val scale = LocalDensity.current.fontScale
            val columns = (maxWidth / (choiceWidth * scale)).toInt().coerceIn(1, MAX_COLUMNS)
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (row in MachineIcon.entries.chunked(columns)) {
                    Row(Modifier.height(IntrinsicSize.Min), Arrangement.spacedBy(8.dp)) {
                        for (icon in row) IconChoice(
                            value == icon.wire,
                            "choose-${icon.wire}",
                            Modifier.weight(1f).fillMaxHeight(),
                            { choose(icon.wire) },
                        ) {
                            Column(
                                Modifier.padding(horizontal = 4.dp, vertical = 10.dp),
                                Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
                                Alignment.CenterHorizontally,
                            ) {
                                ConnectionIcon(icon)
                                Text(
                                    icon.label,
                                    textAlign = TextAlign.Center,
                                    style = MaterialTheme.typography.labelMedium,
                                )
                            }
                        }
                        repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun IconChoice(
    chosen: Boolean,
    tag: String,
    modifier: Modifier,
    choose: () -> Unit,
    content: @Composable () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val shape = MaterialTheme.shapes.medium
    Surface(
        modifier
            .heightIn(min = 48.dp)
            .clip(shape)
            .selectable(chosen, role = Role.RadioButton, onClick = choose)
            .testTag(tag),
        shape = shape,
        color = if (chosen) colors.secondaryContainer else colors.surfaceContainerLow,
        contentColor = if (chosen) colors.onSecondaryContainer else colors.onSurfaceVariant,
        border = BorderStroke(1.dp, if (chosen) colors.primary else colors.outlineVariant),
        content = content,
    )
}
