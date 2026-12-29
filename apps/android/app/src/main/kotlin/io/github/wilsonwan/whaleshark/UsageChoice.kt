package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusEvent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.OutsideUsage
import io.github.wilsonwan.whaleshark.theme.cardCorner

/** A computer whose server asks before it reads usage outside Whaleshark. */
internal class OutsideComputer(
    val source: UsageSource,
    val listed: List<OutsideUsage>,
    val answers: Map<String, Boolean>,
)

/** An agent with the computers where something is true of it, and what could be read there. */
internal class OutsideAgent(
    val id: String,
    val name: String,
    val history: Boolean,
    val limits: Boolean,
    val computers: List<OutsideComputer>,
)

/** The agents in the order of the computers' lists, for each computer where [wanted] holds. */
private fun List<OutsideComputer>.agents(wanted: (Boolean?) -> Boolean): List<OutsideAgent> {
    val all = flatMap { computer -> computer.listed.map { it to computer } }
    return all.groupBy { it.first.agent }
        .mapNotNull { (id, entries) ->
            val here = entries.filter { (_, computer) -> wanted(computer.answers[id]) }
            if (here.isEmpty()) null
            else
                OutsideAgent(
                    id,
                    here.first().first.name,
                    here.any { it.first.history },
                    here.any { it.first.limits },
                    here.map { it.second },
                )
        }
}

/** The agents that nobody answered, with the computers where that is so. */
internal fun List<OutsideComputer>.waiting() = agents { it == null }

private fun readWords(history: Boolean, limits: Boolean) =
    when {
        history && limits -> "Saved conversations and plan limits"
        history -> "Saved conversations"
        else -> "Plan limits"
    }

private fun List<OutsideAgent>.named(others: List<OutsideAgent>) = map { agent ->
    val split = others.any { it.id == agent.id }
    agent.name.marked() +
        if (split) " on " + agent.computers.map { it.source.name.marked() }.joined() else ""
}
    .joined()

/**
 * Says which agents are read outside Whaleshark, or whether the one of a [filter] is. Null when
 * there is nothing to read.
 */
internal fun List<OutsideComputer>.countedWords(
    filter: String?,
    named: (String) -> String = ::usageAgentName,
): String? {
    if (all { it.listed.isEmpty() }) return null
    val read = agents { it == true }.filter { filter == null || it.id == filter }
    val refused = agents { it != true }.filter { filter == null || it.id == filter }
    if (filter != null && read.isEmpty()) {
        val name = refused.firstOrNull()?.name?.marked() ?: named(filter)
        return "$name is not read outside Whaleshark. Its sessions in Whaleshark count."
    }
    val counted =
        if (read.isEmpty()) "Only sessions in Whaleshark count."
        else "Also read outside Whaleshark: ${read.named(refused)}."
    return if (refused.isEmpty()) counted else "$counted Not read: ${refused.named(read)}."
}

/** What the switch of [this] agent turns on, on the agent's own page. */
internal fun OutsideUsage.explained(): String {
    val agent = name.marked()
    val read =
        when {
            history && limits ->
                "Reads the conversations that $agent saved by itself, and asks it for the limits of your plan."
            history -> "Reads the conversations that $agent saved by itself."
            else -> "Asks $agent for the limits of your plan."
        }
    return "$read Sessions in Whaleshark always count."
}

/**
 * The connections of [sources] that can say what they read. One that the question was answered for
 * and that is away stays, so that the answer can be given again.
 */
@Composable
internal fun outsideComputers(
    state: UsageState,
    sources: List<UsageSource>,
    choices: Map<MachineSessions, Map<String, Boolean>?>,
): List<OutsideComputer> = sources.mapNotNull { source ->
    key(source.sessions) {
        val sessions = source.sessions
        val connection = source.connection
        ReadOutside(sessions, connection)
        val answers = choices[sessions]
        val listed = sessions.outside.listed
        val settings = sessions.serverSettings
        val unfinished = sessions in state.answered && (settings.saving || settings.failure != null)
        if (answers == null || listed == null || connection == null && !unfinished) null
        else remember(source, listed, answers) { OutsideComputer(source, listed, answers) }
    }
}

/**
 * Asks which agents Usage may read. Nothing is saved before one of its buttons is pressed. [off]
 * holds the agents whose switch was turned off, and [of] is how many computers the page shows.
 */
