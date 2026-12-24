package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.flow.drop

/** Offers the next session that waits, until the person writes or nothing waits any more. */
@Composable
internal fun NextPill(controls: ComposerState, next: NextRequest?) {
    LaunchedEffect(controls) {
        snapshotFlow { controls.draft.text }.drop(1).collect { controls.answered = false }
    }
    if (next == null) {
        SideEffect { controls.answered = false }
        return
    }
    val colors = LocalWhalesharkColors.current
    val need = if (next.count == 1) "needs" else "need"
    Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp), Alignment.Center) {
        Surface(
            next.open,
            Modifier.testTag("next-pill").semantics {
                role = Role.Button
                liveRegion = LiveRegionMode.Polite
            },
            enabled = next.enabled,
            shape = CircleShape,
            color = colors[ColorTokens.statusApprBadgeBg],
            contentColor = colors[ColorTokens.statusApprBadgeFg],
        ) {
            Text(
                "${next.count} more $need you · Next",
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                style = MaterialTheme.typography.labelLarge,
            )
        }
    }
}
