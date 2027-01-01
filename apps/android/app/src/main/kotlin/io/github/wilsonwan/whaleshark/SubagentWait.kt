package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState

internal fun SubagentsShown.awaited(parent: EntityData.Session): List<Subagent> {
    if (parent.archivedAt != null || parent.request != null) return emptyList()
    val replied = parent.state == SessionState.DONE
    if (!replied && parent.state != SessionState.WORKING) return emptyList()
    val entries = list
    if (entries.any { it.state == SubagentState.ASKS || computerOf(it)?.needsYou == true })
        return emptyList()
    return entries.filter { entry ->
        entry.state == SubagentState.RUNNING &&
            when (entry) {
                is Subagent.Child ->
                    entry.row.session.parent == book.session &&
                        entry.row.session.state == SessionState.WORKING &&
                        (replied || runs.any { it.content.awaited && childOf(it)?.id == entry.key })
                is Subagent.Task -> replied || entry.content.awaited
            }
    }
}

@Composable
internal fun SubagentWait(parent: EntityData.Session, shown: SubagentsShown, details: () -> Unit) {
    val runs = shown.awaited(parent)
    val count = runningSubagents(runs.size) ?: return
    val eligible = runs.filter(shown::canStop)
    val pending = eligible.any(shown.book::stopping)
    val names =
        runs.joinToString(", ") { entry ->
            (entry as? Subagent.Task)?.content?.name?.oneLine() ?: shown.title(entry)
        }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp).testTag("subagent-wait"),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            revealHidden("$count · $names"),
            Modifier.weight(1f).clickable(role = Role.Button, onClick = details),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            inlineContent = marks,
            style = quietText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Chip("Details", "wait-details", onClick = details)
        if (eligible.isNotEmpty())
            Chip(if (pending) "Stopping…" else "Stop", "wait-stop", enabled = !pending) {
                for (entry in eligible) shown.stop(entry)
            }
    }
    runs.firstNotNullOfOrNull { shown.book.problem(it) }?.let { MessageLine(it) }
}
