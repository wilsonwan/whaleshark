package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import java.util.Locale

internal fun Long.grouped() = String.format(Locale.US, "%,d", this)

internal val SessionContext.percent
    get() = (used * 100 + limit / 2) / limit

@Composable
internal fun ContextControl(
    controls: ComposerState,
    connection: Connected,
    agent: Agent,
    session: EntityData.Session,
) {
    if (!agent.contextUsage && !agent.compact) return
    val usage = session.context.takeIf { agent.contextUsage }
    val busy = controls.busy(Operation.COMPACT)
    val enabled = !busy && session.canCompact
    val label =
        when {
            !agent.contextUsage -> "Compact"
            usage == null -> "Context: not known yet"
            else -> "Context: ${usage.percent}% used"
        }
    TextButton(
        onClick = { controls.showContext(agent.id) },
        enabled = agent.contextUsage || enabled,
        modifier =
            Modifier.heightIn(min = 48.dp).testTag("context").semantics {
                contentDescription = label
                if (busy) stateDescription = "Compacting"
            },
    ) {
        if (usage != null)
            CircularProgressIndicator(
                progress = { (usage.used.toFloat() / usage.limit).coerceAtMost(1f) },
                modifier = Modifier.size(20.dp).clearAndSetSemantics {},
            )
        Text(label)
    }
    if (controls.contextFor != agent.id) return
    val close = { controls.showContext(null) }
    CoverConversation()
    AlertDialog(
        onDismissRequest = close,
        title = { Text(if (agent.contextUsage) "Context" else "Compact") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (usage != null) {
                    Text("${usage.percent}% of the context used")
                    Text("${usage.used.grouped()} of ${usage.limit.grouped()} tokens")
                } else if (agent.contextUsage) Text("Shown after the agent's first reply")
                if (agent.compact) {
                    Text("Compacting summarises the conversation to free context.")
                    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                    controls.compactFailure?.let { MessageLine(it) }
                }
            }
        },
        confirmButton = {
            if (agent.compact)
                Action("Compact", "compact", enabled, look = Look.FILLED) {
                    controls.compact(connection, agent.id)
                }
        },
        dismissButton = { Action("Close", "close-context", onClick = close) },
    )
}

@Composable
internal fun CompactionRecord(content: ItemContent.Compaction) {
    val label =
        when (content.status) {
            CompactionStatus.RUNNING -> "Compacting the conversation"
            CompactionStatus.DONE -> "Compacted the conversation"
            CompactionStatus.FAILED -> "Compaction failed"
            CompactionStatus.CANCELLED -> "Compaction cancelled"
        } + if (content.trigger == CompactionTrigger.AUTO) " automatically" else ""
    val before = content.tokensBefore
    val after = content.tokensAfter
    val change =
        if (content.status == CompactionStatus.DONE && before != null && after != null)
            "${before.grouped()} → ${after.grouped()} tokens"
        else null
    val error = content.error
    if (error != null) Disclosure(label) { Revealed(error.oneLine()) }
    else {
        Column(
            Modifier.clearAndSetSemantics {
                contentDescription = listOfNotNull(label, change).joinToString(", ")
            }
        ) {
            Text(label)
            if (change != null) Text(change)
            if (content.status == CompactionStatus.RUNNING)
                LinearProgressIndicator(Modifier.fillMaxWidth())
        }
    }
}
