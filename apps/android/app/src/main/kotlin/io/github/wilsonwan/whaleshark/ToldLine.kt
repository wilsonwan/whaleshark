package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.StartedSuggestion

internal const val TASK = "Task from the coordinator"
internal const val TOLD = "From the coordinator"

internal val StartedSuggestion.words
    get() = "Started from a suggestion" + if (changed) " that you changed" else ""

/** What the coordinator told a thread. It opens to the words, which are for the agent. */
@Composable
internal fun ToldLine(
    row: ConversationRow,
    message: ItemContent.User,
    sessions: SubagentLinks,
    toggle: () -> Unit,
) =
    Column(Modifier.fillMaxWidth().testTag("item-${row.item.id}")) {
        QuietLine(row.words, "told", hidden = false, opened = row.opened, open = toggle)
        if (!row.opened) return@Column
        Column(
            Modifier.padding(start = 12.dp, bottom = 8.dp).testTag("told-text"),
            Arrangement.spacedBy(8.dp),
        ) {
            UserText(message, row.item.id, sessions, bare = true)
            val coordinator = message.from
            val open = sessions.openSession
            if (coordinator != null && open != null)
                Action("Show the chat", "show-chat") { open(coordinator) }
        }
    }
