package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.ModeEnforcer
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal const val AGENT_DEFAULT = "Agent's default"
internal const val DEFAULT_MARK = "Default"
private const val SWITCHES_SPEED = "claudecode"

/** What the agent line shows and can change. Only a new session [starting] changes its agent. */
internal class AgentChoices(
    val lists: ModelLists,
    val connection: Connected?,
    val agent: Agent?,
    val agentId: String?,
    val choice: ModelChoice,
    val mode: String?,
    val busy: Boolean,
    val modeBusy: Boolean,
    val failure: String?,
    val chooseModel: (ModelChoice) -> Unit,
    val chooseMode: (PermissionMode) -> Unit,
    val agents: List<Agent> = emptyList(),
    val starting: Boolean = false,
    val chooseAgent: (String) -> Unit = {},
) {
    val read
        get() =
            if (connection == null || agent == null) null else lists.current(connection, agent.id)

    val models
        get() = (read as? SessionResult.Success)?.value.orEmpty()

    val offers
        get() = agent?.offers().orEmpty()
}

private class Running(choices: AgentChoices) {
    private val choice = if (choices.agent?.models == false) ModelChoice() else choices.choice

    val model = choice.running(choices.models)
    val levels = model?.thinkingLevels.orEmpty()
    val level = choice.level ?: model?.defaultThinkingLevel
    val listed = levels.find { it.id == level }
    val name =
        model?.name?.oneLine()
            ?: choice.model
            ?: AGENT_DEFAULT.takeIf { choices.read is SessionResult.Success }
            ?: choices.agent?.displayName
            ?: choices.agentId?.oneLine()
    val levelName = listed?.name?.oneLine() ?: level
}

/** The line under the message box: the agent with its model, the permission mode, and the rest. */
@Composable
internal fun AgentLine(choices: AgentChoices, rest: @Composable RowScope.() -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f)) { AgentButton(choices) }
        if (choices.mode != null && choices.connection != null)
            ModeControl(choices, "permission-mode", "mode") { enabled, open ->
                IconAction(
                    choices.mode.modeIcon(),
                    "Permission mode",
                    "permission-mode",
                    Modifier.semantics { stateDescription = choices.mode.modeName() },
                    enabled,
                    MaterialTheme.colorScheme.onSurfaceVariant,
                    open,
                )
            }
        rest()
    }
}

