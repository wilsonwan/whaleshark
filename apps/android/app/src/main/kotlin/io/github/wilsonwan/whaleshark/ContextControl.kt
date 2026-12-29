package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.util.Locale

internal fun Long.grouped() = String.format(Locale.US, "%,d", this)

internal val SessionContext.percent
    get() = (used * 100 + limit / 2) / limit

private fun ComposerState.canCompact(session: EntityData.Session) =
    !busy(Operation.COMPACT) && session.canCompact

/** How full the context is, with the button that compacts it for an agent that can. */
@Composable
internal fun ContextPart(
    usage: SessionContext?,
    session: EntityData.Session,
    agent: Agent?,
    controls: ComposerState?,
    connection: Connected?,
) {
    if (usage != null)
        Meter(
            "Context",
            "${usage.percent}% used",
            usage.share,
            if (usage.nearlyFull) LocalWhalesharkColors.current[ColorTokens.highlightIcon]
            else LocalWhalesharkColors.current[ColorTokens.textMuted],
            usage.nearlyFull,
            "${usage.used.grouped()} of ${usage.limit.grouped()} tokens",
        )
    if (agent?.compact != true || controls == null) return
    Muted("Compacting summarises the conversation to free context.")
    if (controls.busy(Operation.COMPACT)) LinearProgressIndicator(Modifier.fillMaxWidth())
    controls.compactFailure?.let { MessageLine(it) }
    Action(
        "Compact",
        "compact",
        enabled = connection != null && controls.canCompact(session),
        look = Look.FILLED,
        icon = LineIcons.shrink,
    ) {
        if (connection != null) controls.compact(connection, agent.id)
    }
}

private const val NEARLY_FULL = 0.9f

internal val SessionContext.share
    get() = (used.toFloat() / limit).coerceAtMost(1f)

internal val SessionContext.nearlyFull
    get() = share >= NEARLY_FULL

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
