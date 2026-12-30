package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay

internal fun SessionSelection.headerAction() =
    HeaderAction(
        LineIcons.circleCheck,
        "Select sessions",
        "select-sessions",
        enabled = !busy,
        onClick = this::begin,
    )

@Composable
internal fun SessionSelection.SearchAction() {
    IconAction(
        LineIcons.circleCheck,
        "Select sessions",
        "select-sessions",
        enabled = !busy,
        onClick = this::begin,
    )
}

@Composable
internal fun SessionSelectionBar(
    selection: SessionSelection,
    rows: List<HomeRow>,
    sources: Map<String, HomeSource>,
    now: Long,
    scope: CoroutineScope,
) {
    val options = selection.choices(rows, sources, now)
    val phone = LocalPhoneSettings.current
    var more by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf<SessionBatch?>(null) }
    var own by remember { mutableStateOf(false) }
    BackHandler {
        when {
            more -> more = false
            own -> own = false
            asking != null -> asking = null
            else -> selection.close()
        }
    }
    val archive = options.batch(RowAction.ARCHIVE)
    val snooze = options.batch(RowAction.SNOOZE)
    Column(Modifier.fillMaxWidth().testTag("session-selection").padding(horizontal = 8.dp)) {
        HorizontalDivider()
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconAction(LineIcons.x, "Close", "selection-close", onClick = selection::close)
            Text(
                "${options.count} selected",
                Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.titleSmall,
            )
            Chip("Select all", "selection-all") { selection.all(rows, sources, now) }
        }
        Row(Modifier.fillMaxWidth()) {
            SelectionButton(
                archive.label,
                RowAction.ARCHIVE.icon,
                "selection-archive",
                archive.eligible > 0,
            ) {
                if (phone.askArchive && archive.warning != null) asking = archive
                else selection.submit(scope, archive)
            }
            SelectionButton(
                snooze.label,
                RowAction.SNOOZE.icon,
                "selection-snooze",
                snooze.eligible > 0,
            ) {
                asking = snooze
            }
            SelectionButton(
                "More",
                LineIcons.ellipsisVertical,
                "selection-more",
                options.count > 0,
            ) {
                more = true
            }
        }
    }
    if (more)
        Sheet("More actions", { more = false }) {
            Rows {
                SheetGroup {
                    for (action in
                        listOf(
                            RowAction.PIN,
                            RowAction.UNPIN,
                            RowAction.UNREAD,
                            RowAction.UNARCHIVE,
                            RowAction.WAKE,
                        )) {
                        val batch = options.batch(action)
                        if (
                            batch.eligible == 0 &&
                                (action == RowAction.UNARCHIVE || action == RowAction.WAKE)
                        )
                            continue
                        MenuRow(batch.label, action.icon, "selection-$action", batch.eligible > 0) {
                            more = false
                            selection.submit(scope, batch)
                        }
                    }
                }
            }
        }
    val batch = asking ?: return
    val close = {
        own = false
        asking = null
    }
    if (batch.action == RowAction.ARCHIVE)
        ConfirmSelectionArchive(batch.warning, close) {
            close()
            selection.submit(scope, batch)
        }
    else {
        val title = if (own) "Snooze until" else "Snooze"
        val submit = { until: Long ->
            close()
            selection.submit(scope, batch, until)
        }
        Sheet(title, close, heading = !own) {
            if (own) {
                BackHandler { own = false }
                SheetHeader(title, LineIcons.arrowLeft, "Back", "menu-back") { own = false }
            }
            Rows {
                Text("${batch.eligible} selected for snooze")
                if (own) OwnSnoozeTime(true, snooze = submit)
                else
                    SnoozeChoices(
                        phone.snoozeTimes,
                        batch.manualWake,
                        true,
                        own = { own = true },
                        snooze = submit,
                    )
            }
        }
    }
}

@Composable
private fun RowScope.SelectionButton(
    name: String,
    icon: ImageVector,
    tag: String,
    enabled: Boolean,
    click: () -> Unit,
) {
    TextButton(
        click,
        Modifier.weight(1f).sizeIn(touchTarget, touchTarget).testTag(tag),
        enabled = enabled,
        contentPadding = PaddingValues(horizontal = 2.dp, vertical = 6.dp),
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Icon(icon, null, Modifier.size(iconSize))
            Text(name, textAlign = TextAlign.Center, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
private fun ConfirmSelectionArchive(warning: String?, dismiss: () -> Unit, archive: () -> Unit) {
    Sheet("Archive the sessions and their subagents?", dismiss) {
        Rows {
            if (warning != null) Text(warning)
            Text(WATCH_WARNING)
            Row(Modifier.align(Alignment.End), Arrangement.spacedBy(8.dp)) {
                Action("Cancel", "cancel-archive", onClick = dismiss)
                Action("Archive", "confirm-archive", look = Look.FILLED, onClick = archive)
            }
        }
    }
}

@Composable
internal fun ListResultLine(selection: SessionSelection, last: ListResult, scope: CoroutineScope) {
    val shown = undoTime(LINE_MS)
    val phone = LocalPhoneSettings.current
    var confirming by remember(last) { mutableStateOf(false) }
    LaunchedEffect(last, shown, confirming) {
        if (!confirming) {
            delay(shown)
            selection.dismiss(last)
        }
    }
    FloatingLine(Modifier.testTag("undo-line")) {
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            Column(
                Modifier.weight(1f)
                    .heightIn(max = 144.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(vertical = 10.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite }
            ) {
                Text(last.text, style = MaterialTheme.typography.bodyMedium)
                for (failure in last.failures) Text(
                    failure,
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (last.undoable)
                Chip("Undo", "undo") {
                    if (phone.askArchive && last.warning != null) confirming = true
                    else selection.undo(scope, last)
                }
            IconAction(LineIcons.x, "Dismiss", "dismiss-undo") { selection.dismiss(last) }
        }
    }
    if (confirming)
        ConfirmSelectionArchive(last.warning, { confirming = false }) {
            confirming = false
            selection.undo(scope, last)
        }
}
