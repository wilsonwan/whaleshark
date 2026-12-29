package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Below words of the person that a coordinator passed on, with what it added in [note]. */
@Composable
internal fun PassedOnLine(note: String?) {
    var open by rememberSaveable { mutableStateOf(false) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val style = MaterialTheme.typography.bodySmall
    Column(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalAlignment = Alignment.End) {
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Passed on from the project chat", color = muted, style = style)
            if (note != null)
                Row(
                    Modifier.clip(MaterialTheme.shapes.small)
                        .testTag("coordinator-added")
                        .clickable(role = Role.Button) { open = !open }
                        .semantics { stateDescription = if (open) "Expanded" else "Collapsed" }
                        .heightIn(min = touchTarget),
                    Arrangement.spacedBy(4.dp),
                    Alignment.CenterVertically,
                ) {
                    Icon(
                        LineIcons.chevronRight,
                        contentDescription = null,
                        Modifier.size(14.dp).rotate(if (open) 90f else 0f),
                        tint = muted,
                    )
                    Text("The coordinator added", color = muted, style = style)
                }
        }
        if (open && note != null)
            Surface(
                Modifier.widthIn(max = 480.dp),
                MaterialTheme.shapes.large,
                MaterialTheme.colorScheme.surfaceContainer,
            ) {
                Selectable {
                    Text(
                        remember(note) { revealHidden(note) },
                        Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                        inlineContent = marks,
                        style = conversationText,
                    )
                }
            }
    }
}