@Composable
internal fun OutsideQuestion(
    state: UsageState,
    rows: List<OutsideAgent>,
    of: Int,
    off: List<String>,
    turn: (String, Boolean) -> Unit,
    focused: (Boolean) -> Unit,
    saved: () -> Unit,
) {
    val asked =
        remember(rows) {
            rows.flatMap { row -> row.computers.map { it.source } }.distinctBy { it.id }
        }
    val saving = asked.any { it.sessions in state.answered && it.sessions.serverSettings.saving }
    fun answer(allowed: (String) -> Boolean) =
        state.allow(
            asked.associate { source ->
                source.sessions to
                    rows
                        .filter { row -> row.computers.any { it.source.id == source.id } }
                        .associate { it.id to allowed(it.id) }
            },
            saved,
        )
    Box(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), Alignment.Center) {
        Column(
            Modifier.widthIn(max = 512.dp)
                .fillMaxWidth()
                .background(fillColor(), RoundedCornerShape(cardCorner))
                .testTag("usage-question")
                .onFocusEvent { focused(it.hasFocus) }
                .semantics { isTraversalGroup = true }
                .padding(vertical = 16.dp)
        ) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 8.dp),
                Arrangement.spacedBy(6.dp),
                Alignment.CenterHorizontally,
            ) {
                Text(
                    "Which agents may Usage read?",
                    Modifier.semantics { heading() },
                    textAlign = TextAlign.Center,
                    style = MaterialTheme.typography.titleMedium,
                )
                Muted(
                    "Your sessions in Whaleshark always count. Choose the agents that Whaleshark " +
                        "may also read for work outside it and for the limits of your plan. " +
                        "You can change this later.",
                    align = TextAlign.Center,
                )
            }
            for (row in rows) {
                QuestionRow(row, of, row.id !in off, !saving) { turn(row.id, it) }
            }
            for (source in asked) {
                val sessions = source.sessions
                val failure = sessions.serverSettings.failure ?: continue
                if (sessions in state.answered)
                    Box(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                        MessageLine("${source.name.marked()} · $failure")
                    }
            }
            val refuse: @Composable (Modifier) -> Unit = {
                Action("Don’t allow", "usage-refuse", it, !saving) { answer { false } }
            }
            val allow: @Composable (Modifier) -> Unit = {
                Action("Allow", "usage-allow", it, !saving, Look.FILLED) {
                    answer { agent -> agent !in off }
                }
            }
            val room = Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 8.dp)
            if (LocalDensity.current.fontScale > LARGE_TEXT)
                Column(room) {
                    refuse(Modifier.fillMaxWidth())
                    allow(Modifier.fillMaxWidth())
                }
            else
                Row(room, Arrangement.spacedBy(8.dp)) {
                    refuse(Modifier.weight(1f))
                    allow(Modifier.weight(1f))
                }
        }
    }
}

@Composable
private fun QuestionRow(
    row: OutsideAgent,
    of: Int,
    on: Boolean,
    enabled: Boolean,
    turn: (Boolean) -> Unit,
) {
    val names = row.computers.map { it.source.name.marked() }
    val where = if (names.size < of) " · ${names.joined()}" else ""
    Row(
        Modifier.fillMaxWidth()
            .toggleable(on, enabled = enabled, role = Role.Switch, onValueChange = turn)
            .testTag("usage-ask-${row.id}")
            .heightIn(min = 56.dp)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        val large = LocalDensity.current.fontScale > LARGE_TEXT
        if (!large) AgentIcon(row.id, size = 24.dp)
        Column(Modifier.weight(1f)) {
            if (large) AgentIcon(row.id, size = 24.dp)
            Text(row.name.marked(), style = MaterialTheme.typography.bodyLarge)
            Muted(readWords(row.history, row.limits) + where)
        }
        Switch(on, onCheckedChange = null, enabled = enabled)
    }
}

/** Says at the end of the page which agents are read, and [change]s it. */
@Composable
internal fun OutsideLine(words: String, change: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = 8.dp)) {
        Muted(words, Modifier.testTag("usage-outside"))
        TextButton(
            change,
            Modifier.offset(x = (-12).dp)
                .heightIn(min = 48.dp)
                .testTag("usage-outside-change")
                .semantics { onClick("Change what is read outside Whaleshark", null) },
        ) {
            Text("Change")
        }
    }
}

/** The switch of every listed agent, by computer when there are several. */
@Composable
internal fun OutsideSheet(computers: List<OutsideComputer>, several: Boolean, close: () -> Unit) {
    var changed by remember { mutableStateOf(emptySet<String>()) }
    Sheet("Usage outside Whaleshark", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(bottom = 16.dp)
        ) {
            Muted(
                "Choose what Whaleshark may read from the agents. Sessions in Whaleshark always count.",
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
            for (computer in computers) {
                if (computer.listed.isEmpty()) continue
                val source = computer.source
                val settings = source.sessions.serverSettings
                if (several)
                    Text(
                        source.name.marked(),
                        Modifier.padding(start = 16.dp, top = 12.dp, end = 16.dp).semantics {
                            heading()
                        },
                        style = MaterialTheme.typography.titleMedium,
                    )
                for (one in computer.listed) SwitchRow(
                    one.name.marked(),
                    "usage-outside-${source.id}-${one.agent}",
                    computer.answers[one.agent] == true,
                    readWords(one.history, one.limits),
                    enabled = !settings.saving,
                    side = 16.dp,
                ) {
                    changed = changed + source.id
                    source.sessions.outside.answer(mapOf(one.agent to it))
                }
                if (source.id in changed)
                    settings.failure?.let {
                        Box(Modifier.padding(horizontal = 16.dp)) {
                            MessageLine(if (several) "${source.name.marked()} · $it" else it)
                        }
                    }
            }
        }
    }
}
