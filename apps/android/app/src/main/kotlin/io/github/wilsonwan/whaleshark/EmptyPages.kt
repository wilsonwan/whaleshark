package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Says what a page is for while it has nothing to show, with the way on in [next]. */
@Composable
private fun EmptyPage(
    icon: ImageVector,
    text: String,
    modifier: Modifier = Modifier,
    next: @Composable () -> Unit,
) =
    Column(
        modifier.fillMaxWidth().padding(bottom = 32.dp),
        Arrangement.Center,
        Alignment.CenterHorizontally,
    ) {
        Quiet(icon, text)
        next()
    }

internal const val FORGE_IS_FOR =
    "Forge shows the PRs, issues and runs that your folders have on GitHub."

/** [add] is null while no computer can take a project. */
@Composable
internal fun EmptyForge(outside: Boolean, add: (() -> Unit)?) =
    EmptyPage(
        LineIcons.anvil,
        if (outside) "$FORGE_IS_FOR None of them is there yet." else FORGE_IS_FOR,
    ) {
        if (add != null)
            Action(
                if (outside) "Add one from GitHub" else "Add a folder",
                "forge-add",
                look = Look.FILLED,
                onClick = add,
            )
    }

@Composable
internal fun BotsPage(frame: Frame, side: (@Composable () -> Unit)?) {
    val page: @Composable () -> Unit = {
        TabPage(frame) {
            EmptyPage(
                frame.place.icon,
                "Bots are not here yet. An automation can start an agent at a set time.",
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
            ) {
                Action("Automations", "bots-automations", look = Look.FILLED) {
                    frame.go(Place.AUTOMATIONS)
                }
            }
        }
    }
    if (side == null) page() else Panes(frame.listWidth, page, side)
}
