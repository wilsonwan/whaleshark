package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.cardCorner
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal fun rowActionNames(names: List<String>): List<String> {
    val spoken = names.map { revealHidden(it).text }
    val counts = spoken.groupingBy { it }.eachCount()
    return spoken.mapIndexed { index, name ->
        if (counts.getValue(name) > 1) "$name, row ${index + 1}" else name
    }
}

internal val sheetMargin = 14.dp
internal val rowPadding = 18.dp
private val rowHeight = 64.dp

/** The space around a row without a fill of its own, and around the text in it. */
internal class RowRoom(val margin: PaddingValues, val text: PaddingValues)

internal val LocalRowRoom = staticCompositionLocalOf {
    RowRoom(PaddingValues(horizontal = sheetMargin), PaddingValues(horizontal = rowPadding))
}

/** Lines something up with the text of the rows without a fill. */
@Composable
internal fun Modifier.rowRoom() = LocalRowRoom.current.let { padding(it.margin).padding(it.text) }

private const val DISABLED_ALPHA = 0.5f

/** The buttonless title of a page in a sheet, with one button before it. */
@Composable
internal fun SheetHeader(
    title: String,
    icon: ImageVector,
    label: String,
    tag: String,
    leave: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconAction(icon, label, tag, onClick = leave)
        Text(
            title,
            Modifier.weight(1f).semantics { heading() },
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.titleLarge,
        )
        Spacer(Modifier.size(touchTarget))
    }
}

/** Rows of a sheet that belong together, on one fill. */
@Composable
internal fun SheetGroup(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(cardCorner)),
        Arrangement.spacedBy(2.dp),
        content = content,
    )
}

/** What a touch on a row does. */
internal class RowTouch(
    val enabled: Boolean,
    val modifier: Modifier.(MutableInteractionSource) -> Modifier,
)

internal fun chooses(selected: Boolean, enabled: Boolean = true, choose: () -> Unit) =
    RowTouch(enabled) { selectable(selected, it, null, enabled, Role.RadioButton, choose) }

internal fun toggles(checked: Boolean, enabled: Boolean = true, toggle: (Boolean) -> Unit) =
    RowTouch(enabled) { toggleable(checked, it, null, enabled, Role.Switch, toggle) }

internal fun opens(enabled: Boolean = true, open: () -> Unit) =
    RowTouch(enabled) { clickable(it, null, enabled, role = Role.Button, onClick = open) }

/** The fill of a row in a group. A [plain] one has a fill only while it is pressed. */
@Composable
internal fun Modifier.rowFill(plain: Boolean = false, active: Boolean = false): Modifier {
    val look = LocalLookColors.current
    return background(
        when {
            active -> look.quiet
            plain -> Color.Transparent
            else -> look.group
        }
    )
}

/**
 * A row of a sheet: a name with a muted line under it. The [mark] is a short muted word after the
 * name, and [aside] is at the end of the row, or under the name where there is no room for both. A
 * selected row has its name in the accent colour and a check mark.
 */
@Composable
internal fun SheetRow(
    name: String,
    tag: String,
    touch: RowTouch,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    plain: Boolean = false,
    mark: String? = null,
    detail: String? = null,
    detailLines: Int = Int.MAX_VALUE,
    height: Dp = rowHeight,
    icon: (@Composable () -> Unit)? = null,
    aside: (@Composable () -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = MaterialTheme.colorScheme
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    val room = LocalRowRoom.current
    val base =
        if (plain) modifier.padding(room.margin).clip(RoundedCornerShape(rowCorner)) else modifier
    Row(
        touch
            .modifier(base.fillMaxWidth(), source)
            .testTag(tag)
            .rowFill(plain, pressed || focused)
            .heightIn(min = height)
            .padding(if (plain) room.text else PaddingValues(horizontal = rowPadding))
            .padding(vertical = 8.dp)
            .alpha(if (touch.enabled) 1f else DISABLED_ALPHA),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        icon?.invoke()
        Beside(
            Modifier.weight(1f),
            {
                Column {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        CompositionLocalProvider(
                            LocalContentColor provides
                                if (selected) colors.primary else colors.onSurface
                        ) {
                            ProvideTextStyle(
                                MaterialTheme.typography.bodyLarge.copy(
                                    fontWeight =
                                        if (selected) FontWeight.Medium else FontWeight.Normal
                                )
                            ) {
                                Box(Modifier.alignByBaseline()) { Revealed(name) }
                            }
                        }
                        if (mark != null)
                            Text(
                                mark,
                                Modifier.alignByBaseline(),
                                color = colors.onSurfaceVariant,
                                style = MaterialTheme.typography.bodyMedium,
                            )
                    }
                    if (detail != null)
                        CompositionLocalProvider(
                            LocalContentColor provides colors.onSurfaceVariant
                        ) {
                            ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                                Revealed(detail, detailLines)
                            }
                        }
                }
            },
            aside,
        )
        if (selected)
            Icon(
                LineIcons.check,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = colors.primary,
            )
        trailing?.invoke(this)
    }
}

/**
 * Puts [aside] at the end of the line of [texts], or under them when both do not fit in one line.
 */
@Composable
private fun Beside(
    modifier: Modifier,
    texts: @Composable () -> Unit,
    aside: (@Composable () -> Unit)?,
) =
    FlowRow(
        modifier,
        Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Box(if (aside == null) Modifier else Modifier.padding(end = 12.dp)) { texts() }
        aside?.invoke()
    }
