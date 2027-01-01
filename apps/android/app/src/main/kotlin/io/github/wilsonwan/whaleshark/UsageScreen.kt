package io.github.wilsonwan.whaleshark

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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.protocol.UsageFigures
import io.github.wilsonwan.whaleshark.protocol.UsageGroup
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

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

internal enum class MixPart(
    val label: String,
    val color: ColorToken,
    val count: (UsageFigures) -> BigInteger,
) {
    INPUT("Input", ColorTokens.usageInput, UsageFigures::input),
    OUTPUT("Output", ColorTokens.usageOutput, UsageFigures::output),
    CACHE_READ("Cache read", ColorTokens.usageCacheRead, UsageFigures::cacheRead),
    CACHE_WRITE("Cache write", ColorTokens.usageCacheWrite, UsageFigures::cacheWrite),
}

private val mix = MixPart.entries

@Composable
internal fun UsageScreen(frame: Frame, state: UsageState, sources: List<UsageSource>) {
    val links = sources.map { key(it.id) { it.sessions.link.state.collectAsState().value } }
    val outsideAnswers = sources.associate { source ->
        source.sessions to key(source.sessions) { source.sessions.outsideAnswers() }
    }
    val time = rememberTimeWords()
    val custom = LocalAgentDetails.current
    val labels =
        remember(custom, time) {
            UsageLabels(
                custom
                    .mapNotNull { (id, detail) -> detail.name?.let { id to it.marked() } }
                    .toMap(),
                time.zone,
                time.hours24,
            )
        }
    val catalogues = sources.map { it.sessions.agents.cached }
    val filterAgents by
        produceState(usageAgents.toList(), catalogues, labels) {
            val worker = sources.firstOrNull()?.sessions?.worker ?: Dispatchers.Default
            value =
                withContext(worker) {
                    val known = catalogues.flatMap { agents -> agents.map { it.id } }
                    (usageAgents + known).sortedBy(labels::name)
                }
        }
    LifecycleResumeEffect(state) { onPauseOrDispose { state.leave() } }
    LifecycleResumeEffect(
        state,
        sources,
        links,
        state.range,
        state.agent,
        state.machine,
        outsideAnswers,
        state.revision,
        labels,
    ) {
        state.observe(sources, labels = labels)
        onPauseOrDispose {}
    }
    val shown = state.shown(sources)
    val page = state.page(shown)
    val limits = state.metric == UsageMetric.LIMITS
    val progress = UsageProgress(shown, page, limits, state.agent)
    val chosen = sources.filter { state.machine == null || it.id == state.machine }
    var pricing by rememberSaveable { mutableStateOf(false) }
    var detail by remember { mutableStateOf<UsageRow.Model?>(null) }
    if (pricing) {
        val models = shown.flatMap {
            (it.answer as? UsageAnswer.Report)?.report?.rows.orEmpty().mapNotNull { row ->
                (row as? UsageRow.Model)?.model
            }
        }
        ModelPricesPage(chosen, detail, models) {
            detail = null
            pricing = false
        }
        return
    }
    detail?.let { ModelDetail(it, { detail = null }) { pricing = true } }
    val outside = outsideComputers(state, chosen, outsideAnswers)
    val asking = remember(outside) { outside.waiting() }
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
    val words =
        remember(outside, state.agent, labels) {
            if (asking.isEmpty()) outside.countedWords(state.agent, labels::name) else null
        }
    val counted: LazyListScope.() -> Unit = {
        if (words != null) item("usage-outside") { OutsideLine(words) { choosing = true } }
    }
    val refresh = { state.observe(sources, refresh = true, labels = labels) }
    var pulled by remember { mutableStateOf(false) }
    LaunchedEffect(pulled, state.loading) { if (!state.loading) pulled = false }
    TabPage(
        frame,
        actions =
            listOf(
                HeaderAction(LineIcons.pencil, "Model prices", "usage-prices") { pricing = true },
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
            if (limits)
                Limits(
                    state,
                    shown,
                    page?.limits?.forAgent(state.agent),
                    progress,
                    split,
                    asking.isNotEmpty(),
                    question,
                    counted,
                )
            else if (split)
                Row(Modifier.fillMaxSize()) {
                    UsageList(state, Modifier.weight(1f), "usage-main") {
                        question()
                        overview(state, shown, page?.summary, progress, asking.isNotEmpty())
                        counted()
                    }
                    UsageList(state, Modifier.weight(1f), "usage-details") {
                        details(state, page?.summary, progress.partial, true) { detail = it }
                    }
                }
            else
                UsageList(state, Modifier.fillMaxSize(), "usage-main") {
                    question()
                    overview(state, shown, page?.summary, progress, asking.isNotEmpty())
                    details(state, page?.summary, progress.partial, false) { detail = it }
                    counted()
                }
            Box(
                Modifier.size(1.dp).semantics {
                    liveRegion = LiveRegionMode.Polite
                    contentDescription = said
                }
            )
            if (state.loading && !pulled && progress.message == null)
                LinearProgressIndicator(
                    Modifier.align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp)
                        .testTag("usage-reading")
                        .semantics { contentDescription = "Reading usage" }
                )
        }
    }
    if (state.filtering) UsageFilter(state, sources, filterAgents)
    if (choosing && words != null) OutsideSheet(outside, chosen.size > 1) { choosing = false }
}