@Composable
private fun AgentButton(choices: AgentChoices) {
    val colors = MaterialTheme.colorScheme
    val running = Running(choices)
    val agent = choices.agent
    var open by rememberSaveable { mutableStateOf(false) }
    val enabled =
        if (choices.starting) !choices.busy && choices.agents.isNotEmpty()
        else
            choices.connection != null &&
                agent != null &&
                (agent.models || choices.offers.isNotEmpty())
    val name = running.name ?: "No agent"
    val fast = choices.choice.fast
    Row(
        Modifier.clip(CircleShape)
            .clickable(enabled, role = Role.Button) { open = true }
            .testTag("model")
            .clearAndSetSemantics {
                role = Role.Button
                contentDescription = "Agent and model"
                stateDescription =
                    listOfNotNull(
                            agent?.displayName.takeIf { it != name },
                            revealHidden(name).text,
                            running.levelName?.let { revealHidden(it).text },
                            "fast mode".takeIf { fast },
                            "busy".takeIf { choices.busy },
                        )
                        .joinToString(", ")
                if (enabled)
                    onClick {
                        open = true
                        true
                    }
                else disabled()
            }
            .heightIn(min = touchTarget)
            .padding(horizontal = 10.dp),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        choices.agentId?.let { AgentIcon(it, size = 18.dp) }
        ProvideTextStyle(MaterialTheme.typography.labelLarge) {
            Text(
                revealHidden(name),
                Modifier.weight(1f, fill = false),
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            running.levelName?.let {
                Text(
                    revealHidden(it),
                    color = colors.onSurfaceVariant,
                    inlineContent = marks,
                    maxLines = 1,
                )
            }
        }
        if (fast) Icon(LineIcons.zap, contentDescription = null, Modifier.size(14.dp))
        if (choices.busy) CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
        else if (enabled)
            Icon(
                LineIcons.chevronDown,
                contentDescription = null,
                Modifier.size(14.dp),
                tint = colors.onSurfaceVariant,
            )
    }
    if (open && (enabled || choices.busy)) AgentSheet(choices, running) { open = false }
}

@Composable
private fun AgentSheet(choices: AgentChoices, running: Running, close: () -> Unit) {
    val agent = choices.agent
    var query by rememberSaveable(agent?.id) { mutableStateOf("") }
    var blocked by rememberSaveable { mutableStateOf<String?>(null) }
    Sheet(if (choices.starting) "Agent and model" else "Model", close, tall = true) {
        if (agent?.models == true)
            OutlinedTextField(
                query,
                { query = it.take(ProtocolLimits.MAX_MODEL_NAME_LENGTH) },
                Modifier.fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp)
                    .testTag("model-search")
                    .semantics { contentDescription = "Search models" },
                placeholder = { Text("Search models") },
                leadingIcon = { Icon(LineIcons.search, contentDescription = null) },
                singleLine = true,
                shape = CircleShape,
            )
        HorizontalDivider()
        Row(Modifier.weight(1f)) {
            if (choices.starting) {
                AgentColumn(choices, blocked) { picked ->
                    val ready = picked.state == AgentState.READY
                    blocked = picked.id.takeUnless { ready }
                    if (ready) choices.chooseAgent(picked.id)
                }
                VerticalDivider()
            }
            Column(Modifier.weight(1f)) {
                if (choices.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                val stuck = choices.agents.find { it.id == blocked && it.state != AgentState.READY }
                if (stuck != null)
                    Quiet(LineIcons.circleAlert, "${stuck.displayName}: ${stuck.reason}")
                else AgentModels(choices, query)
            }
        }
        if (query.isBlank() && blocked == null) SheetEnd(choices, running)
    }
}

private val Agent.reason
    get() = message?.oneLine()?.takeIf { it.isNotBlank() } ?: state.name

@Composable
private fun AgentColumn(choices: AgentChoices, blocked: String?, pick: (Agent) -> Unit) {
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.width(64.dp)
            .verticalScroll(rememberScrollState())
            .selectableGroup()
            .testTag("agents")
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterHorizontally,
    ) {
        for (agent in choices.agents) {
            val ready = agent.state == AgentState.READY
            val selected =
                if (blocked == null) agent.id == choices.agent?.id else agent.id == blocked
            Box(
                Modifier.size(touchTarget)
                    .clip(MaterialTheme.shapes.medium)
                    .background(if (selected) colors.secondaryContainer else Color.Transparent)
                    .selectable(selected, role = Role.RadioButton) { pick(agent) }
                    .testTag("agent-${agent.id}")
                    .semantics {
                        contentDescription = agent.displayName
                        if (!ready) stateDescription = agent.reason
                    },
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.alpha(if (ready) 1f else BLOCKED_ALPHA)) {
                    AgentIcon(agent.id, size = 24.dp)
                }
            }
        }
    }
}

private const val BLOCKED_ALPHA = 0.4f

@Composable
private fun ColumnScope.AgentModels(choices: AgentChoices, query: String) {
    val agent = choices.agent
    val connection = choices.connection
    when {
        agent == null -> Quiet(LineIcons.bot, "No agent can run")
        !agent.models -> Quiet(LineIcons.bot, "${agent.displayName} uses its own default model.")
        connection == null -> Quiet(LineIcons.circleAlert, "Not connected.")
        else ->
            when (val read = choices.read) {
                null -> Quiet(LineIcons.clock, "Loading models…")
                is SessionResult.Failure -> {
                    Quiet(LineIcons.circleAlert, read.displayMessage())
                    Action(
                        "Try again",
                        "reload-models",
                        icon = LineIcons.refreshCw,
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                    ) {
                        choices.lists.retry(connection, agent.id)
                    }
                }
                is SessionResult.Success ->
                    key(agent.id) {
                        ModelOptions(agent.displayName, read.value, choices.choice, query) {
                            choices.chooseModel(
                                when {
                                    it == null -> ModelChoice()
                                    choices.starting -> ModelChoice(it.id)
                                    else -> choices.choice.switchTo(it)
                                }
                            )
                        }
                    }
            }
    }
}

