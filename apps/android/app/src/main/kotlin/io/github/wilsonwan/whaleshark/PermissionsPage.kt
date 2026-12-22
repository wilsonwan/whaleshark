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
internal fun ColumnScope.PermissionsPage(choices: AgentChoices, back: () -> Unit) {
    SheetHeader("Permissions", LineIcons.arrowLeft, "Back", "permissions-back", back)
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
                                wire.modeAction(),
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
internal fun ModeIcon(mode: String, tint: Color? = null) {
    Icon(
        mode.modeIcon(),
        contentDescription = null,
        Modifier.size(24.dp),
        tint = modeColor(mode) ?: tint ?: MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
internal fun modeColor(mode: String) =
    LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg].takeIf { mode == "full-access" }

internal fun String.modeIcon() =
    when (this) {
        "ask" -> LineIcons.shieldQuestion
        "accept-edits" -> LineIcons.shieldCheck
        "full-access" -> LineIcons.shieldOff
        else -> LineIcons.shield
    }

private fun String.modeAction() =
    when (this) {
        "ask" -> "Asks before every change and command"
        "accept-edits" -> "Edits files, asks before commands"
        "auto" -> "Asks when something looks risky"
        "full-access" -> "Never asks first"
        else -> null
    }
