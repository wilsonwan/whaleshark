package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.theme.LineIcons

private fun shortName(agent: String?, name: String) =
    if (agent == "claudecode" && name == "Claude Code") "Claude" else name

/** Asks before a conversation goes on with the agent of another model. */
@Composable
internal fun ColumnScope.SwitchPage(
    choices: AgentChoices,
    switching: AgentSwitching,
    target: Agent,
    asked: ModelRef,
    stay: () -> Unit,
) {
    val next = target.displayName.oneLine()
    val now = choices.agent?.displayName?.oneLine() ?: choices.agentId.orEmpty()
    val mode = switching.mode(target)
    val model = choices.modelsOf(asked.agent, asked.model)?.find {
        if (asked.model == null) it.default else it.id == asked.model
    }
    val start =
        listOfNotNull(
                choices.nameOf(asked),
                model?.let { choices.startLevel(asked.agent, it)?.name?.oneLine() },
            )
            .joinToString(" · ")
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(start = 24.dp, top = 4.dp, end = 24.dp, bottom = 20.dp)
            .testTag("switch-page"),
        Arrangement.spacedBy(12.dp),
    ) {
        Row(
            Modifier.padding(bottom = 4.dp),
            Arrangement.spacedBy(20.dp),
            Alignment.CenterVertically,
        ) {
            choices.agentId?.let { AgentIcon(it, size = 32.dp) }
            val turned = LocalLayoutDirection.current == LayoutDirection.Rtl
            Icon(
                LineIcons.arrowLeft,
                contentDescription = null,
                Modifier.size(20.dp).scale(if (turned) 1f else -1f, 1f),
                tint = muted,
            )
            AgentIcon(target.id, size = 32.dp)
        }
        Text(
            revealHidden("Continue with $next?"),
            Modifier.semantics { heading() },
            inlineContent = marks,
            style = MaterialTheme.typography.titleLarge,
        )
        Text(
            revealHidden(
                "$next gets a written record of this conversation with your next message. The conversation inside $now does not resume."
            ),
            inlineContent = marks,
            style = MaterialTheme.typography.bodyMedium,
        )
        val permissions =
            when (mode) {
                is Switched.To -> {
                    val verb = if (mode.mode.wire == choices.mode) "stay at" else "change to"
                    " Permissions $verb “${mode.mode.wire.modeName()}”."
                }
                Switched.Refused,
                Switched.Unknown -> ""
            }
        Text(
            revealHidden("It starts with $start.$permissions"),
            color = muted,
            inlineContent = marks,
            style = MaterialTheme.typography.bodyMedium,
        )
        Text(
            "Switching alone sends no message. The server checks permissions and may lower the mode or refuse the switch.",
            color = muted,
            style = MaterialTheme.typography.bodyMedium,
        )
        if (mode == Switched.Refused)
            MessageLine(
                "$next offers no mode with this session's permissions or fewer. Change the session's mode first."
            )
        switching.reason?.let { MessageLine(it) }
        choices.failure?.let { MessageLine(it) }
        Row(Modifier.fillMaxWidth().padding(top = 4.dp), Arrangement.spacedBy(12.dp)) {
            Action(
                "Stay with ${shortName(choices.agentId, now)}",
                "stay-with-agent",
                Modifier.weight(1f),
                look = Look.TONAL,
                onClick = stay,
            )
            Action(
                "Switch",
                "switch-agent",
                Modifier.weight(1f),
                enabled =
                    switching.reason == null && mode != Switched.Refused && !switching.busy,
                look = Look.FILLED,
            ) {
                switching.switch(target, asked.model)
            }
        }
    }
}
