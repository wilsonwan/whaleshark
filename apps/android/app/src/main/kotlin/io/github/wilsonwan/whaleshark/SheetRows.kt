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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.cardCorner
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal val sheetMargin = 14.dp
internal val rowPadding = 18.dp
private val rowHeight = 64.dp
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
            style = MaterialTheme.typography.titleLarge.copy(fontSize = 19.sp),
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
    icon: (@Composable () -> Unit)? = null,
    aside: (@Composable () -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = MaterialTheme.colorScheme
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    val base =
        if (plain) modifier.padding(horizontal = sheetMargin).clip(RoundedCornerShape(rowCorner))
        else modifier
    Row(
        touch
            .modifier(base.fillMaxWidth(), source)
            .testTag(tag)
            .rowFill(plain, pressed || focused)
            .heightIn(min = rowHeight)
            .padding(horizontal = rowPadding, vertical = 8.dp)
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
) {
    if (aside == null) {
        Box(modifier) { texts() }
        return
    }
    Layout(listOf(texts, aside), modifier) { (first, second), constraints ->
        val gap = 12.dp.roundToPx()
        val width = constraints.maxWidth
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val end = second.single()
        val wanted = first.single().maxIntrinsicWidth(constraints.maxHeight)
        val besides = wanted + gap + end.maxIntrinsicWidth(constraints.maxHeight) <= width
        val start = first.single().measure(loose)
        val placed = end.measure(loose)
        if (besides) {
            val height = maxOf(start.height, placed.height)
            layout(width, height) {
                start.placeRelative(0, (height - start.height) / 2)
                placed.placeRelative(width - placed.width, (height - placed.height) / 2)
            }
        } else
            layout(width, start.height + placed.height) {
                start.placeRelative(0, 0)
                placed.placeRelative(0, start.height)
            }
    }
}