internal data class UsagePlace(
    val range: UsageRange?,
    val machine: String?,
    val agent: String?,
    val column: String,
)

@Composable
private fun UsageList(
    state: UsageState,
    modifier: Modifier,
    tag: String,
    content: LazyListScope.() -> Unit,
) {
    val place = UsagePlace(state.range, state.machine, state.agent, tag)
    key(place) {
        val position = remember { state.position(place) }
        val scroll = rememberLazyListState(position?.first ?: 0, position?.second ?: 0)
        DisposableEffect(scroll) {
            onDispose {
                state.rememberPosition(
                    place,
                    scroll.firstVisibleItemIndex,
                    scroll.firstVisibleItemScrollOffset,
                )
            }
        }
        LazyColumn(
            modifier.testTag(tag),
            state = scroll,
            contentPadding = PaddingValues(top = 8.dp, bottom = 16.dp),
            content = content,
        )
    }
}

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

internal class UsageProgress(
    shown: List<UsageShown>,
    page: UsagePage?,
    limits: Boolean,
    agent: String?,
) {
    val message: String?
    val partial: Boolean

    init {
        val several = shown.size > 1
        val waiting = mutableListOf<String>()
        val scanning = mutableListOf<String>()
        val rows = mutableListOf<String>()
        for (one in shown) {
            if (one.connection == null || one.failure != null) continue
            val part = page?.members?.get(one.source)
            val name = one.source.name.marked()
            when {
                one.scanning || part?.scanning == true -> scanning += name
                part == null || part.pending.any { agent == null || it == agent } -> waiting += name
                part.moreRows -> rows += name
                several && one.refreshing -> waiting += name
                several && part.pending.isEmpty() && part.revision !== one.answer?.revision ->
                    waiting += name
            }
        }
        partial =
            waiting.isNotEmpty() ||
                scanning.isNotEmpty() ||
                rows.isNotEmpty() ||
                shown.any { it.troubled || it.connection == null }
        val words = buildList {
            if (waiting.isNotEmpty())
                add(
                    when {
                        several -> "Waiting for " + waiting.joined()
                        limits -> "Reading plan limits"
                        else -> "Reading usage"
                    }
                )
            if (scanning.isNotEmpty())
                add(if (several) "Reading history on " + scanning.joined() else "Reading history")
            if (rows.isNotEmpty())
                add(if (several) "Reading breakdown on " + rows.joined() else "Reading breakdown")
        }
        message = if (words.isEmpty()) null else words.joinToString(" · ") + "…"
    }
}

