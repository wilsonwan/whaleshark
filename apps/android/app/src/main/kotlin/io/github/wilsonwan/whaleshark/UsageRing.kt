package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp as lerpPixels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentLimits
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.LimitChoice
import io.github.wilsonwan.whaleshark.protocol.LimitState
import io.github.wilsonwan.whaleshark.protocol.LimitWindow
import io.github.wilsonwan.whaleshark.protocol.SessionContext
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.delay

private const val EVERY_MODEL = "all models"
private const val MOST_USED = 3
private val ringSize = 20.dp
private val readLimitsEvery = 5.minutes

/** The ring under the message box of a session of a project, and what a press on it shows. */
@Stable
internal class UsageRing(
    val sessions: MachineSessions,
    val of: MissionOf,
    val openSession: (String) -> Unit,
) {
    var shown by mutableStateOf(false)
    var project by mutableStateOf(false)
}

/** Null for a session that is not the coordinator's and not that of a thread. */
@Composable
internal fun rememberUsageRing(
    sessions: MachineSessions?,
    row: SessionRow?,
    openSession: (String) -> Unit,
): UsageRing? {
    val of = (row?.owner as? MissionOf)?.takeIf { it.session == row.id }
    val open by rememberUpdatedState(openSession)
    return remember(sessions, of) {
        if (sessions == null || of == null) null else UsageRing(sessions, of) { open(it) }
    }
}

/** What fills the ring, from 0 to 1, and the same in [words]. */
internal data class RingFill(val share: Float, val warns: Boolean, val words: String)

private fun letters(text: String) = text.lowercase().filter { it in 'a'..'z' || it in '0'..'9' }

/** What is used of the limit in percent, or null when that is not known or it began anew. */
internal fun LimitWindow.usedNow(now: Long) = percentUsed?.takeIf {
    resetsAt == null || resetsAt!! > now
}

internal fun isLow(used: Double) = 100 - used < LOW_PERCENT

/** The window with the least left among those that count for the [model]. */
internal fun List<LimitWindow>.tightest(model: String?, now: Long) = filter { window ->
    val scope = window.scope
    window.usedNow(now) != null &&
        (scope == null ||
            scope.lowercase() == EVERY_MODEL ||
            model != null && letters(scope) in letters(model))
}
    .maxByOrNull { it.usedNow(now)!! }

internal fun percentWords(percent: Double) =
    BigDecimal(percent).setScale(1, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString() + "%"

internal fun ringFill(
    agent: String,
    model: String?,
    windows: List<LimitWindow>,
    context: SessionContext?,
    now: Long,
    time: TimeWords,
): RingFill {
    val tightest = windows.tightest(model, now)
    val used = tightest?.usedNow(now)
    val full = context?.nearlyFull == true
    val contextWords = context?.let { "Context: ${it.percent}% used" }
    if (tightest == null || used == null)
        return RingFill(context?.share ?: 0f, full, contextWords ?: "Usage")
    val reset = tightest.resetsAt?.let { ", resets ${time.on(it, now)}" }.orEmpty()
    return RingFill(
        (used / 100).toFloat().coerceIn(0f, 1f),
        isLow(used) || full,
        "${windowName(agent, tightest)}: ${percentWords(used)} used$reset" +
            if (full) ". $contextWords" else "",
    )
}

/** Reads the limits of [agent] now, after each [reset], and [every] so often. */
@Composable
internal fun ReadLimits(
    sessions: MachineSessions?,
    connection: Connected?,
    agent: String,
    reset: Long?,
    every: Duration? = null,
    read: (AgentLimits?) -> Unit,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(sessions, connection, agent, reset, lifecycle) {
        if (sessions == null || connection == null) return@LaunchedEffect
        suspend fun readUntilSettled() {
            var pendingReset = reset
            while (true) {
                val answer = sessions.actions.usageLimits(connection, refresh = false)
                if (answer !is SessionResult.Success) break
                val entry = answer.value.find { it.agent == agent }
                read(entry)
                if (entry?.state != LimitState.WAITING) {
                    if (entry?.stillBefore(pendingReset) != true) break
                    pendingReset = null
                }
                delay(USAGE_SCAN_PAUSE_MS)
            }
        }
        if (every == null) readUntilSettled()
        else
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) {
                    readUntilSettled()
                    delay(every)
                }
            }
    }
}

/** What the ring and its sheet show of the [session]. Null when the sheet would be empty. */
@Stable
internal class RingFacts(
    val fill: RingFill,
    val limits: AgentLimits?,
    val context: SessionContext?,
    val compacts: Boolean,
    val now: Long,
) {
    val windows
        get() = limits?.limits?.windows.orEmpty()

    val unanswered
        get() = windows.isEmpty() && limits?.choice == LimitChoice.OPEN
}

