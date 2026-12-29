package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentDetail
import io.github.wilsonwan.whaleshark.protocol.AgentDetailLimits
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.agentColours
import io.github.wilsonwan.whaleshark.protocol.validAgentColour
import io.github.wilsonwan.whaleshark.protocol.validAgentName
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.mark
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

/** The names and colours people gave their agents, of the computer in use where it keeps some. */
internal val LocalAgentDetails = staticCompositionLocalOf<Map<String, AgentDetail>> { emptyMap() }

@Composable
private fun Machine.agentDetails(): Map<String, AgentDetail>? {
    val directory = sessions?.link?.directory?.snapshot ?: return null
    val (now, later) =
        remember(directory) {
            directory.value.settings()?.agentDetails to
                directory.map { it.settings()?.agentDetails }.distinctUntilChanged()
        }
    return later.collectAsState(now).value
}

/**
 * The names and colours of the computer [inUse], or of another one while that has none. What a
 * connected computer has comes before what one had that is away.
 */
@Composable
internal fun List<Machine>.agentDetails(inUse: Machine?): Map<String, AgentDetail> {
    val known = map { machine ->
        key(machine.entry.id) {
            Triple(machine.state() is Connected, machine === inUse, machine.agentDetails())
        }
    }
    return known
        .filter { it.third != null }
        .sortedWith(compareBy({ !it.first }, { !it.second }))
        .firstOrNull()
        ?.third
        .orEmpty()
}

/** The colour a person gave [agent], as marks are drawn in it. Null for its usual look. */
@Composable
internal fun ownColor(agent: String): Color? =
    LocalAgentDetails.current[agent]?.colour?.let { drawnColor(it) }

@Composable
private fun drawnColor(value: String): Color {
    val colors = LocalWhalesharkColors.current
    val look = LocalLookColors.current
    return remember(value, colors, look) { colors.mark(value, look) }
}

/** The agent for a page of several computers, by the person's name where one gives that. */
internal fun List<AgentCopy>.shownAgent() = (find { it.agent.usualName != null } ?: first()).agent

internal fun Agent.isInstalled() = state != AgentState.MISSING

/** Whether the agent stands among the removed ones: it is one wherever it is installed. */
internal fun List<AgentCopy>.isRemoved() = filter {
    it.agent.isInstalled()
}
    .ifEmpty { this }
    .all { it.removed }

/** Why a [name] typed for an agent cannot be saved, or null when it can. */
private fun problemOf(name: String, others: List<Agent>) =
    when {
        name.codePointCount(0, name.length) > AgentDetailLimits.MAX_NAME_LENGTH ->
            "Use a name of ${AgentDetailLimits.MAX_NAME_LENGTH} characters at most."
        !validAgentName(name) ->
            "Use a name without line breaks, tabs and other control characters."
        others.any { it.displayName.equals(name, ignoreCase = true) } ->
            "Another agent already has this name."
        else -> null
    }

/**
 * The rows that give an agent a name and a colour on all of the [computers] that keep them. There
 * are none when no computer does.
 */
@Composable
internal fun AgentLookRows(agent: Agent, computers: List<AgentComputer>) {
    val keeping = computers.filter { it.preferences.details != null }
    val older = computers.filter { it.settings.current != null && it !in keeping }
    val detail = keeping.firstOrNull()?.preferences?.detail(agent.id) ?: return
    fun save(change: (AgentDetail) -> AgentDetail) {
        for (computer in keeping) computer.preferences.look(agent.id, change)
    }
    var choosing by rememberSaveable { mutableStateOf(false) }
    val usual = agent.usualName ?: agent.name
    Column(Modifier.fillMaxWidth().testTag("agent-look")) {
        NameRow(
            detail.name.orEmpty(),
            usual,
            computers.flatMap { it.listed.orEmpty() }.filter { it.id != agent.id },
        ) { name ->
            save { it.copy(name = name) }
        }
        NavRow(
            "Colour",
            "agent-colour",
            value = detail.colour?.let(::colourWords) ?: "Usual",
            trailing = detail.colour?.let { { Swatch(drawnColor(it), 24.dp) } },
        ) {
            choosing = true
        }
        Caption(
            "The name and the colour are the same on all your computers.",
            Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        )
        val names = older.map { it.name }
        if (names.isNotEmpty())
            Caption(
                if (names.size == 1)
                    "${names.single()} shows the usual name until its server is updated."
                else "${names.joined()} show the usual name until their servers are updated.",
                Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag("agent-look-older"),
            )
    }
    if (choosing)
        ColourSheet(detail.colour, { choosing = false }) { colour ->
            choosing = false
            if (colour != detail.colour) save { it.copy(colour = colour) }
        }
}

