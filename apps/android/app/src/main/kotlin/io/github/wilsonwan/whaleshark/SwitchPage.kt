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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.theme.LineIcons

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
    val mode = switching.mode(target)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(start = 24.dp, top = 4.dp, end = 24.dp, bottom = 20.dp)
            .testTag("switch-page"),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterHorizontally,
    ) {
        Row(
            Modifier.testTag("switch-logos").padding(bottom = 4.dp),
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
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.titleLarge,
        )
        if (mode == Switched.Refused)
            MessageLine(
                "$next does not offer “${choices.mode?.modeName()}”. Change the permissions first.",
                TextAlign.Center,
            )
        else
            Text(
                "It gets a written copy of this conversation.",
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.bodyMedium,
            )
        if (mode is Switched.To && mode.mode.wire != choices.mode)
            Text(
                "Permissions change to “${mode.mode.wire.modeName()}”.",
                color = muted,
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.bodyMedium,
            )
        switching.reason?.let { MessageLine(it, TextAlign.Center) }
        choices.failure?.let { MessageLine(it, TextAlign.Center) }
        Row(Modifier.fillMaxWidth().padding(top = 4.dp), Arrangement.spacedBy(12.dp)) {
            Action(
                "Cancel",
                "stay-with-agent",
                Modifier.weight(1f),
                look = Look.TONAL,
                onClick = stay,
            )
            Action(
                "Switch",
                "switch-agent",
                Modifier.weight(1f),
                enabled = switching.reason == null && mode != Switched.Refused && !switching.busy,
                look = Look.FILLED,
            ) {
                switching.switch(target, asked.model)
            }
        }
    }
}
