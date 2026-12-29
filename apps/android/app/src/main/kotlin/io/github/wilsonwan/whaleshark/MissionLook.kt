package io.github.wilsonwan.whaleshark

import android.icu.lang.UCharacter
import android.icu.lang.UProperty
import android.icu.text.BreakIterator
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** The least height at which the colours stay on the page while the icons under them scroll. */
private val roomForColors = 360.dp

private const val KEYCAP = 0x20E3
private const val TEXT_STYLE = '\uFE0E'

/** The [text] as the icon of a project if it is one emoji and nothing else. */
internal fun oneEmoji(text: String): String? {
    val one = text.trim().trimEnd(TEXT_STYLE)
    if (one.isEmpty() || one.points() > MissionLimits.ICON) return null
    val letters = BreakIterator.getCharacterInstance().apply { setText(one) }
    if (letters.next() != one.length) return null
    val pictured =
        one.codePoints().anyMatch {
            it == KEYCAP ||
                UCharacter.hasBinaryProperty(it, UProperty.EXTENDED_PICTOGRAPHIC) ||
                UCharacter.hasBinaryProperty(it, UProperty.REGIONAL_INDICATOR)
        }
    return one.takeIf { pictured }
}

/** One entry of the grid. Its [icon] is what the project then has. */
private class LookEntry(val icon: String, val label: String, val tag: String)

private val ofAllProjects = LookEntry("", "The icon of all projects", "icon-none")

private fun ownEntry(emoji: String) = LookEntry(emoji, emoji, "icon-$emoji")

/** The [own] emoji of the project come first while nothing is typed. */
private fun lookEntries(typed: String, own: List<String>): List<LookEntry> {
    oneEmoji(typed)?.let {
        return listOf(ownEntry(it))
    }
    val found =
        searchMissionPictures(typed).map { LookEntry(it.stored, it.label, "icon-${it.name}") }
    return if (typed.isNotBlank()) found else own.map(::ownEntry) + ofAllProjects + found
}

/**
 * A sheet with the icon and the colour of a project. Each choice goes to [save] at once and leaves
 * the sheet open.
 */
@Composable
internal fun MissionLook(
    looks: MissionLooks,
    /** Whether the server keeps a colour. */
    colors: Boolean,
    problem: String?,
    enabled: Boolean,
    save: (LookChange) -> Unit,
    close: () -> Unit,
) {
    val title = if (colors) ICON_AND_COLOR else MissionChoice.ICON.label
    val color = looks.color.takeIf { colors }
    val search = rememberTextFieldState()
    val before = remember { looks.icon }
    Sheet(
        title,
        close,
        tall = true,
        heading = false,
        under = {
            Row(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    title,
                    Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.titleLarge,
                )
                Action(
                    "Reset",
                    "look-reset",
                    enabled = enabled && (looks.icon.isNotEmpty() || color != null),
                ) {
                    save(LookChange("", "".takeIf { colors }))
                }
            }
        },
    ) {
        if (problem != null) Box(Modifier.padding(horizontal = 16.dp)) { MessageLine(problem) }
        BoxWithConstraints(Modifier.weight(1f)) {
            val short = maxHeight < roomForColors
            val swatches =
                @Composable {
                    Swatches(color, enabled) { save(LookChange(color = it?.wire.orEmpty())) }
                }
            Column(Modifier.fillMaxSize()) {
                if (colors && !short)
                    Box(Modifier.padding(horizontal = 16.dp).padding(top = 8.dp)) { swatches() }
                SheetSearch(search, "Search the icons", "look-search", "Search, or type an emoji")
                val typed = search.text.toString()
                val entries =
                    remember(typed, before, looks.icon) {
                        val own =
                            listOf(before, looks.icon).distinct().filter {
                                it.isNotEmpty() && missionPicture(it) == null
                            }
                        lookEntries(typed, own)
                    }
                LazyVerticalGrid(
                    GridCells.Adaptive(touchTarget),
                    Modifier.weight(1f)
                        .fillMaxWidth()
                        .selectableGroup()
                        .alpha(if (enabled) 1f else 0.38f)
                        .testTag("look-icons"),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (colors && short)
                        item("colors", { GridItemSpan(maxLineSpan) }) { swatches() }
                    if (entries.isEmpty())
                        item("none", { GridItemSpan(maxLineSpan) }) {
                            Text(
                                "No icon fits. You can also type an emoji.",
                                Modifier.padding(vertical = 12.dp)
                                    .testTag("look-nothing")
                                    .semantics {
                                        liveRegion = LiveRegionMode.Polite
                                    },
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    items(entries, { it.icon }) { entry ->
                        IconCell(entry, color, entry.icon == looks.icon, enabled) {
                            save(LookChange(icon = entry.icon))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun IconCell(
    entry: LookEntry,
    color: MissionColor?,
    chosen: Boolean,
    enabled: Boolean,
    choose: () -> Unit,
) =
    Box(contentAlignment = Alignment.Center) {
        Box(
            Modifier.size(touchTarget)
                .clip(CircleShape)
                .selectable(chosen, enabled, Role.RadioButton, onClick = choose)
                .testTag(entry.tag)
                .semantics { contentDescription = entry.label }
                .then(
                    if (chosen)
                        Modifier.padding(2.dp)
                            .border(
                                2.dp,
                                color?.strong ?: MaterialTheme.colorScheme.primary,
                                CircleShape,
                            )
                    else Modifier
                ),
            Alignment.Center,
        ) {
            MissionMark(entry.icon, color, 24.dp)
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
