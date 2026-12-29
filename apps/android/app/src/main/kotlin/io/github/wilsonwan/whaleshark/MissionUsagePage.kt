package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionUsage
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.math.BigInteger
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal const val USAGE_LABEL = "Usage"
internal const val NO_THREAD_USED = "No thread has used anything yet."
private const val TOO_OLD_FOR_USAGE =
    "Whaleshark on this computer is too old to say what each thread used."
private const val OUT_OF_PLAN = "Threads that are not in the plan any more"
private const val SHOWN_AT_FIRST = 5
private const val WAIT_FOR_SHAPES_MS = 300L

private val kinds =
    listOf("Input", "Output", "Cache write", "Cache read").map { label ->
        mix.first { it.label == label }
    }

@Composable
internal fun MissionUsageSheet(
    sessions: MachineSessions,
    mission: String,
    close: () -> Unit,
    openThread: (String) -> Unit,
) =
    Sheet(USAGE_LABEL, close) {
        MissionUsagePage(sessions, mission) {
            close()
            openThread(it)
        }
    }

/** What the computer lists now, or listed last. */
@Composable
internal fun MachineSessions.directoryNow(): DirectorySnapshot {
    link.directory.snapshot.collectAsState().value
    return shownDirectory()
}

@Composable
internal fun ColumnScope.MissionUsagePage(
    sessions: MachineSessions,
    mission: String,
    openThread: (String) -> Unit,
) {
    val directory = sessions.directoryNow()
    val row = directory.mission(mission) ?: return
    val state by sessions.link.state.collectAsState()
    val connection = sessions.connection
    val used = remember(sessions, mission) { sessions.projectUsage.of(mission) }
    val files = row.library?.files
    DisposableEffect(sessions, mission) { onDispose(sessions.missions.open(mission)) }
    KeepLibrary(sessions, mission, (files ?: 0) > 0)
    val supported = sessions.missions.usage
    LaunchedEffect(used, connection, supported) {
        if (connection != null && supported) used.follow()
    }
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(top = 8.dp, bottom = 20.dp)
            .testTag("project-usage-page"),
        Arrangement.spacedBy(16.dp),
    ) {
        Row(missionSide.fillMaxWidth(), Arrangement.spacedBy(20.dp)) {
            Count("Threads done", row.done, Modifier.weight(1f))
            if (files != null) Count("Files", files, Modifier.weight(1f))
        }
        val report = used.report
        when {
            report != null && supported -> {
                if (connection == null) Box(missionSide) { ConnectionStatus(state) }
                else ReadFailure(used)
                Report(sessions, mission, row, report, directory, openThread)
            }
            connection == null -> Box(missionSide) { ConnectionStatus(state) }
            !supported ->
                Column(missionSide, Arrangement.spacedBy(8.dp)) {
                    Text(TOO_OLD_FOR_USAGE)
                    UpdateHere(sessions)
                }
            used.failure != null -> ReadFailure(used)
            else -> Shapes()
        }
    }
}

@Composable
internal fun ReadFailure(used: ReadUsage) {
    val scope = rememberCoroutineScope()
    used.failure?.let {
        Box(missionSide) {
            FailureLine(it, "project-usage-retry") { scope.launch { used.read() } }
        }
    }
}

@Composable
private fun Count(name: String, value: Long, modifier: Modifier) =
    Column(modifier.semantics(mergeDescendants = true) {}) {
        QuietWords(name)
        Text(
            value.grouped(),
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.headlineMedium,
        )
    }

@Composable
private fun Shapes() {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(WAIT_FOR_SHAPES_MS)
        shown = true
    }
    Column(missionSide.testTag("project-usage-loading"), Arrangement.spacedBy(12.dp)) {
        for (part in listOf(1f, 0.6f, 0.8f, 0.7f)) Box(
            Modifier.fillMaxWidth(part)
                .height(20.dp)
                .then(
                    if (shown) Modifier.background(fillColor(), RoundedCornerShape(6.dp))
                    else Modifier
                )
        )
    }
}