@Composable
internal fun UsageRing.facts(session: EntityData.Session, agent: Agent?): RingFacts? {
    val connection = sessions.connection
    val kept = sessions.projectUsage.limits
    val limits = kept[session.agent]
    val windows = limits?.limits?.windows.orEmpty()
    val reset = limitReset(windows)
    ReadLimits(sessions, connection, session.agent, reset, readLimitsEvery) {
        if (it == null) kept.remove(session.agent) else kept[session.agent] = it
    }
    val context = session.context.takeIf { agent?.contextUsage != false }
    val read = connection?.let { sessions.models.current(it, session.agent) }
    val models = (read as? SessionResult.Success)?.value ?: sessions.models.lastKnown(session.agent)
    val model = session.choice.running(models)?.id ?: session.choice.model
    val now = maxOf(reset ?: 0L, System.currentTimeMillis())
    val facts =
        RingFacts(
            ringFill(session.agent, model, windows, context, now, rememberTimeWords()),
            limits,
            context.takeIf { of.part != null },
            agent?.compact == true,
            now,
        )
    val asks = facts.unanswered && LocalOpenLimits.current != null
    val empty = windows.isEmpty() && !asks && facts.context == null && !sessions.missions.usage
    return facts.takeUnless { empty }
}

/** It is as wide as [share] says, as the closed box has no room for it. */
@Composable
internal fun RingButton(ring: UsageRing, fill: RingFill, share: Float) {
    if (share == 0f) return
    val colors = LocalWhalesharkColors.current
    val track = MaterialTheme.colorScheme.outlineVariant
    val color = if (fill.warns) colors[ColorTokens.highlightIcon] else colors[ColorTokens.textMuted]
    Box(
        Modifier.layout { measurable, constraints ->
                val child = measurable.measure(constraints.copy(minWidth = 0))
                val width = lerpPixels(0, child.width, share * share * share)
                layout(width, child.height) { child.placeRelative(0, 0) }
            }
            .graphicsLayer { alpha = share }
            .size(touchTarget)
            .clip(CircleShape)
            .clickable(role = Role.Button) { ring.shown = true }
            .testTag("usage-ring")
            .semantics { contentDescription = fill.words },
        Alignment.Center,
    ) {
        Canvas(Modifier.size(ringSize)) {
            val width = 2.5.dp.toPx()
            val corner = Offset(width / 2, width / 2)
            val inner = Size(size.width - width, size.height - width)
            drawCircle(track, inner.width / 2, style = Stroke(width))
            if (fill.share > 0f)
                drawArc(
                    color,
                    -90f,
                    360f * fill.share,
                    useCenter = false,
                    corner,
                    inner,
                    style = Stroke(width, cap = StrokeCap.Round),
                )
        }
    }
}

@Composable
internal fun RingSheets(ring: UsageRing, facts: RingFacts?, agent: String) {
    if (ring.shown && facts != null)
        Sheet(USAGE_LABEL, { ring.shown = false }) { RingSheet(ring, facts, agent) }
    if (ring.project)
        MissionUsageSheet(
            ring.sessions,
            ring.of.mission,
            { ring.project = false },
            ring.openSession,
        )
}

@Composable
private fun ColumnScope.RingSheet(ring: UsageRing, facts: RingFacts, agent: String) {
    val sessions = ring.sessions
    val of = ring.of
    val counts = sessions.missions.usage
    val used = remember(sessions, of) { sessions.projectUsage.of(of.mission, of.part) }
    LaunchedEffect(used, sessions.connection) { used.read() }
    val leave = { act: () -> Unit ->
        ring.shown = false
        act()
    }
    val parts = buildList {
        if (of.part != null && counts) add(@Composable { ThisThread(ring, used) })
        facts.context?.let { add(@Composable { ContextUsed(it, facts.compacts) }) }
        if (facts.windows.isNotEmpty() || facts.unanswered)
            add(@Composable { LimitsUsed(sessions, facts, agent, leave) })
        if (of.part == null && counts) add(@Composable { MostUsed(ring, used, leave) })
    }
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(bottom = 12.dp)
            .testTag("ring-sheet")
    ) {
        parts.forEachIndexed { index, part ->
            if (index > 0) HorizontalDivider(missionSide)
            part()
        }
        if (counts) {
            HorizontalDivider(missionSide)
            SheetRow(
                "See the usage of the project",
                "see-project-usage",
                opens { leave { ring.project = true } },
                plain = true,
            )
        }
    }
}