private fun colourWords(value: String) = agentColours.find { it.value == value }?.name ?: value

@Composable
private fun NameRow(saved: String, usual: String, others: List<Agent>, save: (String?) -> Unit) {
    var typed by rememberSaveable { mutableStateOf<String?>(null) }
    var problem by rememberSaveable { mutableStateOf<String?>(null) }
    var focused by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    fun commit() {
        val entered = typed?.trim() ?: return
        val name = if (entered == usual) "" else entered
        problem = if (name.isEmpty() || name == saved) null else problemOf(name, others)
        if (problem != null) return
        typed = null
        if (name != saved) save(name.ifEmpty { null })
    }
    val leave by rememberUpdatedState(::commit)
    DisposableEffect(Unit) { onDispose { if (focused) leave() } }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        Text("Name", style = MaterialTheme.typography.bodyLarge)
        OutlinedTextField(
            typed ?: saved,
            {
                typed = it
                problem = null
            },
            Modifier.fillMaxWidth()
                .testTag("agent-name")
                .semantics { contentDescription = "Name for ${usual.marked()}" }
                .onPreviewKeyEvent {
                    val escapes = it.key == Key.Escape && typed != null
                    if (escapes && it.type == KeyEventType.KeyDown) {
                        typed = null
                        problem = null
                    }
                    escapes
                }
                .onFocusChanged {
                    if (focused && !it.isFocused) commit()
                    focused = it.isFocused
                },
            placeholder = { Text(usual.marked()) },
            isError = problem != null,
            singleLine = true,
            keyboardOptions =
                KeyboardOptions(
                    capitalization = KeyboardCapitalization.Words,
                    autoCorrectEnabled = false,
                    imeAction = ImeAction.Done,
                ),
            keyboardActions =
                KeyboardActions {
                    commit()
                    if (problem == null) focus.clearFocus()
                },
        )
        problem?.let { MessageLine(it) }
    }
}

@Composable
private fun Swatch(color: Color, size: Dp, chosen: Boolean = false) =
    Box(Modifier.size(size).background(color, CircleShape), Alignment.Center) {
        if (chosen)
            Icon(
                LineIcons.check,
                contentDescription = null,
                Modifier.size(size * 0.6f),
                tint = LocalLookColors.current.sheet,
            )
    }

private const val SWATCHES_IN_A_ROW = 6

private val exampleColour = agentColours.first { it.name == "Blue" }.value

/** The colour typed as six hexadecimal digits, with or without the sign before them, or null. */
private fun typedColour(text: String) =
    ("#" + text.trim().removePrefix("#").lowercase()).takeIf(::validAgentColour)

@Composable
private fun ColourSheet(colour: String?, close: () -> Unit, choose: (String?) -> Unit) {
    val other = colour?.takeIf { value -> agentColours.none { it.value == value } }
    var typed by rememberSaveable { mutableStateOf(other.orEmpty()) }
    var refused by rememberSaveable { mutableStateOf(false) }
    val read = typedColour(typed)
    fun use() {
        refused = read == null
        if (read != null) choose(read)
    }
    Sheet("Colour", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Column(Modifier.selectableGroup().testTag("agent-colours")) {
                for (row in agentColours.chunked(SWATCHES_IN_A_ROW)) Row(Modifier.fillMaxWidth()) {
                    for ((name, value) in row) {
                        val chosen = value == colour
                        Box(
                            Modifier.weight(1f)
                                .heightIn(min = touchTarget)
                                .clip(CircleShape)
                                .selectable(chosen, role = Role.RadioButton) { choose(value) }
                                .testTag("agent-colour-$value")
                                .semantics { contentDescription = name },
                            Alignment.Center,
                        ) {
                            Swatch(drawnColor(value), 34.dp, chosen)
                        }
                    }
                }
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    typed,
                    {
                        typed = it
                        refused = false
                    },
                    Modifier.weight(1f).testTag("agent-colour-other"),
                    label = { Text("Other colour") },
                    placeholder = { Text(exampleColour) },
                    leadingIcon = {
                        if (read != null) Swatch(drawnColor(read), 24.dp, read == other)
                        else
                            Box(
                                Modifier.size(24.dp)
                                    .border(1.dp, MaterialTheme.colorScheme.outline, CircleShape)
                            )
                    },
                    isError = refused,
                    singleLine = true,
                    keyboardOptions =
                        KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions { use() },
                )
                Action("Use", "agent-colour-use", enabled = typed.isNotBlank()) { use() }
            }
            if (refused)
                Box(Modifier.padding(horizontal = 4.dp)) {
                    MessageLine("Type six digits from 0 to 9 and a to f, such as $exampleColour.")
                }
            Action(
                "Usual colour",
                "agent-colour-usual",
                Modifier.padding(horizontal = 4.dp),
                enabled = colour != null,
            ) {
                choose(null)
            }
        }
    }
}

