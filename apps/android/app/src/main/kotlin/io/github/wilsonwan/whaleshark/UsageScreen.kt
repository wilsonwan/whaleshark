package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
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
internal fun agentColor(agent: String): Color =
    ownColor(agent) ?: LocalWhalesharkColors.current[agentColors[agent] ?: ColorTokens.textMuted]

/** The names of agents in Usage: the person's own, or the usual ones. */
@Composable
private fun usageNames(): (String) -> String {
    val details = LocalAgentDetails.current
    return remember(details) {
        { agent -> details[agent]?.name?.marked() ?: usageAgentName(agent) }
    }
}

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
    val chosen = sources.filter { state.machine == null || it.id == state.machine }
    val outside = outsideComputers(state, chosen)
    val asking = outside.waiting()
    val outsideAnswers = sources.map { key(it.id) { it.sessions.outsideAnswers() } }
    LifecycleResumeEffect(state, outsideAnswers) {
        state.observe(sources)
        onPauseOrDispose {}
    }
    var off by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var said by remember { mutableStateOf("") }
    val figures = remember { FocusRequester() }
    var inQuestion by remember { mutableStateOf(false) }
    LaunchedEffect(asking.isEmpty()) {
        if (asking.isEmpty() && inQuestion) {
            inQuestion = false
            figures.requestFocus()
        }
    }
    var choosing by rememberSaveable { mutableStateOf(false) }
    val question: LazyListScope.() -> Unit = {
        if (asking.isNotEmpty())
            item("usage-question") {
                OutsideQuestion(
                    state,
                    asking,
                    chosen.size,
                    off,
                    { agent, on -> off = if (on) off - agent else off + agent },
                    { if (it) inQuestion = true },
                ) {
                    off = emptyList()
                    said = "Your choice was saved."
                }
            }
    }
    val words = if (asking.isEmpty()) outside.countedWords(state.agent, usageNames()) else null
    val counted: LazyListScope.() -> Unit = {
        if (words != null) item("usage-outside") { OutsideLine(words) { choosing = true } }
    }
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
                Modifier.padding(switchRoom()).focusRequester(figures).focusGroup(),
            ) {
                state.choose(UsageMetric.entries[it])
            }
        },
    ) {
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val split = maxWidth >= 600.dp
            if (state.metric == UsageMetric.LIMITS)
                Limits(state, shown, split, asking.isNotEmpty(), question, counted)
            else if (split)
                Row(Modifier.fillMaxSize()) {
                    UsageList(Modifier.weight(1f), "usage-main") {
                        question()
                        overview(state, shown, asking.isNotEmpty())
                        counted()
                    }
                    UsageList(Modifier.weight(1f), "usage-details") { details(state, shown, true) }
                }
            else
                UsageList(Modifier.fillMaxSize(), "usage-main") {
                    question()
                    overview(state, shown, asking.isNotEmpty())
                    details(state, shown, false)
                    counted()
                }
            Box(
                Modifier.size(1.dp).semantics {
                    liveRegion = LiveRegionMode.Polite
                    contentDescription = said
                }
            )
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
    if (choosing && words != null) OutsideSheet(outside, chosen.size > 1) { choosing = false }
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
internal fun Muted(text: String, modifier: Modifier = Modifier, align: TextAlign? = null) =
    Text(
        text,
        modifier,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = align,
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

private fun numbersFrom(at: Long, now: Long, words: TimeWords): String {
    val zone = ZoneId.systemDefault()
    val time = Instant.ofEpochMilli(at).atZone(zone)
    val clock = words.clock(at)
    val today = time.toLocalDate() == Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return "Numbers from " +
        if (today) clock else time.format(DateTimeFormatter.ofPattern("d MMM")) + ", $clock"
}

/** Whether this connection's numbers are not complete or not current. */
private val UsageShown.troubled
    get() = failure != null || answer != null && !current

private fun UsageShown.trouble(now: Long, time: TimeWords): String {
    val words =
        listOfNotNull(
            failure,
            "Not up to date".takeIf { failure == null && answer != null && !current },
            answer?.let { numbersFrom(it.at, now, time) },
        )
    return (listOf(source.name) + words).joinToString(" · ")
}

private fun LazyListScope.status(
    state: UsageState,
    shown: List<UsageShown>,
    empty: Boolean,
    reading: String,
    none: String?,
) {
    for (one in shown) {
        if (one.troubled) note { MessageLine(one.trouble(state.now(), rememberTimeWords())) }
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

private fun LazyListScope.overview(
    state: UsageState,
    shown: List<UsageShown>,
    asking: Boolean,
) {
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
    status(state, shown, !used, "Reading usage…", "No usage in this period".takeUnless { asking })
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

private fun TimeWords.day(at: Long, hourly: Boolean): String =
    if (hourly) clock(at)
    else Instant.ofEpochMilli(at).atZone(zone).format(DateTimeFormatter.ofPattern("d MMM"))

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
    val time = rememberTimeWords()
    val sessions =
        reports.takeIf { all -> all.all { it.sessions != null } }?.sumOf { it.sessions!! }
    Section(Modifier.testTag("usage-headline"), first = true) {
        Muted(
            headline(total, tokens) + if (day == null) "" else ", " + time.day(buckets[day], hourly)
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
            for ((agent, value) in agentAmounts(lines, day, tokens, usageNames())) AgentAmount(
                agent,
                format(value, tokens),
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
            usageNames()(agent),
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
    val time = rememberTimeWords()
    val colors = lines.map { agentColor(it.first) }
    val name = usageNames()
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
                            time.day(buckets[i], hourly) +
                                ": " +
                                lines.joinToString(", ") { (agent, values) ->
                                    name(agent) + " " + format(values[i], tokens)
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
                time.day(buckets[((size - 1) * f).toInt()], hourly)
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
    fun size(row: UsageRow) = if (tokens) row.figures.tokens else row.figures.costMicros
    val rows =
        remember(reports, tokens) {
            reports
                .flatMap { it.rows }
                .groupBy { row ->
                    when (row) {
                        is UsageRow.Model -> row.agent to row.model
                        is UsageRow.Project -> null to row.project
                        is UsageRow.Session -> row.agent to row.session
                    }
                }
                .values
                .map { group ->
                    val first = group.first()
                    if (group.size == 1) return@map first
                    val figures = checkNotNull(combine(group.map { it.figures }))
                    when (first) {
                        is UsageRow.Model -> first.copy(figures = figures)
                        is UsageRow.Project -> first.copy(figures = figures)
                        is UsageRow.Session -> first.copy(figures = figures)
                    }
                }
                .sortedByDescending(::size)
        }
    val most = rows.firstOrNull()?.let(::size)?.toDouble()?.coerceAtLeast(1.0) ?: 1.0
    val agents = reports.flatMap { report -> report.trend.orEmpty().map { it.agent } }.distinct()
    var choosing by remember { mutableStateOf(false) }
    val groups = listOf("Model", "Folder", "Session")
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
                        MenuItem(group, null, "usage-by-${UsageGroup.entries[i].wire}") {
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
            val share = (size(row).toDouble() / most).toFloat().coerceIn(0f, 1f)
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
private fun Limits(
    state: UsageState,
    shown: List<UsageShown>,
    split: Boolean,
    asking: Boolean,
    question: LazyListScope.() -> Unit,
    counted: LazyListScope.() -> Unit,
) {
    var now = clock(if (state.account == null) 60_000 else 1000)
    val all = shown.flatMap { one ->
        val entries = (one.answer as? UsageAnswer.Limits)?.entries.orEmpty()
        key(one.source.sessions) {
            val reset = limitReset(entries.flatMap { it.limits?.windows.orEmpty() })
            if (reset != null) {
                now = maxOf(now, reset)
                LaunchedEffect(reset) { state.refreshLimits(one.source, reset) }
            }
        }
        entries.map {
            Reading(one.source.id, one.source.name, it, one.current && one.failure == null)
        }
    }
    val readings = all.filter { state.agent == null || it.entry.agent == state.agent }
    val name = usageNames()
    val plans = accounts(readings, name)
    val failures = readings.filter { it.entry.state == LimitState.FAILED }
    plans
        .find { it.key == state.account }
        ?.let { plan ->
            val source = shown.first { it.source.id == plan.reading.machine }.source
            AccountSheet(plan, now, state, source)
        }
    val reading = "Reading plan limits…"
    val unread = readings.any { it.entry.state == LimitState.WAITING }
    UsageList(Modifier.fillMaxSize(), "usage-plans") {
        question()
        status(
            state,
            shown,
            plans.isEmpty(),
            reading,
            when {
                unread -> reading
                failures.isNotEmpty() || asking -> null
                else -> "No plan limits reported"
            },
        )
        for (failure in failures) {
            val entry = failure.entry
            val message = entry.message?.takeIf { it.isNotBlank() } ?: "Could not read plan limits."
            note { MessageLine("${failure.name} · ${name(entry.agent)} · $message") }
        }
        val rows = if (split) plans.chunked(2) else plans.map { listOf(it) }
        itemsIndexed(rows, { _, row -> row.joinToString { it.key } }) { index, row ->
            if (index > 0) HorizontalDivider(Modifier.padding(horizontal = 8.dp))
            Row(Modifier.fillMaxWidth()) {
                for (plan in row) PlanPart(
                    plan,
                    now,
                    Modifier.weight(1f).clickable(role = Role.Button) {
                        state.account = plan.key
                    },
                )
                if (row.size == 1 && split) Spacer(Modifier.weight(1f))
            }
        }
        counted()
    }
}

@Composable
private fun PlanPart(plan: Plan, now: Long, modifier: Modifier) {
    Section(modifier.testTag("usage-plan-${plan.agent}"), first = true) {
        Row(
            Modifier.padding(bottom = 6.dp).semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            AgentIcon(plan.agent)
            Text(usageNames()(plan.agent), style = MaterialTheme.typography.titleMedium)
            planName(plan.agent, plan.limits.plan)?.let { Muted(it) }
            Spacer(Modifier.weight(1f))
            RowEnd()
        }
        for (window in plan.limits.windows) LimitPart(plan.agent, window, now)
        val resets = credits(plan, now).map { it.label }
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
private fun AccountSheet(plan: Plan, now: Long, state: UsageState, source: UsageSource) {
    val time = rememberTimeWords()
    val account =
        plan.limits.accountLabel ?: plan.limits.accountKey?.let { "account ${it.take(10)}" }
    val agent = usageNames()(plan.agent)
    val unavailable = state.unavailable(plan, source)
    val available = credits(plan, now)
    var choice by
        remember(plan.reading.entry, source.sessions, unavailable) {
            mutableStateOf<ResetCredit?>(null)
        }
    Sheet("$agent limits", { state.account = null }) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Text(listOfNotNull(account, plan.names.joinToString()).joinToString(" · "))
            for (window in plan.limits.windows) LimitPart(plan.agent, window, now, detail = time)
            HorizontalDivider()
            CardTitle("Reset credits")
            state.notice(plan)?.let { Text(it) }
            if (unavailable != null) Muted(unavailable)
            if (available.isEmpty()) Muted("No resets available")
            else if (unavailable == null && available.none { it.usable(plan) })
                Muted("No usable reset reported")
            for (credit in available) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(credit.label, fontWeight = FontWeight.Medium)
                    for ((expiry, count) in credit.batches) {
                        val prefix = if (credit.batches.size > 1) "$count × " else ""
                        val whenDue = expiry?.let {
                            "Expires in ${timeLeft(it - now)} · ${time.dated(it)}"
                        }
                        Muted(prefix + (whenDue ?: "No expiry reported"))
                    }
                    if (unavailable == null && credit.usable(plan))
                        Action("Use a ${credit.name} reset", "usage-reset-${credit.kind}") {
                            choice = credit
                        }
                }
            }
        }
        choice
            ?.takeIf { it in available }
            ?.let { credit ->
                val target =
                    if (credit.kind == "full")
                        plan.limits.windows
                            .map { windowName(plan.agent, it) }
                            .joined()
                            .ifEmpty { "all limits" }
                    else "${credit.name} limits"
                Confirm(
                    "Reset $target for $agent on $account (${plan.reading.name})? " +
                        "This uses one ${credit.name} reset and cannot be undone. " +
                        "${credit.count - 1} left after this reset.",
                    "Confirm reset",
                    { choice = null },
                ) {
                    choice = null
                    state.spend(plan, source, credit)
                }
            }
    }
}

@Composable
private fun UsageFilter(state: UsageState, sources: List<UsageSource>) {
    val name = usageNames()
    val names = sources.flatMap { s -> s.sessions.agents.cached.map { it.id } }
    val agents = (usageAgents + names).distinct().sortedBy(name)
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
                    name(agent),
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