@Composable
private fun Report(
    sessions: MachineSessions,
    mission: String,
    row: EntityData.Mission,
    report: MissionUsage,
    directory: DirectorySnapshot,
    openThread: (String) -> Unit,
) {
    val total = report.totals.tokens
    Column(missionSide, Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
            Arrangement.SpaceBetween,
        ) {
            Text("Tokens")
            Text(compact(total), Modifier.testTag("project-tokens"), fontWeight = FontWeight.Medium)
        }
        Kinds(report.totals)
    }
    val parts = sessions.missions.desk(mission).detail?.parts.orEmpty().associateBy { it.id }
    val files = sessions.library.desk(mission).shelf?.ofThreads.orEmpty()
    val rows = buildList {
        add(UsedRow("coordinator", "Coordinator", report.coordinator.figures))
        for (thread in report.threads) {
            val made =
                listOfNotNull(
                    files[thread.id]?.size?.toLong()?.let(::filesCounted),
                    parts[thread.id]?.pulls?.size?.let(::pullsCounted),
                )
            val session =
                thread.session?.takeIf { row.archivedAt == null && directory.session(it) != null }
            add(UsedRow(thread.id, thread.title, thread.share.figures, made, session))
        }
        report.others?.let { add(UsedRow("others", OUT_OF_PLAN, it)) }
    }
    var all by rememberSaveable(mission) { mutableStateOf(false) }
    Column {
        for (one in if (all) rows else rows.take(SHOWN_AT_FIRST)) UsedLine(one, total, openThread)
        if (rows.size > SHOWN_AT_FIRST)
            Action(
                if (all) "Show fewer" else "Show ${rows.size - SHOWN_AT_FIRST} more",
                "project-usage-more",
                missionSide.padding(top = 4.dp),
                look = Look.TONAL,
            ) {
                all = !all
            }
        if (report.threads.isEmpty() && report.others == null)
            Box(missionSide.padding(vertical = 8.dp)) { QuietWords(NO_THREAD_USED) }
    }
    Box(missionSide) { QuietWords("A turn counts when it has ended.") }
}

private fun pullsCounted(count: Int) =
    when (count) {
        0 -> null
        1 -> "1 pull request"
        else -> "$count pull requests"
    }

@Composable
private fun Kinds(figures: UsageFigures) {
    val palette = LocalWhalesharkColors.current
    val track = fillColor()
    Canvas(
        Modifier.fillMaxWidth()
            .height(8.dp)
            .clip(CircleShape)
            .background(track)
            .clearAndSetSemantics {}
    ) {
        val total = figures.tokens.toDouble().coerceAtLeast(1.0)
        val sizes = kinds.map {
            val used = it.pick(figures)
            if (used.signum() == 0) 0f else (used.toDouble() / total).toFloat().coerceAtLeast(1e-9f)
        }
        val parts = barParts(sizes, size.width, 2.dp.toPx())
        var left = 0f
        parts.forEachIndexed { index, width ->
            drawRect(palette[kinds[index].color], Offset(left, 0f), Size(width, size.height))
            left += width
        }
    }
    FlowRow(
        Modifier.fillMaxWidth(),
        Arrangement.spacedBy(16.dp),
        Arrangement.spacedBy(4.dp),
    ) {
        for (kind in kinds) Row(
            Modifier.semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(6.dp),
            Alignment.CenterVertically,
        ) {
            Box(Modifier.size(10.dp).background(palette[kind.color], swatch))
            Text(kind.label, style = MaterialTheme.typography.bodyMedium)
            Text(
                compact(kind.pick(figures)),
                fontWeight = FontWeight.Medium,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

/** How [width] is shared by the [sizes], so that none but zero is narrower than [least]. */
internal fun barParts(sizes: List<Float>, width: Float, least: Float): List<Float> {
    val shown = sizes.indices.filter { sizes[it] > 0f }.sortedBy { sizes[it] }
    val parts = MutableList(sizes.size) { 0f }
    if (shown.isEmpty()) return parts
    val minimum = minOf(least, width / shown.size)
    var room = width
    var total = sizes.sum()
    for (index in shown) {
        val part = maxOf(minimum, sizes[index] / total * room)
        parts[index] = part
        total -= sizes[index]
        room -= part
    }
    return parts
}

private class UsedRow(
    val id: String,
    val name: String,
    val figures: UsageFigures,
    val made: List<String> = emptyList(),
    val session: String? = null,
)

@Composable
private fun UsedLine(row: UsedRow, total: BigInteger, open: (String) -> Unit) {
    val share = row.figures.tokens.percentOf(total)
    Row(
        Modifier.fillMaxWidth()
            .then(
                if (row.session == null) Modifier.semantics(mergeDescendants = true) {}
                else Modifier.clickable(role = Role.Button) { open(row.session) }
            )
            .testTag("used-${row.id}")
            .heightIn(min = touchTarget)
            .then(missionSide)
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Revealed(row.name.oneLine())
            if (row.made.isNotEmpty()) QuietWords(row.made.joinToString(" · "))
        }
        Text(compact(row.figures.tokens), fontWeight = FontWeight.Medium)
        Text(
            share.orEmpty(),
            Modifier.widthIn(min = 40.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.End,
        )
    }
}
