package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.rowCorner

private const val ABOUT_DIAGNOSTICS = "What was slow or failed on your computers lately."
private const val SHOWN_AT_FIRST = 6
private const val CLOCK_PERIOD = 60_000L
private val sideRoom = 20.dp
private val twoColumns = 600.dp

/** Asks an agent on [Machine] with a message that the person still has to send. */
private class AskAgent(val ask: (machine: String, text: String) -> Unit, val problem: String?)

@Composable
private fun rememberAskAgent(machines: List<Machine>, asked: (Machine) -> Unit): AskAgent {
    var problem by remember { mutableStateOf<String?>(null) }
    var replace by remember { mutableStateOf<(() -> Unit)?>(null) }
    replace?.let { go ->
        Confirm(
            "Replace the message you were writing in New session?",
            "Replace",
            { replace = null },
        ) {
            replace = null
            go()
        }
    }
    fun propose(machine: Machine, sessions: MachineSessions, text: String) {
        if (sessions.newSession.propose(null, text)) asked(machine)
        else problem = "The message could not be put in New session. Try again."
    }
    return AskAgent(
        { id, text ->
            val machine = machines.find { it.entry.id == id }
            val sessions = machine?.sessions
            if (sessions != null) {
                val projects =
                    sessions.link.directory.snapshot.value
                        .projectList(null, forNewSession = true)
                        .projects
                problem =
                    if (projects.none { it.id != null }) "Add a folder on ${machine.name} first."
                    else blocked(sessions)
                if (problem == null)
                    if (sessions.drafts[DraftKey(sessions.machineId, null)].empty)
                        propose(machine, sessions, text)
                    else replace = { propose(machine, sessions, text) }
            }
        },
        problem,
    )
}

/** What was slow or failed on the computers, and where the time went. */
@Composable
internal fun DiagnosticsPage(
    machines: List<Machine>,
    back: (() -> Unit)?,
    ask: (Machine) -> Unit,
    open: (Machine, session: String) -> Unit,
    openClosing: () -> Unit,
) {
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    var range by rememberSaveable { mutableStateOf(ReportRange.WEEK) }
    val scope = rememberCoroutineScope()
    val state = remember { DiagnosticsState(scope) }
    val one = machines.find { it.entry.id == chosen }
    val shown = one?.let(::listOf) ?: machines
    val sources = machines.map { key(it.entry.id) { it.diagnosticsSource() } }
    LifecycleResumeEffect(state) { onPauseOrDispose { state.leave() } }
    LifecycleResumeEffect(sources, range) {
        state.observe(sources, range)
        onPauseOrDispose {}
    }
    var pulled by remember { mutableStateOf(false) }
    LaunchedEffect(pulled, state.loading) { if (!state.loading) pulled = false }
    val refresh =
        Refresh(pulled && state.loading) {
            pulled = true
            state.observe(sources, range, refresh = true)
        }
    val all = sources.map { state.reading(it, range) }
    val readings = all.filter { one == null || it.source.id == one.entry.id }
    val off = readings.isNotEmpty() && readings.all { it.source.standing == Standing.OFF }
    val canSave = all.any { it.source.standing != Standing.OFF }
    val agent = rememberAskAgent(machines, ask)
    Page("Diagnostics", back, Modifier.testTag("diagnostics")) {
        PullArea(refresh, Modifier.weight(1f).fillMaxWidth()) {
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val split = maxWidth >= twoColumns
                Column(
                    Modifier.fillMaxSize()
                        .testTag("diagnostics-page")
                        .refreshes(refresh)
                        .verticalScroll(rememberScrollState())
                        .padding(bottom = 24.dp)
                ) {
                    if (machines.isEmpty())
                        Quiet(LineIcons.server, "Add a connection to see what was slow or failed.")
                    else {
                        Caption(
                            ABOUT_DIAGNOSTICS,
                            Modifier.padding(start = sideRoom, top = 16.dp, end = sideRoom),
                        )
                        ConnectionChip(
                            machines,
                            one,
                            Modifier.padding(start = sideRoom, top = 8.dp, end = sideRoom),
                            all = { chosen = null },
                        ) {
                            chosen = it
                        }
                        if (canSave)
                            Segments(
                                ReportRange.entries.map { Segment(it.label, "range-${it.wire}") },
                                range.ordinal,
                                Modifier.padding(horizontal = sideRoom, vertical = 8.dp),
                                fit = true,
                                stacks = true,
                            ) {
                                range = ReportRange.entries[it]
                            }
                        Report(state, readings, range, shown, split, agent, open) {
                            QuietLines(all, machines, off)
                            RecordPart(machines)
                            if (canSave)
                                SaveRecord(
                                    all,
                                    range,
                                    Modifier.padding(horizontal = sideRoom, vertical = 8.dp),
                                )
                        }
                    }
                    ClosingGroup(openClosing)
                }
            }
        }
    }
}