@Composable
private fun ProgressLine(words: String) {
    Small(
        words,
        Modifier.testTag("usage-status").semantics { liveRegion = LiveRegionMode.Polite },
    )
}

private fun LazyListScope.status(
    state: UsageState,
    shown: List<UsageShown>,
    progress: UsageProgress,
    empty: Boolean,
    none: String?,
    plans: Boolean = false,
) {
    for (one in shown) {
        if (one.troubled) note { MessageLine(one.trouble(state.now(), rememberTimeWords())) }
        if (one.old) note { UpdateHere(one.source.sessions) }
        val report = one.answer as? UsageAnswer.Report
        if (report?.cut == true || one.failure != null && report?.report?.next != null)
            note { MessageLine("${one.source.name} · Breakdown truncated") }
        if (one.connection == null && one.answer == null && (!empty || shown.size > 1))
            note { Small("${one.source.name} · Not connected") }
    }
    val words =
        when {
            !empty && !plans -> null
            progress.message != null -> progress.message
            !empty -> null
            shown.size <= 1 && shown.none { it.connection != null } -> "Not connected"
            !progress.partial && shown.any { it.answer != null } -> none
            else -> null
        }
    if (words != null) note { ProgressLine(words) }
}

private fun LazyListScope.overview(
    state: UsageState,
    shown: List<UsageShown>,
    summary: UsageSummary?,
    progress: UsageProgress,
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
    status(state, shown, progress, summary == null, "No usage in this period".takeUnless { asking })
    if (summary != null)
        item("usage-headline") {
            Headline(state, summary, progress.partial, progress.message)
        }
}

private fun LazyListScope.details(
    state: UsageState,
    summary: UsageSummary?,
    partial: Boolean,
    first: Boolean,
    open: (UsageRow.Model) -> Unit,
) {
    if (summary == null) return
    item("usage-totals") { Totals(summary, partial, first) }
    if (state.metric == UsageMetric.COST && summary.figures.speed != null)
        item("usage-speed") {
            Box(Modifier.padding(horizontal = sectionSide, vertical = 8.dp)) {
                SpeedFigures(summary.figures)
            }
        }
    item("usage-mix") { TokenMix(summary) }
    val amounts = if (state.metric == UsageMetric.TOKENS) summary.tokens else summary.cost
    item("usage-breakdown") { Breakdown(state, summary.more) }
    itemsIndexed(
        amounts.rows,
        key = { _, row -> row.key },
        contentType = { _, _ -> "usage-row" },
    ) { index, row ->
        BreakdownItem(row, index, open)
    }
    item("usage-end") { Spacer(Modifier.height(16.dp)) }
}

@Composable
private fun Headline(
    state: UsageState,
    summary: UsageSummary,
    partial: Boolean,
    progress: String?,
) {
    val tokens = state.metric == UsageMetric.TOKENS
    val amounts = if (tokens) summary.tokens else summary.cost
    val buckets = summary.buckets
    val day = state.day?.takeIf { amounts.days.isNotEmpty() }?.let(buckets::nearest)
    val selected = if (day == null) amounts.whole else amounts.days[day]
    Section(Modifier.testTag("usage-headline"), first = true) {
        val title = amounts.title + if (partial) " so far" else ""
        Muted(title + if (day == null) "" else ", " + summary.dates[day])
        Text(
            selected.amount,
            Modifier.testTag("usage-total"),
            style = pageTitle.copy(fontSize = 36.sp, lineHeight = 42.sp),
        )
        if (day == null && summary.sessions != null || progress != null) {
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (day == null && summary.sessions != null) Muted(summary.sessions)
                if (progress != null) ProgressLine(progress)
            }
        }
        if (amounts.lines.isNotEmpty()) {
            Chart(amounts, summary.dates, tokens, day) {
                state.day = if (it == day) null else buckets[it]
            }
            for (entry in selected.agents) key(entry.agent) { AgentAmount(entry.agent, entry.text) }
            if (day != null)
                TextButton({ state.day = null }, Modifier.testTag("usage-whole-range")) {
                    Text("Show the whole range")
                }
        }
        if (summary.missingHistory) Small("Some connections did not report history.")
    }
}

