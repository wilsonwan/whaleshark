package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ModeEnforcer
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

@Composable
internal fun PermissionSheet(choices: AgentChoices, close: () -> Unit) =
    Sheet("Permissions", close) {
        PermissionOptions(choices, close)
    }

internal fun AgentChoices.permissions(open: () -> Unit): Permissions? =
    if (offers.isEmpty() || mode == null && !modeMissing) null
    else Permissions(mode, !modeBusy && connection != null, open)

/** The modes to choose from. A choice goes [back] first. */
@Composable
internal fun ColumnScope.PermissionOptions(choices: AgentChoices, back: () -> Unit) {
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(start = sheetMargin, top = 8.dp, end = sheetMargin, bottom = 16.dp)
    ) {
        SheetGroup(Modifier.selectableGroup()) {
            for (offer in choices.offers) {
                val wire = offer.mode.wire
                val holds = wire == choices.mode
                SheetRow(
                    wire.modeName(),
                    "sheet-mode-$wire",
                    chooses(holds, !choices.modeBusy) {
                        back()
                        choices.chooseMode(offer.mode)
                    },
                    selected = holds,
                    detail =
                        listOfNotNull(
                                wire.modeMeaning(),
                                "The agent enforces this mode."
                                    .takeIf { offer.enforcedBy == ModeEnforcer.AGENT },
                            )
                            .joinToString(". "),
                    icon = {
                        ModeIcon(wire, if (holds) MaterialTheme.colorScheme.primary else null)
                    },
                )
            }
        }
    }
}

/** Full access is amber, whatever [tint] the others have. */
@Composable
internal fun ModeIcon(mode: String?, tint: Color? = null) {
    Icon(
        mode.modeIcon(),
        contentDescription = null,
        Modifier.size(24.dp),
        tint = mode?.let { modeColor(it) } ?: tint ?: MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
internal fun modeColor(mode: String) =
    LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg].takeIf { mode == "full-access" }

internal const val MODE_MISSING = "Not chosen yet"

internal fun String?.modeIcon() =
    when (this) {
        "ask" -> LineIcons.shieldQuestion
        "accept-edits" -> LineIcons.shieldCheck
        "full-access" -> LineIcons.shieldOff
        else -> LineIcons.shield
    }

private fun String.modeMeaning() =
    when (this) {
        "ask" -> "You approve each command and edit"
        "accept-edits" -> "Edits go through, commands ask first"
        "auto" -> "The agent decides when to ask"
        "full-access" -> "Nothing asks first"
        else -> null
    }