/** Takes an agent that Whaleshark knows by itself out of the list on one computer. */
@Composable
internal fun RemoveAgent(
    agent: Agent,
    sessions: MachineSessions,
    computer: String? = null,
    done: () -> Unit,
) {
    val store = sessions.agentPreferences
    var asking by remember(sessions, agent.id) { mutableStateOf(false) }
    var removed by remember(sessions, agent.id) { mutableStateOf(false) }
    if (removed) LaunchedEffect(Unit) { done() }
    if (
        agent.acp != null ||
            !agent.isInstalled() ||
            store.current == null ||
            store.details == null ||
            store.removed(agent.id)
    )
        return
    val on = computer?.let { " on $it" }.orEmpty()
    val isDefault = sessions.serverSettings.current?.newSessionAgent?.agent == agent.id
    Action(
        "Remove$on",
        "agent-remove",
        enabled = !isDefault && !store.saving,
        look = Look.DANGER,
    ) {
        asking = true
    }
    if (isDefault) Caption("New sessions start with it. Choose another in Sessions first.")
    if (asking)
        Confirm(
            "Remove ${agent.displayName.marked()}?\n\n" +
                "It leaves the list and all pickers${on.ifEmpty { " on this computer" }}, and " +
                "nothing new starts with it. The program, its sign-in, your settings for it and " +
                "your conversations stay. You can add it back at any time.",
            "Remove agent",
            { asking = false },
        ) {
            asking = false
            store.turn(agent.id, AgentPower.REMOVED) { removed = true }
        }
}

/**
 * Says on the page of a removed agent that it was removed, from this computer unless [computers]
 * names others, and brings it back.
 */
@Composable
internal fun RemovedNotice(
    agent: String,
    stores: List<AgentPreferenceStore>,
    computer: String? = null,
    computers: List<String> = listOfNotNull(computer),
) {
    val from = if (computers.isEmpty()) "from this computer" else "on ${computers.joined()}"
    val on = computer?.let { " on $it" }.orEmpty()
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        Text(
            "You removed this agent $from. Its program and your " +
                "conversations are still there.",
            Modifier.testTag("agent-removed"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        Action("Add back$on", "agent-add-back") {
            for (store in stores) store.turn(agent, AgentPower.ON)
        }
    }
}

/** An agent that the person removed, with what brings it back. */
@Composable
internal fun RemovedAgent(copies: List<AgentCopy>, combined: Boolean, open: () -> Unit) {
    val agent = copies.shownAgent()
    val name = agent.displayName.marked()
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp),
        Arrangement.spacedBy(if (combined) 16.dp else 13.dp),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.width(if (combined) 24.dp else 34.dp), Alignment.Center) {
            AgentIcon(agent.id, size = 24.dp)
        }
        Box(
            Modifier.weight(1f)
                .heightIn(min = touchTarget)
                .clickable(onClickLabel = "Open", role = Role.Button, onClick = open)
                .testTag("agent-${agent.id}"),
            Alignment.CenterStart,
        ) {
            Text(
                name,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyLarge,
            )
        }
        Action(
            "Add back",
            "agent-add-back-${agent.id}",
            Modifier.semantics { contentDescription = "Add back $name" },
        ) {
            for (copy in copies.filter { it.removed }) copy.sessions.agentPreferences.turn(
                agent.id,
                AgentPower.ON,
            )
        }
    }
}
