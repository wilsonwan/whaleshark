package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.forge.MOST_AT_ONCE
import io.github.wilsonwan.whaleshark.forge.NotClosed
import io.github.wilsonwan.whaleshark.forge.PullClosing
import io.github.wilsonwan.whaleshark.forge.PullToClose
import io.github.wilsonwan.whaleshark.forge.pullKey
import io.github.wilsonwan.whaleshark.protocol.ForgePull
import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.RepositoryName
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.rowCorner
import kotlinx.coroutines.delay

private const val CLOSED_NOTICE_MS = 15_000L
private const val WAITS = "Wait until the others are closed."

/** An open pull request of the list that can be ticked, over the connection it was read on. */
internal class OpenPull(val pull: PullToClose, private val connection: Connected) {
    val key
        get() = pull.key

    fun over(connection: Connected?) = this.connection === connection

    fun tick() = key to connection
}

/** The question whether to close [pulls], of which [listed] were in the list when it was asked. */
internal class AskedPulls(
    val pulls: List<PullToClose>,
    val listed: Set<String>,
    /** Whether they were tried before, so that the sign-in is read again. */
    val again: Boolean = false,
)

/** The ticks in the list of pull requests, and the question about them. */
internal class PullPicks {
    private var picked by mutableStateOf(emptyMap<String, Connected>())

    /** Whether one more was refused because there are [MOST_AT_ONCE]. */
    var full by mutableStateOf(false)
        private set

    var asked by mutableStateOf<AskedPulls?>(null)

    fun clear() {
        picked = emptyMap()
        full = false
    }

    /** Those of [listed] that are ticked. A tick ends with the connection it was made on. */
    fun among(listed: Collection<OpenPull>) = listed.filter { it.over(picked[it.key]) }

    /** Takes away the ticks that are not among [ticked]. */
    fun keep(ticked: List<OpenPull>) {
        if (ticked.size < picked.size) set(ticked)
    }

    fun toggle(pick: OpenPull, ticked: List<OpenPull>) {
        val without = ticked.filter { it.key != pick.key }
        if (without.size < ticked.size) set(without)
        else if (ticked.size < MOST_AT_ONCE) set(ticked + pick) else full = true
    }

    private fun set(ticked: List<OpenPull>) {
        picked = ticked.associate(OpenPull::tick)
        full = false
    }
}

/** What can be ticked in the rows that are shown, and what is. */
internal class PullPicking(
    private val able: Map<String, OpenPull>,
    private val shown: Map<String, Boolean>,
    private val connections: Map<MachineLink, Connected>,
    val ticked: List<OpenPull>,
    /** Whether several are being closed, so that no others can be. */
    val busy: Boolean,
    val close: HeaderAction,
    val toggle: (OpenPull) -> Unit,
) {
    val selecting
        get() = ticked.isNotEmpty()

    fun connected(source: ForgeSource) = source.sessions.link in connections

    fun pick(entry: ForgeEntry) = entry.pullKey()?.let(able::get)

    /** Whether the [asked] question is still about [pull]. */
    fun stays(pull: PullToClose, asked: AskedPulls) =
        if (pull.key in asked.listed) pull.key in able else shown[pull.key] != false

    fun ask(pulls: List<PullToClose>, again: Boolean = false) =
        AskedPulls(pulls, pulls.map { it.key }.filter { it in able }.toSet(), again)
}

private fun ForgeEntry.pullKey() =
    (row as? ForgePull)?.let { pull -> repository?.let { pullKey(it, pull.number) } }

private fun ForgeSource.toClose(
    overview: ForgeOverview,
    sources: List<ForgeSource>,
    repository: ForgeRepository,
    number: Int,
    title: String,
): PullToClose {
    val name = RepositoryName(repository.owner, repository.name).key
    val work = sessions.drafts.forge
    return PullToClose(
        sessions.link,
        sessions.actions,
        work,
        project,
        repository,
        number,
        title,
        overview.read(this)?.login,
        sources
            .filter { it.sessions.drafts.forge === work && overview.repository(it)?.key == name }
            .map { it.project }
            .toSet() + project,
    )
}

