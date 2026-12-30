package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.cardCorner

private const val STEP = 20
private const val PREVIEW_LENGTH = 300
private const val DISABLED_ALPHA = 0.5f

private fun ItemContent.User.preview(): String {
    val words = text.ifBlank { attachments.joinToString(", ") { it.name } }
    return buildString {
            var gap = false
            for (letter in words) {
                if (letter.isWhitespace()) {
                    gap = isNotEmpty()
                    continue
                }
                if (gap) append(' ')
                gap = false
                append(letter)
                if (length > PREVIEW_LENGTH) break
            }
        }
        .ifEmpty { "Empty message" }
        .cut(PREVIEW_LENGTH)
}

private data class MessageEntry(val place: SessionPlace, val preview: String, val time: Long)

private class MessageHistory(private val session: String, latest: TimelineSnapshot?) {
    val entries = mutableStateListOf<MessageEntry>()
    var older by mutableStateOf(latest?.older ?: true)
        private set

    var failed by mutableStateOf(false)
        private set

    private var before = latest?.pageBoundary

    init {
        if (latest != null) {
            val first = latest.pageBoundary ?: 0
            append(latest.items.filter { it.seq >= first })
        }
    }

    private fun append(items: List<TimelineItem>) {
        entries.addAll(
            items.asReversed().mapNotNull { item ->
                val message = item.content as? ItemContent.User ?: return@mapNotNull null
                if (!message.isOwnMessage) return@mapNotNull null
                MessageEntry(SessionPlace(session, item.id, item.seq), message.preview(), item.time)
            }
        )
    }

    suspend fun load(machine: MachineSessions, connection: Connected, wanted: Int) {
        failed = false
        while (older && entries.size < wanted) {
            val boundary = before
            val result = machine.actions.timelinePage(connection, session, boundary)
            if (connection !== machine.connection) return
            if (result is SessionResult.Failure) {
                failed = true
                return
            }
            val page = (result as SessionResult.Success).value
            val first = page.items.firstOrNull()?.seq
            if (
                (page.older && first == null) ||
                    (boundary != null && page.items.any { it.seq >= boundary })
            ) {
                failed = true
                return
            }
            append(page.items)
            before = first
            older = page.older
        }
    }
}

@Composable
internal fun ColumnScope.YourMessages(
    sessions: MachineSessions?,
    session: String,
    connection: Connected?,
    dismiss: () -> Unit,
) {
    val epoch = sessions?.shownDirectory()?.cursor?.epoch
    val history =
        remember(sessions, session, epoch) {
            val open = sessions?.timeline?.value?.takeIf { it.session == session }
            val latest =
                open?.snapshot?.value?.takeIf {
                    it.cursor != null &&
                        it.newerUntil == null &&
                        !it.detached &&
                        (it.current || connection == null)
                }
            MessageHistory(session, latest)
        }
    var wanted by rememberSaveable(session) { mutableIntStateOf(STEP) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(history, connection, wanted, attempt) {
        if (sessions != null && connection != null) history.load(sessions, connection, wanted)
    }
    val shown =
        sessions
            ?.timeline
            ?.collectAsState()
            ?.value
            ?.takeIf { it.session == session }
            ?.let {
                key(it) { it.snapshot.collectAsState().value }
            }
    val time = rememberTimeWords()
    val count = minOf(wanted, history.entries.size)
    LazyColumn(
        Modifier.weight(1f, fill = false)
            .padding(horizontal = sheetMargin)
            .padding(top = 16.dp, bottom = 20.dp)
            .clip(RoundedCornerShape(cardCorner))
            .testTag("your-messages"),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        items(count, key = { history.entries[it].place.seq }) { index ->
            val entry = history.entries[index]
            val reachable = connection != null || shown?.containsOwnMessage(entry.place) == true
            Column(
                Modifier.fillMaxWidth()
                    .rowFill()
                    .clickable(enabled = reachable, role = Role.Button) {
                        dismiss()
                        sessions?.place = entry.place
                    }
                    .testTag("your-message-${entry.place.seq}")
                    .heightIn(min = menuRow)
                    .padding(horizontal = rowPadding, vertical = 10.dp)
                    .alpha(if (reachable) 1f else DISABLED_ALPHA),
                verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
            ) {
                ProvideTextStyle(MaterialTheme.typography.bodyLarge) { Revealed(entry.preview, 2) }
                if (entry.time > 0)
                    Text(
                        time.dated(entry.time),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                    )
            }
        }
        item {
            when {
                history.entries.size > wanted ||
                    history.older && count == wanted && connection != null ->
                    MenuRow("Show earlier messages", LineIcons.history, "your-messages-earlier") {
                        wanted += STEP
                    }
                sessions == null || connection == null ->
                    MessageStatus("History is unavailable while disconnected.")
                history.failed -> {
                    MessageStatus("Could not load messages.")
                    MenuRow("Try again", LineIcons.refreshCw, "your-messages-retry") { attempt++ }
                }
                history.older -> MessageStatus("Loading messages…")
                count == 0 -> MessageStatus("You have not sent a message yet")
            }
        }
    }
}

@Composable
private fun MessageStatus(text: String) {
    Text(
        text,
        Modifier.padding(horizontal = rowPadding, vertical = 14.dp).semantics {
            liveRegion = LiveRegionMode.Polite
        },
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
