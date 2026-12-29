package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.agentMarks
import io.github.wilsonwan.whaleshark.theme.cardCorner
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal val touchTarget = 48.dp
internal val iconSize = 22.dp
private val chipTextWidth = 220.dp
private val buttonIconSize = 18.dp
private val buttonPadding = PaddingValues(horizontal = 18.dp, vertical = 8.dp)
private const val DISABLED_ALPHA = 0.38f

internal enum class Look {
    OUTLINED,
    FILLED,
    TONAL,
    DANGER,
}

@Composable
internal fun Action(
    text: String,
    tag: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    look: Look = Look.OUTLINED,
    icon: ImageVector? = null,
    onClick: () -> Unit,
) =
    Action(tag, enabled, look, modifier, onClick) {
        if (icon != null) {
            Icon(icon, contentDescription = null, Modifier.size(buttonIconSize))
            Spacer(Modifier.width(8.dp))
        }
        Text(text, textAlign = TextAlign.Center)
    }

@Composable
internal fun Action(
    tag: String,
    enabled: Boolean,
    look: Look,
    modifier: Modifier,
    onClick: () -> Unit,
    content: @Composable RowScope.() -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val color =
        when (look) {
            Look.OUTLINED -> colors.onSurface
            Look.FILLED -> colors.onPrimary
            Look.TONAL -> colors.onSurface
            Look.DANGER -> colors.error
        }
    val edge = if (look == Look.DANGER) colors.error else colors.outline
    val sized = modifier.padding(vertical = 2.dp).sizeIn(touchTarget, touchTarget).testTag(tag)
    if (look == Look.FILLED)
        Button(onClick, sized, enabled, contentPadding = buttonPadding, content = content)
    else if (look == Look.TONAL)
        Button(
            onClick,
            sized,
            enabled,
            colors =
                ButtonDefaults.buttonColors(
                    containerColor = fillColor(),
                    contentColor = color,
                ),
            contentPadding = buttonPadding,
            content = content,
        )
    else
        OutlinedButton(
            onClick,
            sized,
            enabled,
            colors = ButtonDefaults.outlinedButtonColors(contentColor = color),
            border = BorderStroke(1.dp, if (enabled) edge else colors.outlineVariant),
            contentPadding = buttonPadding,
            content = content,
        )
}

/**
 * The main action of a list, which floats over its rows. A [round] one shows only its [icon]. With
 * [refused], it can be pressed while it is not [enabled], and that answers instead of [onClick].
 */
@Composable
internal fun FloatingAction(
    text: String,
    tag: String,
    icon: ImageVector,
    enabled: Boolean = true,
    round: Boolean = false,
    refused: (() -> Unit)? = null,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val gray = colors.surfaceContainerHighest
    val quiet = colors.onSurfaceVariant
    Button(
        { if (enabled) onClick() else refused?.invoke() },
        if (round) Modifier.size(56.dp).testTag(tag).semantics { contentDescription = text }
        else Modifier.heightIn(min = 56.dp).testTag(tag),
        enabled || refused != null,
        colors =
            ButtonDefaults.buttonColors(
                containerColor = if (enabled) colors.primary else gray,
                contentColor = if (enabled) colors.onPrimary else quiet,
                disabledContainerColor = gray,
                disabledContentColor = quiet,
            ),
        elevation = ButtonDefaults.buttonElevation(4.dp, 4.dp, disabledElevation = 2.dp),
        contentPadding =
            if (round) PaddingValues() else PaddingValues(horizontal = 20.dp, vertical = 12.dp),
    ) {
        Icon(icon, contentDescription = null, Modifier.size(iconSize))
        if (!round) {
            Spacer(Modifier.width(10.dp))
            Text(text)
        }
    }
}

