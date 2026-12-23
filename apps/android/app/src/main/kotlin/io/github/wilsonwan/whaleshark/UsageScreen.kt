package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsageGroup
import io.github.wilsonwan.whaleshark.protocol.UsagePriced
import io.github.wilsonwan.whaleshark.protocol.UsageReport
import io.github.wilsonwan.whaleshark.protocol.UsageRow
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.pageTitle
import java.math.BigInteger
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.roundToLong

internal val agentColors =
    mapOf(
        "claudecode" to ColorTokens.usageClaudecode,
        "codex" to ColorTokens.usageCodex,
        "antigravity" to ColorTokens.usageAntigravity,
        "grok" to ColorTokens.usageGrok,
        "copilot" to ColorTokens.usageCopilot,
        "opencode" to ColorTokens.usageOpencode,
        "pi" to ColorTokens.usagePi,
    )

@Composable
private fun agentColor(agent: String): Color =
    LocalWhalesharkColors.current[agentColors[agent] ?: ColorTokens.textMuted]

private class MixPart(
    val label: String,
    val color: ColorToken,
    val pick: (UsageFigures) -> BigInteger,
)

private val mix =
    listOf(
        MixPart("Input", ColorTokens.usageInput) { it.input },
        MixPart("Output", ColorTokens.usageOutput) { it.output },
        MixPart("Cache read", ColorTokens.usageCacheRead) { it.cacheRead },
        MixPart("Cache write", ColorTokens.usageCacheWrite) { it.cacheWrite },
    )

@Composable
internal fun UsageScreen(frame: Frame, state: UsageState, sources: List<UsageSource>) {
    val links = sources.map { key(it.id) { it.sessions.link.state.collectAsState().value } }
    LifecycleResumeEffect(state) { onPauseOrDispose { state.leave() } }
    LifecycleResumeEffect(
        sources,
        links,
        state.metric,
        state.days,
        state.agent,
        state.by,
        state.machine,
    ) {
        state.observe(sources)
        onPauseOrDispose {}
    }
    val shown = state.shown(sources)
    val refresh = { state.observe(sources, refresh = true) }
    var pulled by remember { mutableStateOf(false) }
    LaunchedEffect(pulled, state.loading) { if (!state.loading) pulled = false }
    TabPage(
        frame,
        actions =
            listOf(
                HeaderAction(
                    LineIcons.funnel,
                    "Filter usage",
                    "usage-filter",
                    active = state.machine != null || state.agent != null,
                ) {
                    state.filtering = true
                },
                HeaderAction(
                    LineIcons.refreshCw,
                    "Refresh usage",
                    "usage-refresh",
                    onClick = refresh,
                ),
            ),
        refresh =
            Refresh(pulled && state.loading) {
                pulled = true
                refresh()
            },
        switch = {
            Segments(
                UsageMetric.entries.map { Segment(it.label, "usage-${it.name.lowercase()}") },
                state.metric.ordinal,
                Modifier.padding(switchRoom()),
            ) {
                state.choose(UsageMetric.entries[it])
            }
        },
    ) {
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val split = maxWidth >= 600.dp
            if (state.metric == UsageMetric.LIMITS) Limits(state, shown, split)
            else if (split)
                Row(Modifier.fillMaxSize()) {
                    UsageList(Modifier.weight(1f), "usage-main") { overview(state, shown) }
                    UsageList(Modifier.weight(1f), "usage-details") { details(state, shown, true) }
                }
            else
                UsageList(Modifier.fillMaxSize(), "usage-main") {
                    overview(state, shown)
                    details(state, shown, false)
                }
            if (state.loading && !pulled)
                LinearProgressIndicator(
                    Modifier.align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp)
                        .testTag("usage-reading")
                        .semantics { contentDescription = "Reading usage" }
                )
        }
    }
    if (state.filtering) UsageFilter(state, sources)
}

@Composable
private fun UsageList(modifier: Modifier, tag: String, content: LazyListScope.() -> Unit) =
    LazyColumn(
        modifier.testTag(tag),
        contentPadding = PaddingValues(top = 8.dp, bottom = 16.dp),
        content = content,
    )

