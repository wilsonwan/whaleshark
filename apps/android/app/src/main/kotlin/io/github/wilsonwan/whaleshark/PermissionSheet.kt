package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ModeEnforcer
import io.github.wilsonwan.whaleshark.protocol.OfferedMode
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

@Composable
internal fun PermissionSheet(choices: AgentChoices, close: () -> Unit) =
    Sheet("Permissions", close) {
        PermissionOptions(choices, close)
    }

internal fun AgentChoices.permissions(open: () -> Unit): Permissions? =
    mode
        ?.takeIf { offers.isNotEmpty() }
        ?.let { Permissions(it, !modeBusy && connection != null, open) }

@Composable
private fun ColumnScope.PermissionOptions(choices: AgentChoices, back: () -> Unit) {
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .selectableGroup()
            .padding(horizontal = 12.dp, vertical = 16.dp),
        Arrangement.spacedBy(2.dp),
    ) {
        choices.offers.forEachIndexed { index, offer ->
            PermissionRow(
                offer,
                offer.mode.wire == choices.mode,
                !choices.modeBusy,
                first = index == 0,
                last = index == choices.offers.lastIndex,
            ) {
                back()
                choices.chooseMode(offer.mode)
            }
        }
    }
}

@Composable
private fun PermissionRow(
    offer: OfferedMode,
    selected: Boolean,
    enabled: Boolean,
    first: Boolean,
    last: Boolean,
    choose: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val wire = offer.mode.wire
    val top = if (first) 20.dp else 4.dp
    val bottom = if (last) 20.dp else 4.dp
    val content = if (selected) colors.primary else colors.onSurface
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(top, top, bottom, bottom))
            .background(if (selected) colors.primaryContainer else LocalLookColors.current.box)
            .selectable(selected, enabled, Role.RadioButton, onClick = choose)
            .testTag("sheet-mode-$wire")
            .padding(horizontal = 16.dp, vertical = 12.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Icon(
            wire.modeIcon(),
            contentDescription = null,
            Modifier.size(22.dp),
            tint = if (selected) content else colors.onSurfaceVariant,
        )
        Column(Modifier.weight(1f)) {
            Text(wire.modeName(), color = content, style = MaterialTheme.typography.bodyLarge)
            Text(
                listOfNotNull(
                        wire.modeMeaning(),
                        "The agent enforces this mode."
                            .takeIf { offer.enforcedBy == ModeEnforcer.AGENT },
                    )
                    .joinToString(". "),
                color = if (selected) content else colors.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        if (selected)
            Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp), tint = content)
    }
}

private fun String.modeMeaning() =
    when (this) {
        "ask" -> "You approve each command and edit"
        "accept-edits" -> "Edits go through, commands ask first"
        "auto" -> "The agent decides when to ask"
        "full-access" -> "Nothing asks first"
        else -> null
    }