@Composable
private fun RingPart(
    title: String,
    tag: String,
    aside: @Composable () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) =
    Column(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag(tag),
        Arrangement.spacedBy(4.dp),
    ) {
        Row(
            missionSide.fillMaxWidth().heightIn(min = 32.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Text(
                revealHidden(title),
                Modifier.weight(1f).semantics { heading() },
                inlineContent = marks,
                fontWeight = FontWeight.Medium,
            )
            aside()
        }
        content()
    }

@Composable
private fun LimitsUsed(
    sessions: MachineSessions,
    facts: RingFacts,
    agent: String,
    leave: (() -> Unit) -> Unit,
) {
    val open = LocalOpenLimits.current
    val time = rememberTimeWords()
    val openLimits = open?.let { { leave { it(sessions.machineId, agent) } } }
    val plan = planName(agent, facts.limits?.limits?.plan)
    val title = listOfNotNull("Limits of ${sessions.agents.name(agent)}", plan).joinToString(" · ")
    RingPart(
        title,
        "ring-limits",
        {
            if (openLimits != null && facts.windows.isNotEmpty())
                Chip("See all", "see-all-limits", onClick = openLimits)
        },
    ) {
        if (facts.windows.isEmpty() && openLimits != null)
            Action(
                "Choose whether to read them",
                "ring-choose-limits",
                missionSide,
                onClick = openLimits,
            )
        Column(missionSide.padding(top = 4.dp)) {
            for (window in facts.windows) {
                val used = window.usedNow(facts.now)
                val low = used != null && isLow(used)
                val colors = LocalWhalesharkColors.current
                Meter(
                    windowName(agent, window),
                    used?.let { "${percentWords(it)} used" },
                    used?.let { (it / 100).toFloat().coerceIn(0f, 1f) },
                    if (low) colors[ColorTokens.highlightIcon] else agentColor(agent),
                    low,
                    window.resetsAt
                        ?.takeIf { it > facts.now }
                        ?.let { "Resets ${time.on(it, facts.now)}" },
                )
            }
        }
    }
}

@Composable
private fun ContextUsed(context: SessionContext, compacts: Boolean) {
    val colors = LocalWhalesharkColors.current
    Column(missionSide.fillMaxWidth().padding(vertical = 12.dp).testTag("ring-context")) {
        Meter(
            "Context",
            "${context.percent}% used",
            context.share,
            if (context.nearlyFull) colors[ColorTokens.highlightIcon]
            else colors[ColorTokens.textMuted],
            context.nearlyFull,
            "${context.used.grouped()} of ${context.limit.grouped()} tokens",
        )
        if (compacts)
            QuietWords("The agent compacts the conversation by itself when this gets full.")
    }
}

/** The answer to one question about the use, or in its place why there is none. */
@Composable
private fun ColumnScope.Answered(ring: UsageRing, used: ReadUsage, rows: Int) {
    val connected = ring.sessions.connection != null
    ReadFailure(used)
    if (used.report == null && used.failure == null) {
        if (connected) Spacer(Modifier.height(touchTarget * rows).testTag("ring-loading"))
        else Box(missionSide) { QuietWords(NEEDS_CONNECTION) }
    }
}

@Composable
private fun MostUsed(ring: UsageRing, used: ReadUsage, leave: (() -> Unit) -> Unit) {
    val directory = ring.sessions.directoryNow()
    val detail = ring.sessions.missions.desk(ring.of.mission).detail
    val report = used.report
    val total = report?.totals?.tokens
    RingPart(
        "Threads that used the most",
        "ring-threads",
        { if (total != null) QuietWords("share of ${compact(total)} tokens") },
    ) {
        Answered(ring, used, MOST_USED)
        if (report == null || total == null) return@RingPart
        if (report.threads.isEmpty()) Box(missionSide) { QuietWords(NO_THREAD_USED) }
        for (thread in report.threads.take(MOST_USED)) {
            val face =
                directory.face(
                    ring.of.mission,
                    ThreadMention(thread.id, thread.session, thread.title),
                    detail,
                )
            SheetRow(
                thread.title.oneLine(),
                "ring-thread-${thread.id}",
                opens(face.session != null) {
                    face.session?.let { leave { ring.openSession(it) } }
                },
                plain = true,
                icon = {
                    Box(Modifier.width(36.dp), Alignment.Center) {
                        face.state?.let { ThreadSign(it, still = true) }
                    }
                },
            ) {
                QuietWords(thread.share.figures.tokens.withShareOf(total))
            }
        }
    }
}

@Composable
private fun ThisThread(ring: UsageRing, used: ReadUsage) {
    val part = ring.of.part ?: return
    val report = used.report
    val thread = report?.threads?.find { it.id == part }
    RingPart("This thread", "ring-this-thread", { QuietWords("share of the project") }) {
        Answered(ring, used, 1)
        if (report == null) return@RingPart
        val directory = ring.sessions.directoryNow()
        val name =
            directory.threadOf(ring.of.mission, part)?.title ?: thread?.title ?: "This thread"
        Row(
            missionSide.fillMaxWidth().semantics(mergeDescendants = true) {},
            Arrangement.spacedBy(12.dp),
        ) {
            Box(Modifier.weight(1f)) { Revealed(name.oneLine(), maxLines = 2) }
            QuietWords(thread?.share?.figures?.tokens?.withShareOf(report.totals.tokens) ?: "0")
        }
    }
}