@Composable
internal fun IconAction(
    icon: ImageVector,
    label: String,
    tag: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    tint: Color = LocalContentColor.current,
    onClick: () -> Unit,
) {
    IconButton(
        onClick,
        modifier.size(touchTarget).testTag(tag).semantics { contentDescription = label },
        enabled,
    ) {
        Icon(
            icon,
            contentDescription = null,
            Modifier.size(iconSize),
            tint = if (enabled) tint else tint.copy(alpha = DISABLED_ALPHA),
        )
    }
}

/** The disc of a main action, such as Send, for a button that brings its own touch target. */
@Composable
internal fun Disc(
    enabled: Boolean,
    color: Color = MaterialTheme.colorScheme.primary,
    size: Dp = 36.dp,
    content: @Composable () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.size(size)
            .background(if (enabled) color else colors.surfaceContainerHighest, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        CompositionLocalProvider(
            LocalContentColor provides if (enabled) colors.onPrimary else colors.onSurfaceVariant,
            content = content,
        )
    }
}

@Composable
internal fun AgentIcon(agent: String, modifier: Modifier = Modifier, size: Dp = 20.dp) {
    val mark = agentMarks[agent]
    val own = ownColor(agent)
    Icon(
        (if (own == null) mark?.image else mark?.plain) ?: LineIcons.bot,
        contentDescription = null,
        modifier.size(size).testTag("agent-icon-$agent"),
        tint = own ?: if (mark?.tinted == false) Color.Unspecified else LocalContentColor.current,
    )
}

/**
 * A name with its value at the other end of the line, or under it where both do not fit. The value
 * is what is chosen now, and the [detail] is a sentence under them.
 */
@Composable
internal fun RowText(
    title: String,
    modifier: Modifier = Modifier,
    detail: String? = null,
    value: String? = null,
    detailLines: Int = 2,
    detailColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    titleLines: Int = 2,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier) {
        FlowRow(
            Modifier.fillMaxWidth(),
            Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                title,
                Modifier.padding(end = 12.dp),
                maxLines = titleLines,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            if (value != null)
                Text(value, color = muted, style = MaterialTheme.typography.bodyMedium)
        }
        if (detail != null)
            Text(
                detail,
                maxLines = detailLines,
                overflow = TextOverflow.Ellipsis,
                color = detailColor,
                style = MaterialTheme.typography.bodyMedium,
            )
    }
}

/** A row that opens a page or a sheet. */
@Composable
internal fun NavRow(
    title: String,
    tag: String,
    detail: String? = null,
    value: String? = null,
    enabled: Boolean = true,
    selected: Boolean = false,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    detailLines: Int = 2,
    detailColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    titleLines: Int = 2,
    quiet: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .clickable(enabled, role = Role.Button, onClick = onClick)
            .testTag(tag)
            .then(if (selected) Modifier.semantics { this.selected = true } else Modifier),
        color = if (selected) colors.surfaceBright else Color.Transparent,
        contentColor = if (enabled && !quiet) colors.onSurface else colors.onSurfaceVariant,
    ) {
        Row(
            Modifier.heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            if (leading != null) Box(Modifier.widthIn(min = 24.dp)) { leading() }
            RowText(title, Modifier.weight(1f), detail, value, detailLines, detailColor, titleLines)
            trailing?.invoke()
        }
    }
}

