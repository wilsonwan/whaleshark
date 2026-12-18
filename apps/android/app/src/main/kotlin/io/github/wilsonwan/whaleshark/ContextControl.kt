package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.Locale

internal fun Long.grouped() = String.format(Locale.US, "%,d", this)

internal val SessionContext.percent
    get() = (used * 100 + limit / 2) / limit

/**
 * The session menu's entry for the context, or null when [agent] neither reports nor compacts it.
 */
internal fun contextEntry(
    controls: ComposerState,
    agent: Agent,
    session: EntityData.Session,
    divided: Boolean,
): MenuEntry? {
    if (!agent.contextUsage && !agent.compact) return null
    val usage = session.context.takeIf { agent.contextUsage }
    return MenuEntry(
        when {
            !agent.contextUsage -> "Compact"
            usage == null -> "Context"
            else -> "Context · ${usage.percent}%"
        },
        if (agent.contextUsage) LineIcons.gauge else LineIcons.shrink,
        divided,
        enabled = agent.contextUsage || controls.canCompact(session),
        alert = usage.share >= NEARLY_FULL,
        tag = "context",
    ) {
        controls.showContext(agent.id)
    }
}

private fun ComposerState.canCompact(session: EntityData.Session) =
    !busy(Operation.COMPACT) && session.canCompact

@Composable
internal fun ContextSheet(
    controls: ComposerState,
    connection: Connected,
    agent: Agent,
    session: EntityData.Session,
) {
    if (controls.contextFor != agent.id || !agent.contextUsage && !agent.compact) return
    val usage = session.context.takeIf { agent.contextUsage }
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
                if (controls.busy(Operation.COMPACT))
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                controls.compactFailure?.let { MessageLine(it) }
                Action(
                    "Compact",
                    "compact",
                    enabled = controls.canCompact(session),
                    look = Look.FILLED,
                    icon = LineIcons.shrink,
                ) {
                    controls.compact(connection, agent.id)
                }
            }
        }
    }
}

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
            if (content.status == CompactionStatus.RUNNING) RunningMark()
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
