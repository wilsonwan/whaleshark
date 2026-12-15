package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val DISABLED_ALPHA = 0.5f

/** A button that shows the chosen value and opens the options in a sheet. */
@Composable
internal fun ChoiceSheet(
    label: String,
    tag: String,
    value: String?,
    enabled: Boolean,
    busy: Boolean = false,
    options: @Composable ColumnScope.(close: () -> Unit) -> Unit,
) {
    var open by rememberSaveable(enabled) { mutableStateOf(false) }
    TextButton(
        onClick = { open = true },
        enabled = enabled,
        modifier =
            Modifier.heightIn(min = 48.dp).testTag(tag).semantics {
                contentDescription = label
                if (value != null)
                    stateDescription = revealHidden(value).text + if (busy) ", busy" else ""
            },
    ) {
        Text(
            revealHidden(if (value == null) label else "$label · $value"),
            inlineContent = marks,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (busy) CircularProgressIndicator(Modifier.size(18.dp))
    }
    if (open) {
        val close = { open = false }
        Sheet(label, close) { options(close) }
    }
}

@Composable
internal fun Choice(
    label: String,
    tag: String,
    value: String?,
    enabled: Boolean,
    busy: Boolean = false,
    options: LazyListScope.(close: () -> Unit) -> Unit,
) {
    ChoiceSheet(label, tag, value, enabled, busy) { close ->
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("$tag-options"),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            options(close)
        }
    }
}

/** A row of a [Choice]. The [mark] is a short muted word after the name. */
@Composable
internal fun Option(
    name: String,
    tag: String,
    selected: Boolean,
    enabled: Boolean = true,
    mark: String? = null,
    detail: String? = null,
    inset: Dp = 0.dp,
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
                .padding(start = 24.dp + inset, top = 8.dp, end = 24.dp, bottom = 8.dp)
                .alpha(if (enabled) 1f else DISABLED_ALPHA),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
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
                        ProvideTextStyle(MaterialTheme.typography.bodySmall) { Revealed(detail) }
                    }
            }
            if (selected) Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp))
        }
    }
}
