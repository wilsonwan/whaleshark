package io.github.wilsonwan.whaleshark

import android.view.KeyEvent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private fun KeyEvent.paletteKey(
    move: (Int) -> Unit,
    run: (Int?) -> Unit,
    dismiss: () -> Unit,
): Boolean {
    val number = placeOf(keyCode)
    val press =
        when {
            number != null && hasModifiers(KeyEvent.META_CTRL_ON) -> ({ run(number - 1) })
            !hasNoModifiers() -> return false
            keyCode == KeyEvent.KEYCODE_DPAD_DOWN -> ({ move(1) })
            keyCode == KeyEvent.KEYCODE_DPAD_UP -> ({ move(-1) })
            keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER -> ({
                    run(null)
                })
            keyCode == KeyEvent.KEYCODE_ESCAPE -> dismiss
            else -> return false
        }
    if (action == KeyEvent.ACTION_DOWN && repeatCount == 0) press()
    return true
}

@Composable
internal fun PaletteSheet(
    index: CommandPalette,
    incomplete: Boolean,
    dismiss: () -> Unit,
    choose: (PaletteItem) -> Unit,
) {
    Sheet(PALETTE_TITLE, dismiss, heading = false) {
        val field = remember { TextFieldState() }
        val query = field.text.toString()
        val rows = remember(index, query) { index.find(query) }
        val list = remember(query) { LazyListState() }
        val bottom by remember(list) { derivedStateOf { list.layoutInfo.viewportEndOffset } }
        var picked by
            remember(query) {
                mutableStateOf(rows.find { it.unavailable == null }?.target?.key)
            }
        fun highlighted() = rows.indexOfFirst {
            (picked == null || it.target.key == picked) && it.unavailable == null
        }
        fun move(step: Int) {
            var next = highlighted()
            if (next < 0 && step < 0) next = rows.size
            do {
                next += step
                val row = rows.getOrNull(next) ?: return
                if (row.unavailable == null) {
                    picked = row.target.key
                    return
                }
            } while (true)
        }
        fun run(at: Int?) {
            if (query != field.text.toString()) return
            val row = rows.getOrNull(at ?: highlighted()) ?: return
            if (row.unavailable == null) choose(row)
        }
        val active = highlighted()
        LaunchedEffect(list, active, bottom) {
            if (active < 0) return@LaunchedEffect
            val layout = list.layoutInfo
            val row = layout.visibleItemsInfo.find { it.index == active }
            if (row == null || row.offset < layout.viewportStartOffset) list.scrollToItem(active)
            else {
                val below = row.offset + row.size - layout.viewportEndOffset
                if (below > 0) list.scrollBy(below.toFloat())
            }
        }
        Column(
            Modifier.fillMaxWidth().windowPart(0.9f).onPreviewKeyEvent {
                it.nativeKeyEvent.paletteKey(::move, ::run, dismiss)
            }
        ) {
            SheetSearch(
                field,
                PALETTE_TITLE,
                "palette-search",
                "Sessions, folders, settings, commands",
                focusOnOpen = true,
                hintSize =
                    TextAutoSize.StepBased(12.sp, MaterialTheme.typography.bodyLarge.fontSize),
            )
            if (incomplete)
                Text(
                    "Results may be incomplete.",
                    Modifier.padding(start = 16.dp, end = 16.dp, bottom = 6.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            LazyColumn(Modifier.weight(1f).testTag("palette-results"), list) {
                if (rows.isEmpty()) item { Text("No matches.", Modifier.padding(16.dp)) }
                itemsIndexed(rows, key = { _, row -> row.target.key }) { position, row ->
                    PaletteRow(row, position, active == position) { choose(row) }
                }
            }
        }
    }
}

@Composable
private fun PaletteRow(item: PaletteItem, position: Int, active: Boolean, choose: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val problem = item.unavailable
    val label = if (problem == null) colors.onSurface else colors.onSurfaceVariant
    Surface(
        Modifier.fillMaxWidth()
            .testTag("palette-${item.target.key}")
            .semantics { selected = active }
            .clickable(enabled = problem == null, role = Role.Button, onClick = choose),
        color = if (active) colors.secondaryContainer else colors.surfaceContainerLow,
    ) {
        Row(
            Modifier.heightIn(min = 50.dp).padding(horizontal = 16.dp, vertical = 5.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(item.icon, null, Modifier.size(iconSize), tint = label)
            Column(Modifier.weight(1f)) {
                Text(
                    revealHidden(item.name),
                    inlineContent = marks,
                    color = label,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyLarge,
                )
                val detail = listOfNotNull(problem, item.detail).joinToString(" · ")
                if (detail.isNotEmpty())
                    Text(
                        revealHidden(detail),
                        inlineContent = marks,
                        color = colors.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                    )
            }
            if (position < PLACES)
                Text(
                    "Ctrl+${position + 1}",
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.labelMedium,
                )
        }
    }
}
