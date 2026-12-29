package io.github.wilsonwan.whaleshark

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal const val WHY_CLOSED = "closing"
private const val TITLE = "Why the app closed"
private const val NOT_CLOSED = "The app did not close by itself in the last seven days."
private const val WHAT_IT_HOLDS =
    "The report holds the version of the app, the phone and where in the app it happened. A message in it can quote something that was open in the app, such as a path or an address, so read it before you pass it on. The app does not send it. It goes away after seven days."
private const val EXPIRY_CHECK = 60_000L

@Composable
private fun closingReports() = (LocalActivity.current?.application as? WhalesharkApp)?.closing

@Composable
private fun ClosingReports.current(): ClosingReport? {
    val report = report ?: return null
    return report.takeIf { it.fresh(clock(EXPIRY_CHECK)) }
}

/** Says at the start that the app closed by itself, until the person has seen why. */
@Composable
internal fun ClosingLine(open: () -> Unit) {
    val reports = closingReports() ?: return
    val report = reports.current()?.takeUnless { it.seen } ?: return
    val times = rememberTimeWords()
    val time = remember(report, times) { times.past(report.at, System.currentTimeMillis()) }
    val announced = remember { !reports.told }
    DisposableEffect(reports) { onDispose { reports.told = true } }
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp, end = 4.dp)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                LineIcons.circleAlert,
                contentDescription = null,
                Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Column(
                Modifier.weight(1f).testTag("closing-line").semantics(mergeDescendants = true) {
                    if (announced) liveRegion = LiveRegionMode.Polite
                },
                Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    "Whaleshark closed by itself · $time",
                    style = MaterialTheme.typography.bodyMedium,
                )
                Caption(report.kind.words)
            }
            IconAction(LineIcons.x, "Dismiss", "closing-dismiss", onClick = reports::see)
        }
        Chip("See why", "closing-open", Modifier.padding(start = 28.dp), onClick = open)
    }
}

@Composable
internal fun ClosingPage(back: () -> Unit, open: (page: String) -> Unit) {
    val reports = closingReports()
    val report = reports?.report
    LaunchedEffect(report) { reports?.see() }
    Page(TITLE, back, Modifier.testTag("closing")) {
        if (report != null) ClosingDetails(report, open)
        else if (reports?.loaded == true) Quiet(LineIcons.circleCheck, NOT_CLOSED)
    }
}

@Composable
private fun ClosingDetails(report: ClosingReport, open: (page: String) -> Unit) {
    val context = LocalContext.current
    val times = rememberTimeWords()
    val text = remember(report.at, report.pid, times.zone) { report.text(times.zone) }
    var notice by remember { mutableStateOf("") }
    val large = LocalDensity.current.fontScale > LARGE_TEXT
    val side = Modifier.padding(horizontal = 20.dp)
    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(top = 12.dp, bottom = 16.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        Column(side.testTag("closing-kind"), Arrangement.spacedBy(4.dp)) {
            Text(report.kind.words, style = MaterialTheme.typography.bodyLarge)
            Caption(times.dated(report.at))
        }
        val buttons: @Composable (Modifier) -> Unit = { each ->
            Action("Copy", "closing-copy", each, icon = LineIcons.copy) {
                notice =
                    if (context.copyText(text)) "The report is on the clipboard."
                    else "Could not copy the report."
            }
            Action("Share", "closing-share", each, icon = LineIcons.share2) {
                notice = if (context.shareText(text)) "" else "Could not share the report."
            }
        }
        if (large) Column(side) { buttons(Modifier.fillMaxWidth()) }
        else Row(side, Arrangement.spacedBy(8.dp)) { buttons(Modifier.weight(1f)) }
        if (notice.isNotEmpty())
            Text(
                notice,
                side.testTag("closing-notice").semantics { liveRegion = LiveRegionMode.Polite },
                style = MaterialTheme.typography.bodyMedium,
            )
        Caption(WHAT_IT_HOLDS, side)
        Box(side.testTag("closing-report")) { SelectionContainer { Wrapped(text) } }
        if (report.trace == null)
            Caption("Android gave no more than this.", side.testTag("closing-no-more"))
        NavRow(
            "Report a problem",
            "closing-problem",
            "The report is not added. Paste it there if you want to.",
        ) {
            open(REPORT)
        }
    }
}

/** What Diagnostics says of the phone itself, whatever its computers do. */
@Composable
internal fun ClosingGroup(open: () -> Unit) {
    val reports = closingReports() ?: return
    Group("This phone")
    val report = reports.current()
    val times = rememberTimeWords()
    if (report != null)
        NavRow(
            TITLE,
            "diagnostics-closing",
            value = times.past(report.at, clock(EXPIRY_CHECK)),
            onClick = open,
        )
    else if (reports.loaded)
        Caption(
            NOT_CLOSED,
            Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("diagnostics-not-closed"),
        )
}
