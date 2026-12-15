package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

private const val AGENT_DEFAULT = "Agent's default"
private const val DEFAULT_MARK = "Default"
private const val UNSET_LEVEL = "Not set"

@Composable
internal fun ModelControls(
    lists: ModelLists,
    connection: Connected,
    agent: Agent,
    choice: ModelChoice,
    busy: Boolean,
    starting: Boolean,
    choose: (ModelChoice) -> Unit,
) {
    if (!agent.models) return
    val result = lists.current(connection, agent.id)
    val models = (result as? SessionResult.Success)?.value.orEmpty()
    val model = choice.running(models)
    val levels = model?.thinkingLevels.orEmpty()
    val name = model?.name?.oneLine() ?: choice.model ?: if (result == null) null else AGENT_DEFAULT
    val value = if (levels.isEmpty() && choice.level != null) "$name · ${choice.level}" else name
    val enabled = !busy && result is SessionResult.Success
    key(connection, agent.id, choice, result) {
        Choice("Model", "model", value, enabled, busy || result == null) { close ->
            if (models.none { it.default })
                item {
                    Option(AGENT_DEFAULT, "model-default", selected = choice.model == null) {
                        close()
                        choose(ModelChoice())
                    }
                }
            if (choice.model != null && model == null)
                item { Option(choice.model, "model-gone", selected = true, enabled = false) }
            items(models, key = { it.id }) { item ->
                Option(
                    item.name.oneLine(),
                    "model-id-${item.id}",
                    selected = item.id == model?.id,
                    mark = DEFAULT_MARK.takeIf { item.default },
                    detail = item.description?.oneLine(),
                ) {
                    close()
                    choose(if (starting) ModelChoice(item.id) else choice.switchTo(item))
                }
            }
        }
        if (model != null && levels.isNotEmpty()) {
            val running = choice.level ?: model.defaultThinkingLevel
            val listed = levels.find { it.id == running }
            val level = listed?.name?.oneLine() ?: running ?: UNSET_LEVEL
            Choice("Thinking", "thinking", level, enabled, busy) { close ->
                if (running != null && listed == null)
                    item { Option(running, "thinking-gone", selected = true, enabled = false) }
                items(levels, key = { it.id }) { item ->
                    Option(
                        item.name.oneLine(),
                        "thinking-id-${item.id}",
                        selected = item.id == running,
                        mark = DEFAULT_MARK.takeIf { item.id == model.defaultThinkingLevel },
                    ) {
                        close()
                        choose(ModelChoice(model.id, item.id))
                    }
                }
            }
        }
    }
    if (result is SessionResult.Failure) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { MessageLine(result.displayMessage()) }
            Action("Try again", "retry-models", !busy) { lists.retry(connection, agent.id) }
        }
    }
}
