package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay

/** The room that the end of the conversation leaves for the pill over it. */
internal val backgroundPillRoom = touchTarget

/** Counts what runs beside the conversation. */
@Composable
internal fun BackgroundPill(words: PillWords, modifier: Modifier, open: () -> Unit) {
    val tokens = LocalWhalesharkColors.current
    val colors = MaterialTheme.colorScheme
    Box(
        modifier
            .heightIn(min = touchTarget)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = open)
            .testTag("show-background")
            .semantics(mergeDescendants = true) {
                contentDescription = "${words.text} in the background, show"
            },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.background(colors.surfaceContainerHighest, CircleShape)
                .heightIn(min = 32.dp)
                .padding(horizontal = 14.dp, vertical = 4.dp),
            Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(7.dp)
                    .background(
                        tokens[
                            if (words.asks) ColorTokens.statusApprBadgeFg
                            else ColorTokens.statusWorking],
                        CircleShape,
                    )
            )
            Text(
                words.text,
                color = colors.onSurfaceVariant,
                maxLines = 1,
                style = MaterialTheme.typography.labelLarge,
            )
        }
    }
}

@Composable
internal fun BackgroundSheet(shown: BackgroundShown, openSubagent: (Subagent) -> Unit) {
    val rows = shown.rows ?: return
    val now by
        produceState(System.currentTimeMillis()) {
            while (true) {
                value = System.currentTimeMillis()
                delay(1000)
            }
        }
    Sheet("In the background", shown::close, heading = false) {
        SheetHeader(
            "In the background",
            LineIcons.x,
            "Close",
            "close-background",
            shown::close,
        )
        LazyColumn(
            Modifier.weight(1f, fill = false).testTag("background-list"),
            contentPadding = PaddingValues(top = 8.dp, bottom = 20.dp),
        ) {
            items(rows, { it.key }) { row ->
                BackgroundLine(row, shown, { now }) {
                    shown.close()
                    openSubagent(it)
                }
            }
        }
    }
}

@Composable
private fun BackgroundLine(
    row: BackgroundRow,
    shown: BackgroundShown,
    now: () -> Long,
    open: (Subagent) -> Unit,
) {
    val ports = shown.ports(row)
    val ran = row.ranFor(now())
    val detail =
        listOfNotNull(
                listOfNotNull(row.state.words, ran).joinToString(" "),
                ports
                    .takeUnless { shown.opensPorts }
                    ?.joinToString { "Port $it" }
                    ?.ifEmpty { null },
                row.doing?.takeIf { row.goesOn },
            )
            .joinToString(" · ")
    Column {
        SheetRow(
            row.name,
            "background-${row.key}",
            row.subagent?.let { opens { open(it) } } ?: RowTouch(true) { this },
            plain = true,
            detail = detail,
            detailLines = 3,
            icon = { StateIcon(row.state) },
            aside =
                if (ports.isEmpty() || !shown.opensPorts) null
                else {
                    {
                        FlowRow {
                            for (port in ports) Chip("Port $port", "port-$port") {
                                shown.openPort(port)
                            }
                        }
                    }
                },
            trailing = {
                if (row.goesOn && shown.stops.stopping(row.key))
                    Text(
                        "Stopping…",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                else if (shown.canStop(row))
                    Chip("Stop", "stop-${row.key}", label = "Stop ${row.name}") { shown.stop(row) }
            },
        )
        shown.stops.problem(row.key)?.let {
            Box(Modifier.padding(horizontal = sheetMargin + rowPadding, vertical = 4.dp)) {
                MessageLine(it)
            }
        }
    }
}