internal val swatch = RoundedCornerShape(4.dp)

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
    amounts: UsageAmounts,
    dates: List<String>,
    tokens: Boolean,
    day: Int?,
    toggle: (Int) -> Unit,
) {
    val count = dates.size
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().height(160.dp)) {
            Column(
                Modifier.fillMaxHeight().padding(end = 6.dp).clearAndSetSemantics {},
                Arrangement.SpaceBetween,
                Alignment.End,
            ) {
                for (label in amounts.axis) Small(label)
            }
            Box(
                Modifier.weight(1f)
                    .fillMaxHeight()
                    .draggable(rememberDraggableState {}, Orientation.Horizontal)
                    .semantics {
                        contentDescription = if (tokens) "Tokens by agent" else "Cost by agent"
                    }
            ) {
                ChartLines(Modifier.matchParentSize(), amounts, rememberUpdatedState(day))
                Row(Modifier.matchParentSize()) {
                    for (i in 0 until count) {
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
                                    contentDescription = amounts.days[i].spoken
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
            Small(dates.first())
            Small(dates[(count - 1) / 2])
            Small(dates.last())
        }
    }
}

@Composable
private fun ChartLines(modifier: Modifier, amounts: UsageAmounts, selection: State<Int?>) {
    val lines = amounts.lines
    val colors = lines.map { agentColor(it.agent) }
    val guide = MaterialTheme.colorScheme.outlineVariant
    val marker = MaterialTheme.colorScheme.onSurfaceVariant
    Spacer(
        modifier
            .clearAndSetSemantics {}
            .drawWithCache {
                val step = size.width / amounts.days.size
                val stroke = Stroke(2.dp.toPx())
                val radius = 4.dp.toPx()
                val fills = colors.map { it.copy(alpha = 0.08f) }
                val x = FloatArray(amounts.days.size) { (it + 0.5f) * step }
                val y = lines.map { line -> FloatArray(x.size) { size.height * line.heights[it] } }
                val paths = y.map { heights ->
                    Path().apply {
                        moveTo(x[0], heights[0])
                        for (i in 1 until x.size) lineTo(x[i], heights[i])
                    }
                }
                val bottom = size.height
                val areas = paths.map { path ->
                    Path().apply {
                        addPath(path)
                        lineTo(x.last(), bottom)
                        lineTo(x[0], bottom)
                        close()
                    }
                }
                onDrawBehind {
                    for (i in 0..4) {
                        val height = size.height * i / 4
                        drawLine(guide, Offset(0f, height), Offset(size.width, height), 1f)
                    }
                    for (i in paths.indices) {
                        drawPath(areas[i], fills[i])
                        drawPath(paths[i], colors[i], style = stroke)
                    }
                    val day = selection.value
                    if (day != null) {
                        drawLine(marker, Offset(x[day], 0f), Offset(x[day], bottom), 1.5f)
                        for (i in paths.indices) {
                            drawCircle(colors[i], radius, Offset(x[day], y[i][day]))
                        }
                    }
                }
            }
    )
}

@Composable
private fun Totals(summary: UsageSummary, partial: Boolean, first: Boolean) {
    Section(
        Modifier.testTag("usage-totals").semantics {
            contentDescription = if (partial) "Totals so far" else "Totals"
        },
        first,
    ) {
        for (pair in summary.totals) Row(Modifier.fillMaxWidth()) {
            for ((label, value) in pair) Column(
                Modifier.weight(1f).padding(vertical = 4.dp).semantics(mergeDescendants = true) {}
            ) {
                Muted(
                    if (partial && label == "Total tokens processed") "Tokens processed so far"
                    else label
                )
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
private fun TokenMix(summary: UsageSummary) {
    val palette = LocalWhalesharkColors.current
    val parts = summary.mix
    val track = MaterialTheme.colorScheme.surfaceContainerHighest
    Section(Modifier.testTag("usage-mix")) {
        CardTitle("Token mix")
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(20.dp), Alignment.CenterVertically) {
            Box(
                Modifier.size(104.dp).clearAndSetSemantics {},
                contentAlignment = Alignment.Center,
            ) {
                Spacer(
                    Modifier.matchParentSize().drawWithCache {
                        val width = 14.dp.toPx()
                        val stroke = Stroke(width)
                        val inset = Offset(width / 2, width / 2)
                        val arc =
                            androidx.compose.ui.geometry.Size(
                                size.width - width,
                                size.height - width,
                            )
                        onDrawBehind {
                            drawArc(track, 0f, 360f, false, inset, arc, style = stroke)
                            var start = -90f
                            for (i in parts.indices) {
                                val sweep = parts[i].sweep
                                drawArc(
                                    palette[mix[i].color],
                                    start,
                                    sweep,
                                    false,
                                    inset,
                                    arc,
                                    style = stroke,
                                )
                                start += sweep
                            }
                        }
                    }
                )
                Text(summary.tokenCount, fontWeight = FontWeight.SemiBold)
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
                        Text(parts[i].label, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }
}

@Composable
private fun Breakdown(state: UsageState, more: String?) {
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
        if (more != null) Small(more)
    }
}

@Composable
private fun BreakdownItem(row: BreakdownRow, index: Int, open: (UsageRow.Model) -> Unit) {
    val color = row.color?.let { agentColor(it) } ?: MaterialTheme.colorScheme.primary
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = sectionSide, vertical = 8.dp)
            .then(row.model?.let { Modifier.clickable { open(it) } } ?: Modifier)
            .testTag("usage-row-$index")
            .semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(6.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            row.icon?.let { AgentIcon(it, size = 18.dp) }
            Text(
                row.label,
                Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(row.amount, fontWeight = FontWeight.Medium)
        }
        if (row.model?.customPrice == true) Caption("Personal price")
        Track(row.share, color)
    }
}

@Composable
private fun Limits(
    state: UsageState,
    shown: List<UsageShown>,
    plans: UsagePlans?,
    progress: UsageProgress,
    split: Boolean,
    asking: Boolean,
    question: LazyListScope.() -> Unit,
    counted: LazyListScope.() -> Unit,
) {
    var now = clock(60_000)
    for (one in shown) {
        val windows = (one.answer as? UsageAnswer.Limits)?.windows.orEmpty()
        key(one.source.sessions) {
            val reset = limitReset(windows)
            if (reset != null) {
                now = maxOf(now, reset)
                LaunchedEffect(reset) { state.refreshLimits(one.source, reset) }
            }
        }
    }
    val name = usageNames()
    fun source(plan: UsagePlan) = shown.first { it.source.id == plan.plan.reading.machine }.source
    plans
        ?.plans
        ?.find { it.plan.key == state.account }
        ?.let { plan ->
            AccountSheet(plan, now, state, source(plan))
        }
    val custom =
        if (state.agent != null) emptyList()
        else
            shown.mapNotNull { one ->
                state.customLimits.shown(one.source)?.let { one.source to it }
            }
    val failures = plans?.failures.orEmpty()
    val rows = (if (split) plans?.wide else plans?.narrow).orEmpty()
    UsageList(state, Modifier.fillMaxSize(), "usage-plans") {
        question()
        status(
            state,
            shown,
            progress,
            rows.isEmpty() &&
                custom.none { (_, entry) ->
                    entry.pending || entry.reading != null || entry.error != null
                },
            "No plan limits reported".takeUnless { failures.isNotEmpty() || asking },
            plans = true,
        )
        for (failure in failures) {
            val entry = failure.entry
            val message = entry.message?.takeIf { it.isNotBlank() } ?: "Could not read plan limits."
            note { MessageLine("${failure.name} · ${name(entry.agent)} · $message") }
        }
        itemsIndexed(rows, { _, row -> row.first().plan.key }) { index, row ->
            if (index > 0) HorizontalDivider(Modifier.padding(horizontal = 8.dp))
            Row(Modifier.fillMaxWidth()) {
                for (part in row) PlanPart(
                    part,
                    now,
                    source(part),
                    Modifier.weight(1f).clickable(role = Role.Button) {
                        state.account = part.plan.key
                    },
                )
                if (row.size == 1 && split) Spacer(Modifier.weight(1f))
            }
        }
        for ((computer, entry) in custom) {
            val reading = entry.reading
            val warning = entry.error ?: reading?.message
            if (reading == null || reading.accounts.isEmpty()) {
                if (warning != null) note { MessageLine("${computer.name} · $warning") }
                else if (entry.pending || reading != null)
                    note { Muted("Reading custom limits on ${computer.name}…") }
                continue
            }
            for (account in reading.accounts) {
                val id =
                    "custom/${computer.id}/${reading.name.length}/${reading.name}/${account.id}"
                item(id) {
                    Section(Modifier.testTag("usage-custom-${computer.id}-${account.id}")) {
                        CardTitle("${reading.name} · ${account.label}")
                        for (window in account.windows) LimitPart(
                            "",
                            window,
                            now,
                            MaterialTheme.colorScheme.primary,
                        )
                        if (warning != null) {
                            val ago = reading.readAt?.let { timeLeft(now - it) }.orEmpty()
                            val age = if (ago.isEmpty()) "just now" else "$ago ago"
                            MessageLine("$warning Last read $age.")
                        }
                        Muted(computer.name)
                    }
                }
            }
        }
        counted()
    }
}

@Composable
private fun UsagePlan.available(now: Long, source: UsageSource): List<ResetCredit> {
    var reading by remember(this) { mutableStateOf(this) }
    val expiry = reading.expires ?: return reading.balance
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(this, expiry, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            delay(expiry - System.currentTimeMillis())
            val at = maxOf(expiry, System.currentTimeMillis())
            reading = withContext(source.sessions.worker) { UsagePlan(plan, at) }
        }
    }
    return if (expiry > now) reading.balance else emptyList()
}

@Composable
private fun PlanPart(part: UsagePlan, now: Long, source: UsageSource, modifier: Modifier) {
    val plan = part.plan
    Section(modifier.testTag("usage-plan-${plan.agent}"), first = true) {
        Row(
            Modifier.padding(bottom = 6.dp).semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            AgentIcon(plan.agent)
            Text(usageNames()(plan.agent), style = MaterialTheme.typography.titleMedium)
            part.name?.let { Muted(it) }
            Spacer(Modifier.weight(1f))
            RowEnd()
        }
        for (window in plan.limits.windows) LimitPart(plan.agent, window, now)
        val resets = part.available(now, source)
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
            Muted(part.computers, Modifier.weight(1f))
            when {
                !plan.current -> Muted("Previous reading")
                resets.isNotEmpty() -> Muted(resets.joinToString(" · ") { it.label })
            }
        }
    }
}

@Composable
private fun AccountSheet(part: UsagePlan, reset: Long, state: UsageState, source: UsageSource) {
    val plan = part.plan
    val now = maxOf(reset, remember(part) { System.currentTimeMillis() })
    val time = rememberTimeWords()
    val account =
        plan.limits.accountLabel ?: plan.limits.accountKey?.let { "account ${it.take(10)}" }
    val agent = usageNames()(plan.agent)
    val unavailable = state.unavailable(plan, source)
    val available = part.available(now, source)
    var choice by
        remember(plan.reading.entry, source.sessions, unavailable) {
            mutableStateOf<ResetCredit?>(null)
        }
    Sheet("$agent limits", { state.account = null }) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Text(listOfNotNull(account, part.computers).joinToString(" · "))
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
private fun UsageFilter(state: UsageState, sources: List<UsageSource>, agents: List<String>) {
    val name = usageNames()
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
