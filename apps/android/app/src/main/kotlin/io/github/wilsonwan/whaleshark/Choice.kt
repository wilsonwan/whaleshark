package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val DISABLED_ALPHA = 0.5f

/** A row of a list to choose from. The [mark] is a short muted word after the name. */
@Composable
internal fun Option(
    name: String,
    tag: String,
    selected: Boolean,
    enabled: Boolean = true,
    mark: String? = null,
    detail: String? = null,
    inset: Dp = 0.dp,
    icon: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    detailLines: Int = Int.MAX_VALUE,
    choose: () -> Unit = {},
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        Modifier.fillMaxWidth()
            .selectable(selected, enabled, role = Role.RadioButton, onClick = choose)
            .testTag(tag),
        color = if (selected) colors.secondaryContainer else colors.surfaceContainerLow,
    ) {
        Row(
            Modifier.heightIn(min = 56.dp)
                .padding(start = 16.dp + inset, top = 8.dp, end = 16.dp, bottom = 8.dp)
                .alpha(if (enabled) 1f else DISABLED_ALPHA),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            icon?.invoke()
            Column(Modifier.weight(1f)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(Modifier.weight(1f, fill = false).alignByBaseline()) { Revealed(name) }
                    if (mark != null)
                        Text(
                            mark,
                            Modifier.alignByBaseline(),
                            color = colors.onSurfaceVariant,
                            style = MaterialTheme.typography.labelMedium,
                        )
                }
                if (detail != null)
                    CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
                        ProvideTextStyle(MaterialTheme.typography.bodySmall) {
                            Revealed(detail, detailLines)
                        }
                    }
            }
            if (selected) Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp))
            trailing?.invoke()
        }
    }
}