/** What the person ticks among [entries], the rows of the shown tab. */
@Composable
internal fun pullPicking(
    overview: ForgeOverview,
    sources: List<ForgeSource>,
    entries: List<ForgeEntry>,
): PullPicking {
    val closing by overview.closing.state.collectAsState()
    val connections = HashMap<MachineLink, Connected>()
    for (link in sources.map { it.sessions.link }.distinct()) key(link) {
        val state by link.state.collectAsState()
        (state as? Connected)?.let { connections[link] = it }
    }
    val able = LinkedHashMap<String, OpenPull>()
    val shown = HashMap<String, Boolean>()
    for (entry in entries) {
        val pull = entry.row as? ForgePull ?: break
        val key = entry.pullKey() ?: continue
        val open =
            pull.state in setOf("open", "draft") && !overview.closing.isOver(key, pull.updatedAt)
        shown[key] = open
        val repository = overview.read(entry.source)?.repository ?: continue
        val connection = connections[entry.source.sessions.link] ?: continue
        if (open)
            able[key] =
                OpenPull(
                    entry.source.toClose(overview, sources, repository, pull.number, pull.title),
                    connection,
                )
    }
    val picks = overview.picks
    val ticked = picks.among(able.values)
    SideEffect { picks.keep(ticked) }
    val busy = closing.running != null
    lateinit var picking: PullPicking
    val close =
        HeaderAction("forge-select-close") {
            val ask = { picks.asked = picking.ask(ticked.map { it.pull }) }
            val said = Modifier.semantics { if (busy) stateDescription = WAITS }
            val tag = "forge-select-close"
            if (LocalDensity.current.fontScale > LARGE_TEXT)
                RoundAction(
                    LineIcons.gitPullRequestClosed,
                    "Close",
                    tag,
                    enabled = !busy,
                    onClick = ask,
                )
            else Action("Close", tag, said, enabled = !busy, look = Look.TONAL, onClick = ask)
        }
    picking =
        PullPicking(able, shown, connections, ticked, busy, close) {
            picks.toggle(it, picks.among(able.values))
        }
    return picking
}

private fun prs(count: Int) = if (count == 1) "1 PR" else "$count PRs"

private val PullToClose.place
    get() = "${repository.owner}/${repository.name}"

private fun PullToClose.words() = "#$number $title"

private fun PullToClose.source(sources: List<ForgeSource>) = sources.find {
    it.sessions.link === link && it.project == project
}

private class AskedPull(val pull: PullToClose, val problem: String?)

/** Asks once whether to close all that were ticked, or that did not close before. */
@Composable
internal fun ClosingQuestion(
    overview: ForgeOverview,
    picking: PullPicking,
    sources: List<ForgeSource>,
) {
    val picks = overview.picks
    val asked = picks.asked ?: return
    val staying = asked.pulls.filter { picking.stays(it, asked) }
    if (staying.size < asked.pulls.size)
        SideEffect {
            picks.asked =
                AskedPulls(staying, asked.listed, asked.again).takeIf { staying.isNotEmpty() }
        }
    if (staying.isEmpty()) return
    val from = staying.associateWith { it.source(sources) }
    val reading = asked.again && from.values.any { it != null && overview.loading(it) }
    val pulls = staying.map { pull ->
        val source = from[pull]
        val now =
            source?.toClose(overview, sources, pull.repository, pull.number, pull.title) ?: pull
        val problem =
            when {
                source == null || !picking.connected(source) ->
                    "${source?.machineName ?: "The computer"} is not connected."
                now.destination == null && !reading ->
                    "No GitHub sign-in was found on ${source.machineName}."
                else -> null
            }
        AskedPull(now, problem)
    }
    val able = pulls.filter { it.problem == null }.map { it.pull }
    val logins = able.mapNotNull { it.login }.distinct()
    val places = logins.size > 1 || pulls.distinctBy { it.pull.place }.size > 1
    val one = able.size == 1
    val dismiss = { picks.asked = null }
    val close = "Close ${prs(able.size.takeIf { it > 0 } ?: pulls.size)}"
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("$close?") },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()).testTag("write-question"),
                Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    when {
                        reading -> "Reading the GitHub sign-in…"
                        able.isEmpty() -> "None of them can be closed."
                        else -> {
                            val who =
                                logins.singleOrNull()?.let { "as @$it" }
                                    ?: "under the sign-in shown for each"
                            "${if (one) "It is" else "They are"} closed without merging, $who. " +
                                "You can open ${if (one) "it" else "each one"} again on its own page."
                        }
                    }
                )
                for (each in pulls) AskedLine(each, places)
            }
        },
        confirmButton = {
            Action(
                close,
                "confirm",
                enabled = able.isNotEmpty() && !reading && !picking.busy,
                look = Look.FILLED,
            ) {
                dismiss()
                picks.clear()
                overview.closing.start(able)
            }
        },
        dismissButton = { Action("Cancel", "cancel", onClick = dismiss) },
    )
}

@Composable
private fun AskedLine(asked: AskedPull, places: Boolean) =
    Column(Modifier.semantics(mergeDescendants = true) {}) {
        val pull = asked.pull
        Line(pull.words(), Int.MAX_VALUE)
        val small = MaterialTheme.typography.bodySmall
        if (places)
            Text(
                forgeLine(
                    listOfNotNull(
                            pull.place,
                            pull.login?.takeIf { asked.problem == null }?.let { "@$it" },
                        )
                        .joinToString(" · ")
                ),
                inlineContent = marks,
                style = small,
            )
        if (asked.problem != null)
            Text(
                forgeLine("Cannot be closed. ${asked.problem}"),
                inlineContent = marks,
                color = MaterialTheme.colorScheme.error,
                style = small,
            )
    }