@Composable
private fun QuietLines(
    readings: List<DiagnosticsReading>,
    machines: List<Machine>,
    off: Boolean,
) {
    if (off)
        Text(
            "The record is off, so there is nothing to show.",
            Modifier.padding(horizontal = sideRoom, vertical = 12.dp).testTag("record-off"),
        )
    for ((reason, group) in readings.groupBy { it.source.standing to it.failure }) {
        val (standing, failure) = reason
        val names = group.map { it.source.name }.joined()
        val many = group.size > 1
        val line =
            when {
                standing == Standing.AWAY ->
                    "$names ${if (many) "are" else "is"} offline and left out."
                standing == Standing.TOO_OLD ->
                    "$names ${if (many) "have" else "has"} an older server that cannot report this. " +
                        if (many) "Update them." else "Update it."
                standing == Standing.OFF && !off -> "The record is off on $names."
                failure != null -> "$names could not be read. $failure"
                else -> continue
            }
        Column(Modifier.padding(horizontal = sideRoom, vertical = 4.dp)) {
            Caption(line)
            if (standing == Standing.TOO_OLD) {
                val ids = group.map { it.source.id }
                UpdateAll(machines.filter { it.entry.id in ids }, inReport = true)
            }
        }
    }
}

@Composable
private fun Report(
    state: DiagnosticsState,
    readings: List<DiagnosticsReading>,
    range: ReportRange,
    machines: List<Machine>,
    split: Boolean,
    agent: AskAgent,
    open: (Machine, String) -> Unit,
    record: @Composable () -> Unit,
) {
    val reports = readings.mapNotNull { reading ->
        reading.report?.let { ComputerReport(reading.source.id, reading.source.name, it) }
    }
    val merged = remember(reports.map { it.report to it.name }) { merge(reports) }
    val times = rememberTimeWords()
    val words = remember(times) { DiagnosticsWords(times.zone, times.hours24) }
    val several = machines.size > 1
    val late = readings.filter { it.stale }.map { it.source.name }
    val room = Modifier.padding(horizontal = sideRoom)
    if (merged.findings.isNotEmpty() || reports.isNotEmpty() && late.isEmpty()) {
        if (merged.empty)
            Text(
                "Nothing was recorded in this time.",
                room.padding(vertical = 12.dp).testTag("diagnostics-empty"),
            )
        else {
            Group("What happened")
            Findings(merged, several, range, words, agent)
        }
    }
    if (late.isNotEmpty())
        Caption(
            if (reports.isEmpty()) "Reading the record…" else "Still reading ${late.joined()}…",
            room.padding(vertical = 4.dp).testTag("diagnostics-reading").semantics {
                liveRegion = LiveRegionMode.Polite
            },
        )
    record()
    Column {
        if (merged.columns.any { it.parts.total > 0 }) {
            Group("Where the time went")
            TimeColumns(merged.columns, range, words, split, room.padding(top = 8.dp))
        }
        if (merged.things.isNotEmpty()) {
            Group("How long things take")
            Things(merged, range, words, room)
        }
        if (merged.turns.isNotEmpty()) {
            Group("Longest turns")
            val longest = merged.turns.maxOf { it.turn.ms }
            for ((index, on) in merged.turns.withIndex()) {
                val machine = machines.find { it.entry.id == on.machine } ?: continue
                key(on.machine, on.turn.session, on.turn.start) {
                    val session = machine.sessionOf(state, on.turn.session)
                    Turn(on, "turn-$index", session, several, longest, words) {
                        open(machine, on.turn.session)
                    }
                }
            }
        }
    }
}

@Composable
private fun Machine.sessionOf(state: DiagnosticsState, id: String): TurnSession? {
    val listed = directory().session(id)?.data as? EntityData.Session
    return listed?.let { TurnSession.Found(it.shownTitle(id)) } ?: state.session(entry.id, id)
}

