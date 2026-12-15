package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.agentMarks

internal val touchTarget = 48.dp
private val iconSize = 22.dp
private val buttonIconSize = 18.dp
private val buttonPadding = PaddingValues(horizontal = 18.dp, vertical = 8.dp)
private const val DISABLED_ALPHA = 0.38f

internal enum class Look {
    OUTLINED,
    FILLED,
    DANGER,
}

@Composable
internal fun Action(
    text: String,
    tag: String,
    enabled: Boolean = true,
    look: Look = Look.OUTLINED,
    icon: ImageVector? = null,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val color =
        when (look) {
            Look.OUTLINED -> colors.onSurface
            Look.FILLED -> colors.onPrimary
            Look.DANGER -> colors.error
        }
    val content: @Composable RowScope.() -> Unit = {
        if (icon != null) {
            Icon(icon, contentDescription = null, Modifier.size(buttonIconSize))
            Spacer(Modifier.width(8.dp))
        }
        Text(text)
    }
    val sized = modifier.padding(vertical = 2.dp).sizeIn(touchTarget, touchTarget).testTag(tag)
    if (look == Look.FILLED)
        Button(onClick, sized, enabled, contentPadding = buttonPadding, content = content)
    else
        OutlinedButton(
            onClick,
            sized,
            enabled,
            colors = ButtonDefaults.outlinedButtonColors(contentColor = color),
            border = BorderStroke(1.dp, if (enabled) colors.outline else colors.outlineVariant),
            contentPadding = buttonPadding,
            content = content,
        )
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
    content: @Composable () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.size(36.dp)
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
internal fun AgentIcon(agent: String, size: Dp = 20.dp, modifier: Modifier = Modifier) {
    val mark = agentMarks[agent]
    Icon(
        mark?.image ?: LineIcons.bot,
        contentDescription = null,
        modifier.size(size).testTag("agent-icon-$agent"),
        tint = if (mark?.tinted == false) Color.Unspecified else LocalContentColor.current,
    )
}

/** A row that opens a page or a sheet. */
@Composable
internal fun NavRow(
    title: String,
    tag: String,
    detail: String? = null,
    enabled: Boolean = true,
    selected: Boolean = false,
    leading: (@Composable () -> Unit)? = null,
    trailing: @Composable () -> Unit = {
        Icon(
            LineIcons.chevronRight,
            contentDescription = null,
            Modifier.size(20.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    },
    onClick: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        Modifier.fillMaxWidth()
            .clickable(enabled, role = Role.Button, onClick = onClick)
            .testTag(tag)
            .then(if (selected) Modifier.semantics { this.selected = true } else Modifier),
        color = if (selected) colors.secondaryContainer else Color.Transparent,
        contentColor = if (enabled) colors.onSurface else colors.onSurfaceVariant,
    ) {
        Row(
            Modifier.heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 10.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            if (leading != null) Box(Modifier.widthIn(min = 24.dp)) { leading() }
            Column(Modifier.weight(1f)) {
                Text(
                    title,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyLarge,
                )
                if (detail != null)
                    Text(
                        detail,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        color = colors.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
            }
            trailing()
        }
    }
}

@Composable
internal fun NavRow(
    title: String,
    tag: String,
    icon: ImageVector,
    detail: String? = null,
    enabled: Boolean = true,
    selected: Boolean = false,
    onClick: () -> Unit,
) =
    NavRow(
        title,
        tag,
        detail,
        enabled,
        selected,
        { Icon(icon, contentDescription = null, Modifier.size(iconSize)) },
        onClick = onClick,
    )
