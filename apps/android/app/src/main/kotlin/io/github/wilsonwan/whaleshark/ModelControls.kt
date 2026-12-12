package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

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
    val default = models.find { it.default }?.let { "Default (${it.name.oneLine()})" } ?: "Default"
    val model = models.find { it.id == choice.model }
    val levels = model?.thinkingLevels.orEmpty()
    val name = model?.name?.oneLine() ?: choice.model ?: default
    val value = if (levels.isEmpty() && choice.level != null) "$name · ${choice.level}" else name
    val enabled = !busy && result is SessionResult.Success
    key(connection, agent.id, choice, result) {
        Choice("Model", "model", value, enabled, busy || result == null) { close ->
            item {
                ModelOption(default, "model-default", null) {
                    close()
                    choose(ModelChoice())
                }
            }
            items(models) { item ->
                ModelOption(item.name, "model-id-${item.id}", item.description) {
                    close()
                    choose(if (starting) ModelChoice(item.id) else choice.switchTo(item))
                }
            }
        }
        if (levels.isNotEmpty()) {
            val level =
                levels.find { it.id == choice.level }?.name?.oneLine() ?: choice.level ?: "Default"
            Choice("Thinking", "thinking", level, enabled, busy) { close ->
                item {
                    Action("Default", "thinking-default") {
                        close()
                        choose(choice.copy(level = null))
                    }
                }
                items(levels) { item ->
                    ModelOption(item.name, "thinking-id-${item.id}", null) {
                        close()
                        choose(choice.copy(level = item.id))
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

@Composable
private fun ModelOption(name: String, tag: String, description: String?, onClick: () -> Unit) {
    TextButton(onClick, Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(tag)) {
        Column(Modifier.fillMaxWidth()) {
            Revealed(name.oneLine())
            description?.let { Revealed(it.oneLine()) }
        }
    }
}