@Composable
private fun Findings(
    merged: MergedReport,
    several: Boolean,
    range: ReportRange,
    words: DiagnosticsWords,
    agent: AskAgent,
) {
    var all by rememberSaveable { mutableStateOf(false) }
    val room = Modifier.padding(horizontal = sideRoom, vertical = 6.dp)
    val tooYoung =
        if (merged.young.isEmpty()) null
        else
            "There is too little to compare with yet" +
                (if (several) " on ${merged.young.joined()}" else "") +
                "."
    val now = clock(CLOCK_PERIOD)
    val period =
        if (range == ReportRange.UPDATE) "since the update" else "in the last ${range.label}"
    if (merged.findings.isEmpty())
        Text(
            tooYoung?.let { "Nothing failed. $it" } ?: "Nothing failed or was slow $period.",
            room.testTag("nothing-found"),
        )
    val shown = if (all) merged.findings else merged.findings.take(SHOWN_AT_FIRST)
    for ((index, found) in shown.withIndex()) {
        val finding = found.finding
        FindingRow(
            index,
            finding is Finding.Failed,
            if (several) "${finding.title} on ${found.computer.name}" else finding.title,
            words.line(finding, range, found.computer.report, now),
        ) {
            agent.ask(found.computer.machine, finding.ask)
        }
    }
    val left = merged.findings.size - shown.size
    if (left > 0) Action("Show $left more", "findings-more", room) { all = true }
    if (merged.findings.isNotEmpty() && tooYoung != null) Caption(tooYoung, room)
    agent.problem?.let { Box(room) { MessageLine(it) } }
}

@Composable
private fun FindingRow(
    index: Int,
    failed: Boolean,
    title: String,
    line: String,
    ask: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val large = LocalDensity.current.fontScale > LARGE_TEXT
    val button: @Composable () -> Unit = {
        Action(
            "Ask an agent",
            "ask-agent-$index",
            Modifier.semantics { contentDescription = "Ask an agent: $title" },
            look = Look.TONAL,
            onClick = ask,
        )
    }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = sideRoom, vertical = 6.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Icon(
            if (failed) LineIcons.circleAlert else LineIcons.clock,
            if (failed) "Failed" else "Slower",
            Modifier.size(20.dp),
            tint =
                if (failed) colors.error
                else LocalWhalesharkColors.current[ColorTokens.highlightIcon],
        )
        Column(Modifier.weight(1f).testTag("finding-$index")) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Caption(line)
            if (large) button()
        }
        if (!large) button()
    }
}

/** A width of so many times the height of the text, whatever size the phone has it. */
@Composable
@ReadOnlyComposable
private fun textWide(times: Float): Dp =
    with(LocalDensity.current) { MaterialTheme.typography.bodyMedium.fontSize.toDp() } * times

@Composable
private fun End(text: String, modifier: Modifier, muted: Boolean = false) =
    Text(
        text,
        modifier,
        color =
            if (muted) MaterialTheme.colorScheme.onSurfaceVariant
            else MaterialTheme.colorScheme.onSurface,
        textAlign = TextAlign.End,
        style =
            if (muted) MaterialTheme.typography.bodySmall else MaterialTheme.typography.bodyMedium,
    )

private const val NOTHING_BEFORE = "–"

@Composable
private fun Things(
    merged: MergedReport,
    range: ReportRange,
    words: DiagnosticsWords,
    modifier: Modifier,
) {
    val large = LocalDensity.current.fontScale > LARGE_TEXT
    val line = Modifier.width(76.dp)
    val usually = Modifier.width(textWide(3.6f))
    val before = Modifier.width(textWide(4.1f))
    val gaps = Arrangement.spacedBy(8.dp, Alignment.End)
    Column(modifier) {
        Row(
            Modifier.fillMaxWidth().padding(top = 4.dp).clearAndSetSemantics {},
            gaps,
            Alignment.Bottom,
        ) {
            End(if (large) "" else range.label, Modifier.weight(1f), muted = true)
            End("Usually", usually, muted = true)
            End("Before", before, muted = true)
        }
        for (thing in merged.things) {
            val spoken = thing.words(merged.columns, range, words)
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .testTag("thing-${thing.key}")
                    .clearAndSetSemantics { contentDescription = spoken }
                    .padding(vertical = 4.dp),
                gaps,
                Alignment.CenterVertically,
            ) {
                Text(thing.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                if (!large)
                    SmallLine(thing.line, thing.usual, thing.slower != null, line.height(24.dp))
                End(took(thing.usual), usually)
                Before(thing, before)
            }
        }
        if (merged.things.any { it.before == null && it.slower == null })
            Caption("$NOTHING_BEFORE means there was too little to compare with.")
    }
}

