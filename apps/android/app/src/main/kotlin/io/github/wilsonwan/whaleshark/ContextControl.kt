package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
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
    IconButton(
        onClick = { controls.showContext(agent.id) },
        enabled = agent.contextUsage || enabled,
        modifier =
            Modifier.size(touchTarget).testTag("context").semantics {
                contentDescription = label
                if (busy) stateDescription = "Compacting"
            },
    ) {
        when {
            busy ->
                CircularProgressIndicator(
                    Modifier.size(ringSize).clearAndSetSemantics {},
                    strokeWidth = ringStroke,
                )
            agent.contextUsage ->
                CircularProgressIndicator(
                    progress = { usage.share },
                    Modifier.size(ringSize).clearAndSetSemantics {},
                    color =
                        if (usage.share < NEARLY_FULL) MaterialTheme.colorScheme.onSurfaceVariant
                        else MaterialTheme.colorScheme.error,
                    strokeWidth = ringStroke,
                    trackColor = MaterialTheme.colorScheme.outlineVariant,
                )
            else ->
                Icon(
                    LineIcons.shrink,
                    contentDescription = null,
                    Modifier.size(iconSize),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
        }
    }
    if (controls.contextFor != agent.id) return
    Sheet(if (agent.contextUsage) "Context" else "Compact", { controls.showContext(null) }) {
        Column(
            Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            if (usage != null) {
                Text(
                    "${usage.percent}% of the context used",
                    style = MaterialTheme.typography.titleMedium,
                )
                LinearProgressIndicator({ usage.share }, Modifier.fillMaxWidth())
                Text("${usage.used.grouped()} of ${usage.limit.grouped()} tokens")
            } else if (agent.contextUsage) Text("Shown after the agent's first reply")
            if (agent.compact) {
                Text(
                    "Compacting summarises the conversation to free context.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                controls.compactFailure?.let { MessageLine(it) }
                Action(
                    "Compact",
                    "compact",
                    enabled = enabled,
                    look = Look.FILLED,
                    icon = LineIcons.shrink,
                ) {
                    controls.compact(connection, agent.id)
                }
            }
        }
    }
}

private val ringSize = 20.dp
private val ringStroke = 2.5.dp
private const val NEARLY_FULL = 0.9f

private val SessionContext?.share
    get() = if (this == null) 0f else (used.toFloat() / limit).coerceAtMost(1f)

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
    if (error != null)
        Disclosure(label, LineIcons.shrink, ToolLine(label, "", "", problem = true)) {
            Revealed(error.oneLine())
        }
    else {
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        Row(
            Modifier.heightIn(min = 32.dp).clearAndSetSemantics {
                contentDescription = listOfNotNull(label, change).joinToString(", ")
            },
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            if (content.status == CompactionStatus.RUNNING)
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
            else
                Icon(
                    LineIcons.shrink,
                    contentDescription = null,
                    Modifier.size(18.dp),
                    tint = muted,
                )
            Column {
                Text(label, color = muted, style = MaterialTheme.typography.bodyMedium)
                if (change != null)
                    Text(change, color = muted, style = MaterialTheme.typography.labelMedium)
            }
        }
    }
}