private val sectionSide = 22.dp

/** A part of the page, with a thin line above it unless it is the [first]. */
@Composable
private fun Section(
    modifier: Modifier = Modifier,
    first: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.fillMaxWidth()) {
        if (!first) HorizontalDivider(Modifier.padding(horizontal = 8.dp))
        Column(
            Modifier.padding(horizontal = sectionSide, vertical = 16.dp),
            Arrangement.spacedBy(8.dp),
            content = content,
        )
    }
}

private fun LazyListScope.note(content: @Composable () -> Unit) = item {
    Box(Modifier.padding(horizontal = sectionSide, vertical = 6.dp)) { content() }
}

@Composable
private fun Muted(text: String, modifier: Modifier = Modifier) =
    Text(
        text,
        modifier,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun Small(text: String, modifier: Modifier = Modifier, color: Color? = null) =
    Text(
        text,
        modifier,
        color = color ?: MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )

@Composable
private fun CardTitle(text: String) =
    Text(text, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)

private fun numbersFrom(at: Long, now: Long): String {
    val zone = ZoneId.systemDefault()
    val time = Instant.ofEpochMilli(at).atZone(zone)
    val words = time.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
    val today = time.toLocalDate() == Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return "Numbers from " +
        if (today) words else time.format(DateTimeFormatter.ofPattern("d MMM")) + ", $words"
}

/** What to know about this connection's numbers, or null when they are complete and current. */
private fun UsageShown.trouble(now: Long): String? {
    val words =
        listOfNotNull(
            failure,
            "Not up to date".takeIf { failure == null && answer != null && !current },
            answer?.let { numbersFrom(it.at, now) }.takeIf { failure != null || !current },
        )
    return if (words.isEmpty()) null else (listOf(source.name) + words).joinToString(" · ")
}

private fun LazyListScope.status(
    state: UsageState,
    shown: List<UsageShown>,
    empty: Boolean,
    reading: String,
    none: String,
) {
    for (one in shown) {
        one.trouble(state.now())?.let { note { MessageLine(it) } }
        if (one.old) note { UpdateHere(one.source.sessions) }
        if ((one.answer as? UsageAnswer.Report)?.cut == true)
            note { MessageLine("${one.source.name} · Breakdown truncated") }
        if (!empty && one.connection == null && one.answer == null)
            note { Small("${one.source.name} · Not connected") }
        if (!empty && one.waiting && one.scanning)
            note { Small("${one.source.name} · Reading history…") }
    }
    val words =
        when {
            !empty -> null
            shown.any { it.waiting && it.scanning } -> "Reading history…"
            shown.any { it.waiting } -> reading
            shown.any { it.answer != null } -> none
            shown.none { it.connection != null } -> "Not connected"
            else -> null
        }
    if (words != null) note { Small(words, Modifier.testTag("usage-status")) }
}

private val List<UsageShown>.reports
    get() = mapNotNull { it.answer as? UsageAnswer.Report }

private fun LazyListScope.overview(state: UsageState, shown: List<UsageShown>) {
    item {
        Segments(
            usageRanges.map { Segment(rangeLabel(it), "usage-range-$it") },
            usageRanges.indexOf(state.days),
            Modifier.padding(horizontal = 16.dp),
            quiet = true,
        ) {
            state.chooseDays(usageRanges[it])
        }
    }
    val reports = shown.reports
    val used = reports.any { it.report.totals.turns > 0 }
    status(state, shown, !used, "Reading usage…", "No usage in this period")
    if (used) item { Headline(state, reports) }
}

private fun LazyListScope.details(state: UsageState, shown: List<UsageShown>, first: Boolean) {
    val reports = shown.reports.map { it.report }
    if (reports.none { it.totals.turns > 0 }) return
    val total = combine(reports.map { it.totals }) ?: return
    item { Totals(total, first) }
    item { TokenMix(total) }
    breakdown(state, reports)
}

private fun cost(value: Double) = dollars(BigInteger.valueOf((value * 1e6).roundToLong()))

private fun format(value: Double, tokens: Boolean) = if (tokens) compact(value) else cost(value)

private fun dayLabel(at: Long, hourly: Boolean): String =
    Instant.ofEpochMilli(at)
        .atZone(ZoneId.systemDefault())
        .format(
            if (hourly) DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
            else DateTimeFormatter.ofPattern("d MMM")
        )

@Composable
private fun Headline(state: UsageState, answers: List<UsageAnswer.Report>) {
    val reports = answers.map { it.report }
    val tokens = state.metric == UsageMetric.TOKENS
    val total = combine(reports.map { it.totals }) ?: return
    val buckets = answers.maxBy { it.at }.buckets
    val lines =
        trends(answers, buckets, tokens).filter { (_, values) ->
            tokens || values.any { it > 0 } || total.priced == UsagePriced.REPORTED
        }
    val day = state.day?.takeIf { lines.isNotEmpty() }?.let(buckets::nearest)
    val hourly = state.days == 1
    val sessions =
        reports.takeIf { all -> all.all { it.sessions != null } }?.sumOf { it.sessions!! }
    Section(Modifier.testTag("usage-headline"), first = true) {
        Muted(
            headline(total, tokens) + if (day == null) "" else ", " + dayLabel(buckets[day], hourly)
        )
        Text(
            if (day == null) amount(total, tokens)
            else format(lines.sumOf { it.second[day] }, tokens),
            Modifier.testTag("usage-total"),
            style = pageTitle.copy(fontSize = 36.sp, lineHeight = 42.sp),
        )
        if (day == null && sessions != null)
            Muted("%,d".format(sessions) + if (sessions == 1L) " session" else " sessions")
        if (lines.isNotEmpty()) {
            Chart(lines, buckets, tokens, day, hourly) {
                state.day = if (it == day) null else buckets[it]
            }
            for ((agent, values) in lines) AgentAmount(
                agent,
                format(if (day == null) values.sum() else values[day], tokens),
            )
            if (day != null)
                TextButton({ state.day = null }, Modifier.testTag("usage-whole-range")) {
                    Text("Show the whole range")
                }
        }
        if (reports.any { it.trend == null && it.totals.turns > 0 })
            Small("Some connections did not report history.")
    }
}

private val swatch = RoundedCornerShape(4.dp)

@Composable
private fun AgentAmount(agent: String, value: String) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 38.dp).semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.size(10.dp).background(agentColor(agent), swatch))
        AgentIcon(agent, size = 20.dp)
        Text(
            usageAgentName(agent),
            Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(value, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun Chart(
    lines: List<Pair<String, List<Double>>>,
    buckets: List<Long>,
    tokens: Boolean,
    day: Int?,
    hourly: Boolean,
    toggle: (Int) -> Unit,
) {
    val colors = lines.map { agentColor(it.first) }
    val guide = MaterialTheme.colorScheme.outlineVariant
    val marker = MaterialTheme.colorScheme.onSurfaceVariant
    val high = lines.maxOf { (_, values) -> values.maxOrNull() ?: 0.0 }
    val ceiling = chartCeiling(high)
    val size = buckets.size
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().height(160.dp)) {
            Column(
                Modifier.fillMaxHeight().padding(end = 6.dp).clearAndSetSemantics {},
                Arrangement.SpaceBetween,
                Alignment.End,
            ) {
                for (i in 4 downTo 0) Small(axis(ceiling * i / 4, tokens))
            }
            Box(
                Modifier.weight(1f)
                    .fillMaxHeight()
                    .draggable(rememberDraggableState {}, Orientation.Horizontal)
                    .semantics {
                        contentDescription = if (tokens) "Tokens by agent" else "Cost by agent"
                    }
            ) {
                Canvas(Modifier.matchParentSize().clearAndSetSemantics {}) {
                    val step = this.size.width / size
                    for (i in 0..4) {
                        val y = this.size.height * i / 4
                        drawLine(guide, Offset(0f, y), Offset(this.size.width, y), 1f)
                    }
                    fun x(i: Int) = (i + 0.5f) * step
                    fun y(v: Double) = (this.size.height * (1 - v / ceiling)).toFloat()
                    lines.forEachIndexed { n, (_, values) ->
                        val path = Path()
                        values.forEachIndexed { i, v ->
                            if (i == 0) path.moveTo(x(i), y(v)) else path.lineTo(x(i), y(v))
                        }
                        val area =
                            Path().apply {
                                addPath(path)
                                lineTo(x(values.lastIndex), this@Canvas.size.height)
                                lineTo(x(0), this@Canvas.size.height)
                                close()
                            }
                        drawPath(area, colors[n].copy(alpha = 0.08f))
                        drawPath(path, colors[n], style = Stroke(2.dp.toPx()))
                    }
                    if (day != null) {
                        drawLine(marker, Offset(x(day), 0f), Offset(x(day), this.size.height), 1.5f)
                        lines.forEachIndexed { n, (_, values) ->
                            drawCircle(colors[n], 4.dp.toPx(), Offset(x(day), y(values[day])))
                        }
                    }
                }
                Row(Modifier.matchParentSize()) {
                    for (i in 0 until size) {
                        val spoken =
                            dayLabel(buckets[i], hourly) +
                                ": " +
                                lines.joinToString(", ") { (agent, values) ->
                                    usageAgentName(agent) + " " + format(values[i], tokens)
                                }
                        Box(
                            Modifier.weight(1f)
                                .fillMaxHeight()
                                .testTag("usage-day-$i")
                                .clickable(
                                    interactionSource = null,
                                    indication = null,
                                    role = Role.Button,
                                ) {
                                    toggle(i)
                                }
                                .semantics {
                                    contentDescription = spoken
                                    selected = day == i
                                    role = Role.Button
                                }
                        )
                    }
                }
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(top = 4.dp).clearAndSetSemantics {},
            Arrangement.SpaceBetween,
        ) {
            for (f in listOf(0.0, 0.5, 1.0)) Small(
                dayLabel(buckets[((size - 1) * f).toInt()], hourly)
            )
        }
    }
}

@Composable
private fun Totals(total: UsageFigures, first: Boolean) {
    val savings = total.cacheSavingsMicros
    val figures =
        listOf(
            "Cache savings" to (savings?.let(::dollars) ?: "Not reported"),
            "Output" to compact(total.output),
            "Uncached input" to compact(total.input + total.cacheWrite),
            "Cached input" to compact(total.cacheRead),
            "Total tokens processed" to compact(total.tokens),
        )
    Section(Modifier.testTag("usage-totals").semantics { contentDescription = "Totals" }, first) {
        for (pair in figures.chunked(2)) Row(Modifier.fillMaxWidth()) {
            for ((label, value) in pair) Column(
                Modifier.weight(1f).padding(vertical = 4.dp).semantics(mergeDescendants = true) {}
            ) {
                Muted(label)
                Text(
                    value,
                    fontWeight = FontWeight.SemiBold,
                    style = MaterialTheme.typography.titleLarge,
                )
            }
            if (pair.size == 1) Spacer(Modifier.weight(1f))
        }
    }
}

@Composable
private fun TokenMix(total: UsageFigures) {
    val palette = LocalWhalesharkColors.current
    val size = total.tokens
    val parts = mix.map {
        if (size.signum() == 0) 0.0
        else (it.pick(total) * BigInteger.valueOf(10_000) / size).toDouble() / 100
    }
    val track = MaterialTheme.colorScheme.surfaceContainerHighest
    Section(Modifier.testTag("usage-mix")) {
        CardTitle("Token mix")
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(20.dp), Alignment.CenterVertically) {
            Box(
                Modifier.size(104.dp).clearAndSetSemantics {},
                contentAlignment = Alignment.Center,
            ) {
                Canvas(Modifier.matchParentSize()) {
                    val stroke = 14.dp.toPx()
                    val inset = stroke / 2
                    val arc =
                        androidx.compose.ui.geometry.Size(
                            this.size.width - stroke,
                            this.size.height - stroke,
                        )
                    drawArc(
                        track,
                        0f,
                        360f,
                        false,
                        Offset(inset, inset),
                        arc,
                        style = Stroke(stroke),
                    )
                    var start = -90f
                    parts.forEachIndexed { i, part ->
                        val sweep = (part * 3.6).toFloat()
                        drawArc(
                            palette[mix[i].color],
                            start,
                            sweep,
                            false,
                            Offset(inset, inset),
                            arc,
                            style = Stroke(stroke),
                        )
                        start += sweep
                    }
                }
                Text(compact(size), fontWeight = FontWeight.SemiBold)
            }
            Column(Modifier.weight(1f), Arrangement.spacedBy(6.dp)) {
                mix.forEachIndexed { i, part ->
                    Row(
                        Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                        Arrangement.spacedBy(8.dp),
                        Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(10.dp).background(palette[part.color], swatch))
                        Text(part.label, Modifier.weight(1f))
                        Text("%.1f%%".format(parts[i]), fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}

internal fun UsageRow.label() =
    when (this) {
        is UsageRow.Model -> model ?: "Default"
        is UsageRow.Project -> if (removed) "$name (removed)" else name
        is UsageRow.Session -> title.ifEmpty { "Untitled session" }
    }

private fun UsageRow.agent() =
    when (this) {
        is UsageRow.Model -> agent
        is UsageRow.Session -> agent
        is UsageRow.Project -> null
    }

private const val SHOWN_ROWS = 100

private fun LazyListScope.breakdown(state: UsageState, reports: List<UsageReport>) {
    item { Breakdown(state, reports) }
}

@Composable
private fun Breakdown(state: UsageState, reports: List<UsageReport>) {
    val tokens = state.metric == UsageMetric.TOKENS
    val rows = reports.flatMap { it.rows }
    fun size(row: UsageRow) =
        if (tokens) row.figures.tokens.toDouble() else row.figures.costMicros.toDouble()
    val most = rows.maxOfOrNull(::size)?.coerceAtLeast(1.0) ?: 1.0
    val agents = reports.flatMap { report -> report.trend.orEmpty().map { it.agent } }.distinct()
    var choosing by remember { mutableStateOf(false) }
    val groups = listOf("Model", "Project", "Session")
    Section(Modifier.testTag("usage-breakdown")) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { CardTitle("Breakdown") }
            Box {
                Chip(
                    groups[state.by.ordinal],
                    "usage-by",
                    label = "Breakdown by ${groups[state.by.ordinal]}",
                    opens = true,
                    filled = true,
                ) {
                    choosing = true
                }
                RoundMenu(choosing, { choosing = false }) {
                    groups.forEachIndexed { i, group ->
                        MenuItem(group, null, "usage-by-${group.lowercase()}") {
                            choosing = false
                            state.by = UsageGroup.entries[i]
                        }
                    }
                }
            }
        }
        rows.take(SHOWN_ROWS).forEachIndexed { index, row ->
            val agent = row.agent() ?: agents.singleOrNull()
            val color = agent?.let { agentColor(it) } ?: MaterialTheme.colorScheme.primary
            val share = (size(row) / most).toFloat().coerceIn(0f, 1f)
            Column(
                Modifier.fillMaxWidth()
                    .padding(vertical = 4.dp)
                    .testTag("usage-row-$index")
                    .semantics(mergeDescendants = true) {},
                Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    Arrangement.spacedBy(8.dp),
                    Alignment.CenterVertically,
                ) {
                    row.agent()?.let { AgentIcon(it, size = 18.dp) }
                    Text(
                        row.label(),
                        Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(amount(row.figures, tokens), fontWeight = FontWeight.Medium)
                }
                Track(share, color)
            }
        }
        if (rows.size > SHOWN_ROWS)
            Small("Showing the first $SHOWN_ROWS of ${"%,d".format(rows.size)}")
    }
}

@Composable
private fun Track(share: Float, color: Color) {
    Box(
        Modifier.fillMaxWidth()
            .height(8.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape)
    ) {
        Box(Modifier.fillMaxWidth(share).fillMaxHeight().background(color, CircleShape))
    }
}

@Composable
private fun Limits(state: UsageState, shown: List<UsageShown>, split: Boolean) {
    val now = state.now()
    val readings = shown.flatMap { one ->
        (one.answer as? UsageAnswer.Limits)?.entries.orEmpty().map {
            Reading(one.source.id, one.source.name, it, one.current)
        }
    }
    val plans = accounts(readings.filter { state.agent == null || it.entry.agent == state.agent })
    val reading = "Reading plan limits…"
    val unread = readings.any { it.entry.state == LimitState.WAITING }
    UsageList(Modifier.fillMaxSize(), "usage-plans") {
        status(
            state,
            shown,
            plans.isEmpty(),
            reading,
            if (unread) reading else "No plan limits reported",
        )
        val rows = if (split) plans.chunked(2) else plans.map { listOf(it) }
        itemsIndexed(rows, { _, row -> row.joinToString { it.key } }) { index, row ->
            if (index > 0) HorizontalDivider(Modifier.padding(horizontal = 8.dp))
            Row(Modifier.fillMaxWidth()) {
                for (plan in row) PlanPart(plan, now, Modifier.weight(1f))
                if (row.size == 1 && split) Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun PlanPart(plan: Plan, now: Long, modifier: Modifier) {
    val colors = LocalWhalesharkColors.current
    Section(modifier.testTag("usage-plan-${plan.agent}"), first = true) {
        Row(
            Modifier.padding(bottom = 6.dp).semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            AgentIcon(plan.agent)
            Text(usageAgentName(plan.agent), style = MaterialTheme.typography.titleMedium)
            planName(plan.agent, plan.limits.plan)?.let { Muted(it) }
        }
        for (window in plan.limits.windows) {
            val left = window.percentUsed?.let { Math.round((100 - it) * 10) / 10.0 }
            val resets = window.resetsAt?.takeIf { it > now }
            val low = left != null && left < 15
            Column(
                Modifier.fillMaxWidth().padding(bottom = 10.dp).semantics(
                    mergeDescendants = true
                ) {},
                Arrangement.spacedBy(5.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    Arrangement.spacedBy(8.dp),
                    Alignment.CenterVertically,
                ) {
                    Text(windowName(plan.agent, window), Modifier.weight(1f))
                    left?.let {
                        Text(
                            (if (it == Math.floor(it)) it.toLong().toString() else it.toString()) +
                                "% left",
                            color =
                                if (low) colors[ColorTokens.statusApprBadgeFg]
                                else Color.Unspecified,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
                left?.let {
                    Track(
                        (it / 100).toFloat(),
                        if (low) colors[ColorTokens.highlightIcon] else agentColor(plan.agent),
                    )
                }
                resets?.let { Muted("Resets in " + timeLeft(it - now)) }
            }
        }
        val resets = resets(plan, now)
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
            Muted(plan.names.joinToString(", "), Modifier.weight(1f))
            when {
                !plan.current -> Muted("Previous reading")
                resets.isNotEmpty() -> Muted(resets.joinToString(" · "))
            }
        }
    }
}

@Composable
private fun UsageFilter(state: UsageState, sources: List<UsageSource>) {
    val names = sources.flatMap { s -> s.sessions.agents.cached.map { it.id } }
    val agents = (usageAgents + names).distinct().sortedBy(::usageAgentName)
    Sheet("Show usage for", { state.filtering = false }) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            if (sources.size > 1) {
                FilterTitle("Connection")
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip(
                        "All connections",
                        "usage-connection-all",
                        selected = state.machine == null,
                    ) {
                        state.machine = null
                    }
                    for (source in sources) Chip(
                        source.name,
                        "usage-connection-${source.id}",
                        selected = state.machine == source.id,
                        enabled = source.connection != null,
                    ) {
                        state.machine = source.id
                    }
                }
            }
            FilterTitle("Agent")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip("All agents", "usage-agent-all", selected = state.agent == null) {
                    state.agent = null
                }
                for (agent in agents) Chip(
                    usageAgentName(agent),
                    "usage-agent-$agent",
                    icon = { AgentIcon(agent, size = 18.dp) },
                    selected = state.agent == agent,
                ) {
                    state.agent = agent
                }
            }
        }
    }
}

@Composable
private fun FilterTitle(text: String) =
    Text(
        text,
        Modifier.padding(top = 8.dp).semantics { heading() },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.labelLarge,
    )