@Composable
private fun Before(thing: MergedThing, modifier: Modifier) {
    if (thing.slower != null)
        Text(
            "▲ ${decimal(thing.slower.times)}×",
            modifier,
            color = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg],
            textAlign = TextAlign.End,
            style = MaterialTheme.typography.bodyMedium,
        )
    else
        End(
            thing.before?.let { beforeWords(thing.usual, it) } ?: NOTHING_BEFORE,
            modifier,
            muted = true,
        )
}

/** A row of the table for a screen reader. */
private fun MergedThing.words(
    columns: List<TimeColumn>,
    range: ReportRange,
    words: DiagnosticsWords,
): String {
    val compared =
        slower?.words()
            ?: when (val told = before?.let { beforeWords(usual, it) }) {
                null -> "Too little to compare with"
                "same" -> "The same as before"
                else -> "Before: ${told.removePrefix("was ")}"
            }
    val points = line.mapIndexedNotNull { index, ms ->
        ms?.let {
            "${words.column(columns[index].start, range == ReportRange.DAY)}: ${took(it)}"
        }
    }
    return "$name: usually ${took(usual)}. $compared. ${points.joinToString()}"
}

@Composable
private fun Turn(
    on: TurnOn,
    tag: String,
    session: TurnSession?,
    several: Boolean,
    longest: Double,
    words: DiagnosticsWords,
    open: () -> Unit,
) {
    val turn = on.turn
    var shown by rememberSaveable { mutableStateOf(false) }
    val title =
        when (session) {
            is TurnSession.Found -> session.title
            TurnSession.Deleted -> "A deleted session"
            null -> "…"
        }
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .clickable(role = Role.Button) { shown = !shown }
            .testTag(tag)
            .semantics { stateDescription = if (shown) "Expanded" else "Collapsed" }
            .padding(horizontal = sideRoom - 8.dp, vertical = 8.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
            Text(
                title,
                Modifier.weight(1f),
                maxLines = rowLines(),
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            Text(
                took(turn.ms) + if (turn.running) " so far" else "",
                style = MaterialTheme.typography.bodyLarge,
            )
        }
        PartsBar(
            turn.parts,
            (turn.ms / longest.coerceAtLeast(1.0)).toFloat(),
            Modifier.semantics { contentDescription = turn.parts.words() },
        )
        Caption((if (several) "${on.name}, " else "") + words.shortMoment(turn.start))
    }
    if (shown)
        Column(
            Modifier.fillMaxWidth()
                .padding(start = sideRoom, end = sideRoom, top = 4.dp, bottom = 12.dp)
                .testTag("$tag-steps"),
            Arrangement.spacedBy(8.dp),
        ) {
            for (step in turn.steps) Row(
                Modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                Caption(step.name, Modifier.weight(1f))
                StepBars(step, turn.ms, Modifier.weight(1.2f))
                End(took(step.ms), Modifier.width(textWide(5.6f)))
            }
            if (session is TurnSession.Found)
                Action("Open the session", "$tag-open", look = Look.TONAL, onClick = open)
        }
}

@Composable
private fun RecordPart(machines: List<Machine>) {
    val available = connectedTargets(machines).filter { it.settings.keepRecord != null }
    if (available.isEmpty()) return
    val targets = SettingsTargets(available, all = true, several = machines.size > 1)
    val on = available.all { it.settings.keepRecord == true }
    val mixed = !on && available.any { it.settings.keepRecord == true }
    val names = available.map { it.machine.name }.joined()
    var asking by
        remember(available.map { it.machine.entry.id }, names, on) {
            mutableStateOf(false)
        }
    Group("The record")
    SwitchRow(
        "Keep a record of what happened",
        "keep-record",
        on,
        if (mixed) "Some records are off. Switch on for all connected computers."
        else "On all connected computers.",
        enabled = targets.enabled,
    ) {
        if (it) targets.save(SettingsChange(keepRecord = true)) else asking = true
    }
    if (asking)
        Confirm(
            "Turn off recording and delete the record on $names?",
            "Turn off and delete",
            { asking = false },
        ) {
            asking = false
            if (targets.enabled) targets.save(SettingsChange(keepRecord = false))
        }
    val room = Modifier.padding(horizontal = sideRoom, vertical = 4.dp)
    for (failure in targets.failures) Box(room) { MessageLine(failure) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    Action(
        "How this works",
        "record-help",
        room.semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" },
    ) {
        expanded = !expanded
    }
    if (expanded)
        Caption(
            "Each computer keeps times, counts and errors. No messages, names or code. " +
                "Turning the record off deletes it. Saving includes all available records.",
            room,
        )
}