@Composable
private fun Line(text: String, maxLines: Int) =
    Text(
        remember(text) { forgeLine(text) },
        inlineContent = marks,
        color = MaterialTheme.colorScheme.onSurface,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodyMedium,
    )

/** Stands above the rows: how closing several goes and went, and why no more can be ticked. */
@Composable
internal fun ClosingLines(
    overview: ForgeOverview,
    picking: PullPicking,
    sources: List<ForgeSource>,
) {
    val closing by overview.closing.state.collectAsState()
    val full = overview.picks.full && picking.selecting
    if (closing == PullClosing.State() && !full) return
    val most = LocalWindowInfo.current.containerDpSize.height * 0.4f
    Column(
        Modifier.fillMaxWidth()
            .heightIn(max = most)
            .verticalScroll(rememberScrollState())
            .padding(8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        closing.running?.let { running ->
            NoticeCard("forge-closing") {
                NoticeHead(
                    if (running.stopping) "Stopping…"
                    else "Closing ${running.at} of ${running.total}…"
                ) {
                    Action("Stop", "forge-closing-stop", enabled = !running.stopping) {
                        overview.closing.stop()
                    }
                }
                if (picking.selecting) Line(WAITS, Int.MAX_VALUE)
            }
        }
        if (full)
            Text(
                "$MOST_AT_ONCE is the most at once.",
                Modifier.padding(horizontal = 12.dp).semantics {
                    liveRegion = LiveRegionMode.Polite
                },
                style = MaterialTheme.typography.bodyMedium,
            )
        for (ended in closing.ended.asReversed()) key(ended.id) {
            ClosedNotice(ended, closing.running == null, { overview.closing.dismiss(ended.id) }) {
                pulls ->
                overview.load(pulls.mapNotNull { it.source(sources) }.distinct(), fresh = true)
                overview.picks.asked = picking.ask(pulls, again = true)
            }
        }
    }
}

@Composable
private fun NoticeCard(tag: String, content: @Composable () -> Unit) =
    Column(
        Modifier.fillMaxWidth()
            .background(fillColor(), RoundedCornerShape(rowCorner))
            .padding(start = 12.dp, top = 4.dp, end = 4.dp, bottom = 4.dp)
            .testTag(tag)
    ) {
        content()
    }

@Composable
private fun NoticeHead(text: String, end: @Composable () -> Unit) =
    Row(
        Modifier.fillMaxWidth(),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            text,
            Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.bodyLarge,
        )
        end()
    }

private fun PullClosing.Ended.words(): String {
    fun some(how: NotClosed.How, words: String) =
        left.count { it.how == how }.takeIf { it > 0 }?.let { "$it $words" }
    return listOfNotNull(
            if (closed == 0) "No PR closed" else "${prs(closed)} closed",
            some(NotClosed.How.REFUSED, "not closed"),
            some(NotClosed.How.UNKNOWN, "may be closed"),
            some(NotClosed.How.UNTRIED, "not tried"),
        )
        .joinToString(", ")
}

private fun NotClosed.words() =
    when (how) {
        NotClosed.How.REFUSED -> reason
        NotClosed.How.UNKNOWN -> "May be closed. $reason"
        NotClosed.How.UNTRIED -> "Not tried. $reason"
    }.shortenPulls()

@Composable
private fun ClosedNotice(
    ended: PullClosing.Ended,
    idle: Boolean,
    dismiss: () -> Unit,
    again: (List<PullToClose>) -> Unit,
) {
    if (ended.left.isEmpty())
        LaunchedEffect(ended.id) {
            delay(CLOSED_NOTICE_MS)
            dismiss()
        }
    NoticeCard("forge-closed-notice") {
        NoticeHead(ended.words()) {
            IconAction(LineIcons.x, "Dismiss", "forge-closed-dismiss", onClick = dismiss)
        }
        if (ended.left.isEmpty()) return@NoticeCard
        Column(
            Modifier.heightIn(max = 160.dp)
                .verticalScroll(rememberScrollState())
                .padding(end = 8.dp, bottom = 8.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            for (each in ended.left) Column(Modifier.semantics(mergeDescendants = true) {}) {
                Line(each.pull.words(), Int.MAX_VALUE)
                Text(
                    remember(each) { forgeLine("${each.pull.place} · ${each.words()}") },
                    inlineContent = marks,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 6,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        val rest = ended.left.filter { it.again }.map { it.pull }
        if (rest.isNotEmpty())
            Action("Try again", "forge-closed-again", enabled = idle) { again(rest) }
    }
}
