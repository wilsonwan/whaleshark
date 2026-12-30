package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The header while projects are selected. */
internal class SelectionHeader(
    val title: String,
    val actions: List<HeaderAction>,
    val menu: List<MenuEntry>,
    val leading: @Composable () -> Unit,
)

/** The button that stands beside the menu. */
private val besideMenu = setOf(MissionChoice.ARCHIVE, MissionChoice.BRING_BACK)

internal fun MissionChoice.entry(rows: List<MissionRow>, tag: String, act: () -> Unit) =
    if (this == MissionChoice.NOTICES) noticesEntry(rows.single().notify, able(rows), tag, act)
    else MenuEntry(labelFor(rows), icon, enabled = able(rows), tag = tag, act = act)

internal fun selectionHeader(
    rows: List<MissionRow>,
    end: () -> Unit,
    choose: (MissionChoice) -> Unit,
): SelectionHeader {
    val (buttons, entries) = rows.choices().partition { it in besideMenu }
    return SelectionHeader(
        "${rows.size} selected",
        buttons.map {
            HeaderAction(it.icon, it.label, "selected-$it", enabled = it.able(rows)) { choose(it) }
        },
        entries.map {
            val tag = if (it == MissionChoice.SETTINGS) "project-settings" else "selected-$it"
            it.entry(rows, tag) { choose(it) }
        },
    ) {
        RoundAction(LineIcons.x, "End the selection", "selection-end", onClick = end)
    }
}
