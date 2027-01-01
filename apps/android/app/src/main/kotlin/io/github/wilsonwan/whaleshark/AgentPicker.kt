package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.lerp
import androidx.compose.ui.util.lerp as lerpPixels
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentPreference
import io.github.wilsonwan.whaleshark.protocol.COPILOT_OPTIONS
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal const val AGENT_DEFAULT = "Agent's default"
internal const val SET_BY_AGENT = "Set by the agent"
internal const val DEFAULT_MARK = "Default"
internal const val SWITCHES_SPEED = "claudecode"

internal const val ULTRACODE_AGENT = "claudecode"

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
    val stars: Stars? = null,
    /** Chooses a model of another agent, and with it the agent. */
    val chooseOther: (ModelRef) -> Unit = {},
    val switching: AgentSwitching? = null,
    val speed: Boolean = true,
    val ultracode: Boolean = true,
    val chosen: Boolean = true,
    /** Whether the person still has to choose a mode. */
    val modeMissing: Boolean = false,
    /** Null while the connection keeps none. */
    val preferences: Map<String, AgentPreference>? = null,
    val removedName: String? = null,
    val comparison: ComparisonState? = null,
    val customTarget: FileTarget? = null,
    val customId: String? = null,
    val chooseCustom: ((String?) -> Unit)? = null,
    val acp: AcpControls? = null,
    val blockedAgent: Boolean = false,
) {
    /** The agents a picker lists: those not turned off, and the one in use. */
    val offered
        get() = offeredAgents(agents, preferences, agentId.takeUnless { blockedAgent })

    val read
        get() =
            if (connection == null || agent == null) null else lists.current(connection, agent.id)

    fun preferenceFor(id: String) = preferences?.getOrElse(id) { AgentPreference() }

    val models
        get() =
            pickerModels(
                (read as? SessionResult.Success)?.value.orEmpty(),
                agent?.let { preferenceFor(it.id) },
                choice.model,
            )

    val copilotOptions
        get() =
            agentId == "copilot" &&
                connection?.features?.contains(COPILOT_OPTIONS) == true &&
                (customTarget != null || chooseCustom != null)

    val offers
        get() = agent?.offers().orEmpty()
}

internal class Running(choices: AgentChoices) {
    private val choice = if (choices.agent?.models == false) ModelChoice() else choices.choice

    /** The model that was chosen, which its agent may no longer offer. */
    val wanted = choice.model
    val model =
        choice.running(choices.models)
            ?: choices.agentId
                ?.takeIf { choices.read == null }
                ?.let(choices.lists::lastKnown)
                ?.let(choice::running)
    val tiers = if (choices.copilotOptions) model?.windows().orEmpty() else emptyList()
    val tier =
        when {
            tiers.isEmpty() -> null
            choice.contextTier != null -> tiers.find { it.id == choice.contextTier }
            !choices.starting || (choices.customId != null && wanted == null) -> null
            else -> model?.preferredTier()
        }
    val levels = model?.thinkingLevels.orEmpty()
    val level = choice.level ?: model?.defaultThinkingLevel
    val listed = levels.find { it.id == level }
    val name =
        choices.removedName
            ?: model?.name?.oneLine()
            ?: choice.model
            ?: AGENT_DEFAULT.takeIf { choices.read is SessionResult.Success }
            ?: choices.agent?.displayName
            ?: choices.agentId?.oneLine()
    val levelName = listed?.name?.oneLine() ?: level
}

/** Names the agent by its mark, with the model and the thinking level. */
@Composable
internal fun ModelButton(
    choices: AgentChoices,
    sheet: AgentSheetState,
    modifier: Modifier = Modifier,
    share: Float = 1f,
) {
    val colors = MaterialTheme.colorScheme
    val running = Running(choices)
    val agent = choices.agent
    val enabled =
        if (choices.starting) !choices.busy && choices.agents.isNotEmpty()
        else
            choices.connection != null &&
                agent != null &&
                (agent.models || choices.offers.isNotEmpty() || choices.acp != null)
    val rows = choices.comparison?.rows
    val name =
        if (rows == null) running.name ?: "No agent"
        else
            rows.firstOrNull()?.let {
                choices.nameOf(it) + (if (rows.size > 1) " + ${rows.size - 1}" else "")
            } ?: "Choose models"
    val fast = choices.choice.fast
    Row(
        modifier
            .clip(CircleShape)
            .clickable(enabled, role = Role.Button) { sheet.show() }
            .testTag(if (share == 0f) "compact-model" else "model")
            .clearAndSetSemantics {
                role = Role.Button
                contentDescription = "Agent and model"
                stateDescription =
                    rows?.joinToString { it.agent + " / " + choices.nameOf(it) }
                        ?: listOfNotNull(
                                agent?.displayName.takeIf { it != name },
                                AGENT_DEFAULT.takeIf { share == 0f && name == agent?.displayName },
                                revealHidden(name).text,
                                running.levelName?.let { revealHidden(it).text },
                                running.tier?.let { it.sizeLabel() + " tokens" },
                                "fast mode".takeIf { fast },
                                "Ultracode".takeIf { choices.choice.ultracode },
                                "busy".takeIf { choices.busy },
                            )
                            .joinToString(", ")
                if (enabled)
                    onClick {
                        sheet.show()
                        true
                    }
                else disabled()
            }
            .heightIn(min = touchTarget)
            .padding(4.dp)
            .clip(CircleShape)
            .layout { measurable, constraints ->
                val child = measurable.measure(constraints)
                val width = lerpPixels(40.dp.roundToPx(), child.width, share * share * share)
                layout(width, child.height) { child.placeRelative(0, 0) }
            }
            .background(colors.surfaceContainerHighest)
            .padding(horizontal = lerp(9.dp, 10.dp, share)),
        Arrangement.spacedBy(6.dp),
        Alignment.CenterVertically,
    ) {
        AgentIcon(choices.agentId.orEmpty(), size = lerp(iconSize, 18.dp, share))
        Row(
            Modifier.graphicsLayer { alpha = share },
            Arrangement.spacedBy(6.dp),
            Alignment.CenterVertically,
        ) {
            ProvideTextStyle(MaterialTheme.typography.labelLarge) {
                Text(
                    revealHidden(name),
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                running.levelName
                    ?.takeIf { rows == null }
                    ?.let {
                        Text(
                            revealHidden(it),
                            Modifier.weight(1f, fill = false),
                            color = colors.onSurfaceVariant,
                            inlineContent = marks,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
            }
            running.tier?.let { Text(it.sizeLabel(), style = MaterialTheme.typography.labelMedium) }
            if (fast) Icon(LineIcons.zap, contentDescription = null, Modifier.size(14.dp))
            if (choices.busy) RunningMark(size = 14.dp)
        }
    }
    val switching = choices.blockedAgent && choices.switching != null
    if (sheet.open && (enabled || choices.busy || switching)) AgentSheet(choices, running, sheet)
}

/** What a conversation needs to give its session to another agent. */
internal class AgentSwitching(
    /** Why no switch can start now, or null. */
    val reason: String?,
    val mode: (Agent) -> Switched,
    val busy: Boolean,
    val switch: (Agent, model: String?) -> Unit,
)
