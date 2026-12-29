package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.theme.LineIcons

/**
 * A sheet with the look of a project. The emoji is given to [save] when its field is left, with the
 * key of the keyboard and before the sheet closes. A colour is given at once.
 */
@Composable
internal fun MissionLook(
    emoji: TextFieldValue,
    change: (TextFieldValue) -> Unit,
    color: MissionColor?,
    /** Whether the server keeps a colour. */
    colors: Boolean,
    problem: String?,
    enabled: Boolean,
    save: (LookChange) -> Unit,
    close: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    fun done() = save(LookChange(icon = emoji.text.trim()))
    Sheet(
        if (colors) ICON_AND_COLOR else MissionChoice.ICON.label,
        {
            done()
            close()
        },
    ) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    emoji,
                    change,
                    Modifier.width(96.dp)
                        .testTag("look-icon")
                        .onFocusChanged {
                            if (focused && !it.isFocused) done()
                            focused = it.isFocused
                        }
                        .semantics { contentDescription = "Icon" },
                    enabled = enabled,
                    placeholder = { Text("\uD83C\uDF31") },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions { done() },
                    singleLine = true,
                )
                Text("An emoji, or nothing", Modifier.weight(1f))
                Action(
                    "Reset",
                    "look-reset",
                    enabled = enabled && (emoji.text.isNotEmpty() || colors && color != null),
                ) {
                    change(TextFieldValue(""))
                    save(LookChange("", "".takeIf { colors }))
                }
            }
            if (colors) Swatches(color, enabled) { save(LookChange(color = it?.wire.orEmpty())) }
            if (problem != null) MessageLine(problem)
        }
    }
}

@Composable
private fun Swatches(chosen: MissionColor?, enabled: Boolean, choose: (MissionColor?) -> Unit) =
    FlowRow(
        Modifier.fillMaxWidth().selectableGroup().alpha(if (enabled) 1f else 0.38f),
        Arrangement.spacedBy(4.dp),
    ) {
        for (color in listOf(null) + MissionColor.entries) {
            val name = color?.label ?: "None"
            val edge = MaterialTheme.colorScheme.outline
            Box(
                Modifier.size(48.dp)
                    .clip(CircleShape)
                    .selectable(color == chosen, enabled, Role.RadioButton) { choose(color) }
                    .testTag("look-${color?.wire ?: "none"}")
                    .semantics { contentDescription = name }
                    .then(
                        if (color != chosen) Modifier
                        else Modifier.padding(3.dp).border(2.dp, color?.strong ?: edge, CircleShape)
                    ),
                Alignment.Center,
            ) {
                Box(
                    if (color == null) Modifier.size(32.dp).border(1.5.dp, edge, CircleShape)
                    else Modifier.size(32.dp).background(color.strong, CircleShape),
                    Alignment.Center,
                ) {
                    if (color == chosen)
                        Icon(
                            LineIcons.check,
                            contentDescription = null,
                            Modifier.size(20.dp),
                            tint =
                                if (color == null) MaterialTheme.colorScheme.onSurface
                                else MaterialTheme.colorScheme.onPrimary,
                        )
                }
            }
        }
    }