@Composable
internal fun NavRow(
    title: String,
    tag: String,
    icon: ImageVector,
    value: String? = null,
    enabled: Boolean = true,
    selected: Boolean = false,
    onClick: () -> Unit,
) =
    NavRow(
        title,
        tag,
        value = value,
        enabled = enabled,
        selected = selected,
        leading = {
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        onClick = onClick,
    )

@Composable
internal fun RowEnd(icon: ImageVector = LineIcons.chevronRight, description: String? = null) {
    Icon(
        icon,
        contentDescription = description,
        Modifier.size(20.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun Pill(
    selected: Boolean,
    enabled: Boolean,
    filled: Boolean = false,
    content: @Composable RowScope.() -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        shape = CircleShape,
        color =
            when {
                selected -> colors.primaryContainer
                filled -> fillColor()
                else -> Color.Transparent
            },
        contentColor = if (enabled) colors.onSurface else colors.onSurfaceVariant,
        border =
            if (filled) null
            else BorderStroke(1.dp, if (selected) colors.primary else colors.outlineVariant),
    ) {
        ProvideTextStyle(MaterialTheme.typography.labelLarge) {
            Row(
                Modifier.heightIn(min = 32.dp).padding(horizontal = 10.dp, vertical = 4.dp),
                Arrangement.spacedBy(6.dp),
                Alignment.CenterVertically,
                content,
            )
        }
    }
}

@Composable
private fun PillText(text: String) =
    Text(
        text,
        Modifier.widthIn(max = chipTextWidth),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )

/** A small pill with a touch target of full height around it. */
@Composable
internal fun Chip(
    text: String,
    tag: String,
    modifier: Modifier = Modifier,
    label: String = text,
    icon: (@Composable () -> Unit)? = null,
    removes: Boolean = false,
    opens: Boolean = false,
    selected: Boolean = false,
    enabled: Boolean = true,
    filled: Boolean = false,
    onClick: () -> Unit,
) {
    Box(
        modifier
            .sizeIn(touchTarget, touchTarget)
            .clip(CircleShape)
            .clickable(enabled, role = Role.Button, onClick = onClick)
            .testTag(tag)
            .semantics {
                contentDescription = if (removes) "Remove filter: $label" else label
                this.selected = selected
            },
        contentAlignment = Alignment.Center,
    ) {
        Pill(selected, enabled, filled) {
            icon?.invoke()
            PillText(text)
            val end = if (removes) LineIcons.x else LineIcons.chevronDown
            if (removes || opens)
                Icon(
                    end,
                    contentDescription = null,
                    Modifier.size(14.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
        }
    }
}

/** One of several choices, of which one holds. The [mark] is a short muted word after the name. */
@Composable
internal fun ChoiceChip(
    text: String,
    tag: String,
    selected: Boolean,
    enabled: Boolean = true,
    mark: String? = null,
    choose: () -> Unit,
) {
    Box(
        Modifier.sizeIn(touchTarget, touchTarget)
            .clip(CircleShape)
            .selectable(selected, enabled, Role.RadioButton, onClick = choose)
            .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        Pill(selected, enabled) {
            PillText(text)
            if (mark != null)
                Text(
                    mark,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.labelSmall,
                )
        }
    }
}

/** One of several choices in the header, under the search field. */
@Composable
internal fun HeaderChip(
    text: String,
    tag: String,
    selected: Boolean,
    icon: (@Composable () -> Unit)? = null,
    label: String = text,
    role: Role = Role.RadioButton,
    choose: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.sizeIn(touchTarget, touchTarget)
            .clip(CircleShape)
            .selectable(selected, role = role, onClick = choose)
            .testTag(tag)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            shape = CircleShape,
            color = if (selected) colors.primary else fillColor(),
            contentColor = if (selected) colors.onPrimary else colors.onSurface,
        ) {
            Row(
                Modifier.heightIn(min = 38.dp).padding(horizontal = 14.dp, vertical = 4.dp),
                Arrangement.spacedBy(6.dp),
                Alignment.CenterVertically,
            ) {
                ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                    icon?.invoke()
                    PillText(text)
                }
            }
        }
    }
}

internal class Segment(val text: String, val tag: String, val icon: ImageVector? = null)

/**
 * A few choices in one bar that fills the width, of which one holds; [quiet] draws no bar. With
 * [fit] a longer word gets a wider part, so that each fits on one line in a narrow bar. With
 * [stacks] the choices are under each other where the text is large.
 */
@Composable
internal fun Segments(
    segments: List<Segment>,
    selected: Int,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    quiet: Boolean = false,
    fit: Boolean = false,
    stacks: Boolean = false,
    choose: (Int) -> Unit,
) {
    val stacked = stacks && LocalDensity.current.fontScale > LARGE_TEXT
    val bar =
        modifier
            .fillMaxWidth()
            .background(
                if (quiet) Color.Transparent else LocalLookColors.current.track ?: fillColor(),
                if (stacked) RoundedCornerShape(cardCorner) else CircleShape,
            )
    val part: @Composable (Int, Modifier) -> Unit = { index, room ->
        SegmentPart(segments[index], index == selected, room, enabled, quiet) { choose(index) }
    }
    if (stacked)
        Column(bar.selectableGroup().padding(4.dp), Arrangement.spacedBy(4.dp)) {
            segments.indices.forEach { part(it, Modifier.fillMaxWidth()) }
        }
    else
        Row(
            bar.height(IntrinsicSize.Min).selectableGroup().padding(4.dp),
            Arrangement.spacedBy(4.dp),
        ) {
            segments.forEachIndexed { index, segment ->
                val share = if (fit) segment.text.length + 6f else 1f
                part(index, Modifier.weight(share).fillMaxHeight())
            }
        }
}

@Composable
private fun SegmentPart(
    segment: Segment,
    holds: Boolean,
    modifier: Modifier,
    enabled: Boolean,
    quiet: Boolean,
    choose: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        modifier
            .heightIn(min = touchTarget)
            .clip(CircleShape)
            .selectable(holds, enabled, Role.RadioButton, onClick = choose)
            .testTag(segment.tag),
        CircleShape,
        when {
            !holds -> Color.Transparent
            quiet -> fillColor()
            else -> LocalLookColors.current.raised
        },
        if (holds) colors.onSurface else colors.onSurfaceVariant,
        shadowElevation = if (holds && !quiet) 1.dp else 0.dp,
    ) {
        Row(
            Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            Alignment.CenterVertically,
        ) {
            segment.icon?.let { Icon(it, contentDescription = null, Modifier.size(18.dp)) }
            Text(
                segment.text,
                Modifier.weight(1f, fill = false),
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.labelLarge,
            )
        }
    }
}

@Composable
internal fun ToggleChip(
    text: String,
    tag: String,
    icon: ImageVector?,
    checked: Boolean,
    enabled: Boolean = true,
    toggle: (Boolean) -> Unit,
) {
    Box(
        Modifier.sizeIn(touchTarget, touchTarget)
            .clip(CircleShape)
            .toggleable(checked, enabled, Role.Switch, onValueChange = toggle)
            .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        Pill(checked, enabled) {
            icon?.let { Icon(it, contentDescription = null, Modifier.size(16.dp)) }
            PillText(text)
        }
    }
}

/**
 * One line that says what is wrong or offered, with the action for it. With more than two
 * [maxLines] the action stands below large text.
 */
@Composable
internal fun SlimLine(
    text: String,
    action: String,
    tag: String,
    icon: ImageVector? = null,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    dismiss: (() -> Unit)? = null,
    dismissTag: String = "dismiss-$tag",
    announced: Boolean = false,
    enabled: Boolean = true,
    above: Dp = 8.dp,
    /** Stands below the [text] and is never cut. */
    under: String? = null,
    maxLines: Int = 2,
    onClick: () -> Unit,
) {
    val spoken = Modifier.semantics { if (announced) liveRegion = LiveRegionMode.Polite }
    val isBelow = maxLines > 2 && LocalDensity.current.fontScale > LARGE_TEXT
    val chip = @Composable { Chip(action, tag, enabled = enabled, onClick = onClick) }
    Row(
        Modifier.fillMaxWidth()
            .padding(start = 16.dp, top = above, end = if (dismiss == null) 16.dp else 4.dp),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        if (icon != null) Icon(icon, contentDescription = null, Modifier.size(18.dp), tint = color)
        Column(Modifier.weight(1f)) {
            Text(
                text,
                spoken,
                maxLines = maxLines,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
            )
            if (under != null)
                Text(
                    under,
                    spoken,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            if (isBelow) chip()
        }
        if (!isBelow) chip()
        if (dismiss != null) IconAction(LineIcons.x, "Dismiss", dismissTag, onClick = dismiss)
    }
}