@Composable
private fun SheetEnd(choices: AgentChoices, running: Running) {
    val model = running.model
    val speed = model?.fast == true && (choices.starting || choices.agent?.id == SWITCHES_SPEED)
    if (model == null && choices.mode == null && choices.failure == null) return
    HorizontalDivider()
    Column(
        Modifier.heightIn(max = endHeight)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
        choices.failure?.let { MessageLine(it) }
        if (model != null && running.levels.isNotEmpty()) {
            EndLabel("Thinking")
            FlowRow(
                Modifier.selectableGroup().testTag("thinking"),
                Arrangement.spacedBy(6.dp),
            ) {
                if (running.level != null && running.listed == null)
                    ChoiceChip(running.level, "thinking-gone", selected = true, enabled = false) {}
                for (level in running.levels) ChoiceChip(
                    level.name.oneLine(),
                    "thinking-id-${level.id}",
                    selected = level.id == running.level,
                    mark = DEFAULT_MARK.takeIf { level.id == model.defaultThinkingLevel },
                ) {
                    choices.chooseModel(ModelChoice(model.id, level.id, choices.choice.fast))
                }
            }
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            if (model != null && speed)
                ToggleChip("Fast mode", "fast", LineIcons.zap, choices.choice.fast) {
                    choices.chooseModel(ModelChoice(model.id, choices.choice.level, it))
                }
            if (choices.mode != null)
                ModeControl(choices, "sheet-mode", "sheet-mode") { enabled, open ->
                    Chip(
                        choices.mode.modeName(),
                        "sheet-mode",
                        label = "Permission mode: ${choices.mode.modeName()}",
                        icon = {
                            Icon(
                                choices.mode.modeIcon(),
                                contentDescription = null,
                                Modifier.size(16.dp),
                            )
                        },
                        opens = true,
                        enabled = enabled,
                        onClick = open,
                    )
                }
        }
    }
}

private val endHeight = 260.dp

@Composable
private fun EndLabel(text: String) =
    Text(
        text,
        Modifier.padding(top = 4.dp).semantics { heading() },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.labelMedium,
    )

private fun String.modeIcon() =
    when (this) {
        "ask" -> LineIcons.shieldQuestion
        "accept-edits" -> LineIcons.shieldCheck
        "full-access" -> LineIcons.shieldOff
        else -> LineIcons.shield
    }

@Composable
private fun ModeControl(
    choices: AgentChoices,
    tag: String,
    optionTag: String,
    button: @Composable (enabled: Boolean, open: () -> Unit) -> Unit,
) {
    val offers = choices.offers
    if (offers.isEmpty()) return
    val enabled = !choices.modeBusy && choices.connection != null
    var open by rememberSaveable(tag, enabled) { mutableStateOf(false) }
    Box {
        button(enabled) { open = true }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            CoverConversation()
            for (offer in offers) {
                val wire = offer.mode.wire
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(wire.modeName())
                            if (offer.enforcedBy == ModeEnforcer.AGENT)
                                Text(
                                    "The agent enforces this mode.",
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                        }
                    },
                    leadingIcon = {
                        Icon(wire.modeIcon(), contentDescription = null, Modifier.size(20.dp))
                    },
                    trailingIcon = {
                        if (wire == choices.mode)
                            Icon(LineIcons.check, contentDescription = null, Modifier.size(18.dp))
                    },
                    onClick = {
                        open = false
                        choices.chooseMode(offer.mode)
                    },
                    modifier =
                        Modifier.heightIn(min = 48.dp).testTag("$optionTag-$wire").semantics {
                            selected = wire == choices.mode
                        },
                )
            }
        }
    }
}
