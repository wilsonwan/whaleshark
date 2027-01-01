package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.ContextTier
import io.github.wilsonwan.whaleshark.protocol.CopilotAgent
import io.github.wilsonwan.whaleshark.protocol.CopilotAgents
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.time.LocalDate

internal fun AgentModel.windows() =
    contextTiers.orEmpty().takeIf { it.distinctBy { tier -> tier.tokens }.size > 1 }.orEmpty()

internal fun AgentModel.preferredTier(): ContextTier? {
    val unknown = contextTiers.orEmpty().filter { it.extraCost == null }
    return contextTiers.orEmpty().filter { it.extraCost == false }.maxByOrNull { it.tokens }
        ?: unknown.find { it.id == defaultContextTier }
        ?: unknown.minByOrNull { it.tokens }
}

internal fun ContextTier.sizeLabel() =
    when {
        tokens >= 1000000 && tokens % 1000 == 0L ->
            (tokens / 1000000.0).toString().removeSuffix(".0") + "M"
        tokens >= 1000 -> (tokens / 1000.0).toString().removeSuffix(".0") + "K"
        else -> tokens.toString()
    }

internal fun ContextTier.price() =
    priceNote
        ?: when (extraCost) {
            true -> "Each token costs more"
            false -> null
            null -> "Price difference unknown"
        }

internal fun AgentModel.notes(today: LocalDate = LocalDate.now()): String? {
    val date = retirementDate?.let {
        if (it < today.toString()) "Retirement was scheduled for $it"
        else "Retirement scheduled for $it"
    }
    return listOfNotNull(date, retentionNote).joinToString(" · ").ifEmpty { null }
}

internal fun CopilotAgent.details() =
    listOfNotNull(
            if (source == "user") "Personal" else "Repository",
            description,
            unavailableReason,
        )
        .joinToString(" · ")

@Composable
private fun Heading(text: String) =
    Text(
        text,
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )

@Composable
internal fun CopilotOptions(choices: AgentChoices, running: Running) {
    if (running.tiers.isNotEmpty()) {
        Heading("Context window")
        for (tier in running.tiers) {
            val selected = tier.id == running.tier?.id
            SheetRow(
                tier.sizeLabel() + " tokens",
                "context-" + tier.id,
                chooses(selected, !choices.busy) {
                    choices.chooseModel(
                        choices.choice.copy(model = running.model?.id, contextTier = tier.id)
                    )
                },
                selected = selected,
                mark = DEFAULT_MARK.takeIf { tier.id == running.model?.preferredTier()?.id },
                detail = tier.price(),
            )
        }
    }
    val target = choices.customTarget ?: return
    val connection = choices.connection ?: return
    if (!choices.starting && choices.customId == null) return
    key(target, connection) {
        val listing by
            produceState<CopilotAgents?>(null) {
                value =
                    when (val result = choices.lists.customAgents(connection, target)) {
                        is SessionResult.Success -> result.value
                        is SessionResult.Failure ->
                            CopilotAgents(emptyList(), result.displayMessage())
                    }
            }
        Heading("Agent")
        if (choices.starting)
            SheetRow(
                "Ordinary session",
                "ordinary-agent",
                chooses(choices.customId == null, !choices.busy) {
                    choices.chooseCustom?.invoke(null)
                },
                selected = choices.customId == null,
            )
        val list = listing
        if (list == null) Heading("Loading agents…")
        else {
            for (agent in list.agents) {
                val selected = choices.customId == agent.id
                if (selected || choices.starting)
                    SheetRow(
                        agent.name,
                        "copilot-" + agent.id,
                        chooses(
                            selected,
                            choices.starting && !choices.busy && agent.unavailableReason == null,
                        ) {
                            choices.chooseCustom?.invoke(agent.id)
                        },
                        selected = selected,
                        detail = agent.details(),
                    )
            }
            list.message?.let { Heading(it) }
            if (choices.customId != null && list.agents.none { it.id == choices.customId })
                Heading("The selected agent is unavailable in this folder.")
        }
    }
}
