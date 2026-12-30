package io.github.wilsonwan.whaleshark

import android.text.format.DateFormat
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.GO_ON
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.LimitAction
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.TurnOutcome
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.delay

internal const val UNKNOWN_FAILURE = "The agent stopped because of an error."
internal const val GO_ON_TEXT = "Continue where you stopped."

/** Whether the turn failed in a way that trying again may mend by itself. */
internal val ItemContent.TurnEnd.canRepeat
    get() = outcome == TurnOutcome.FAILED && signedOut == null && !untrusted

/**
 * The failed turn that a conversation ends with. The [message] is what its turn was for, or null
 * when the agent began the turn itself or did something in it, so that it only has to continue.
 */
internal class FailedEnd(val id: String, val message: ItemContent.User?)

internal fun TimelineSnapshot.lastTurnItem(): TimelineItem? {
    if (detached) return null
    val last = items.lastOrNull {
        it.content !is ItemContent.Request &&
            it.content !is ItemContent.Threads &&
            (it.content !is ItemContent.Notice || it.content.beginsTurn)
    }
    if (last?.content !is ItemContent.TurnEnd) return null
    if (items.any { (it.content as? ItemContent.Request)?.outcome == RequestOutcome.OPEN })
        return null
    return last
}

internal fun TimelineSnapshot.resumableEnd(): String? {
    if (!current || openRequests.isNotEmpty()) return null
    val last = lastTurnItem() ?: return null
    val end = last.content as ItemContent.TurnEnd
    return when (end.outcome) {
        TurnOutcome.INTERRUPTED -> last.id
        TurnOutcome.STOPPED -> last.id.takeUnless { end.stoppedBy == ItemContent.StoppedBy.PAUSE }
        else -> null
    }
}

internal fun TimelineSnapshot.failedEnd(): FailedEnd? {
    val last = lastTurnItem() ?: return null
    if ((last.content as? ItemContent.TurnEnd)?.canRepeat != true) return null
    val start = items.indexOfLast { it.content.beginsTurn }
    val first = items.getOrNull(start)?.content
    val worked =
        first is ItemContent.Notice ||
            items.subList(start + 1, items.size).any {
                it.content is ItemContent.Agent ||
                    it.content is ItemContent.Thinking ||
                    it.content is ItemContent.ToolRun ||
                    it.content is ItemContent.Subagent
            }
    if (worked) return FailedEnd(last.id, null)
    return (first as? ItemContent.User)?.let { FailedEnd(last.id, it) }
}

/** What the limit that ends at [resetsAt] says at [now]; [time] writes a time of the day. */
internal fun limitWords(resetsAt: Long?, now: Long, zone: ZoneId, time: (Long) -> String): String {
    if (resetsAt == null) return "The usage limit is reached. The agent did not say when it ends."
    if (resetsAt <= now) return "The usage limit that stopped the agent has ended."
    val day = Instant.ofEpochMilli(resetsAt).atZone(zone).toLocalDate()
    val on =
        if (day == Instant.ofEpochMilli(now).atZone(zone).toLocalDate()) ""
        else DateTimeFormatter.ofPattern("'on' EEE d MMM ", Locale.ENGLISH).format(day)
    return "The usage limit is reached. It ends ${on}at ${time(resetsAt)}."
}

@Composable
private fun limitEnded(resetsAt: Long?): Boolean {
    var ended by
        remember(resetsAt) {
            mutableStateOf(resetsAt != null && resetsAt <= System.currentTimeMillis())
        }
    LaunchedEffect(resetsAt) {
        if (resetsAt != null && !ended) {
            delay(resetsAt - System.currentTimeMillis())
            ended = true
        }
    }
    return ended
}

/** Why the turn [end] failed, and with [actions] the way to carry on. */
@Composable
internal fun FailedTurn(
    end: ItemContent.TurnEnd,
    goesOn: Boolean = false,
    actions: (@Composable () -> Unit)? = null,
) {
    val context = LocalContext.current
    val limit = end.limit
    val ended = limitEnded(limit?.resetsAt)
    val reason =
        if (limit == null) end.why ?: UNKNOWN_FAILURE
        else {
            val now = if (ended) Long.MAX_VALUE else System.currentTimeMillis()
            val format = remember(context) { DateFormat.getTimeFormat(context) }
            limitWords(limit.resetsAt, now, ZoneId.systemDefault()) { format.format(Date(it)) } +
                when {
                    !goesOn -> ""
                    ended -> " This session will go on by itself."
                    else -> " This session goes on by itself then."
                }
        }
    val colors = MaterialTheme.colorScheme
    val body: @Composable () -> Unit = {
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
            Icon(
                LineIcons.triangleAlert,
                contentDescription = null,
                Modifier.padding(top = 2.dp).size(20.dp),
                tint = colors.error,
            )
            Column(Modifier.weight(1f)) {
                Text(
                    reason,
                    Modifier.semantics { contentDescription = reason },
                    color = if (actions == null) colors.onSurfaceVariant else colors.onSurface,
                    style =
                        if (actions == null) MaterialTheme.typography.bodyMedium
                        else MaterialTheme.typography.bodyLarge,
                )
                val error = end.error.orEmpty()
                if (error.isNotBlank() && error != reason && "$error." != reason) OwnWords(error)
                actions?.invoke()
            }
        }
    }
    if (actions == null) body()
    else
        Surface(
            Modifier.fillMaxWidth().testTag("failed-end"),
            MaterialTheme.shapes.large,
            Color.Transparent,
            border = BorderStroke(1.dp, colors.outlineVariant),
        ) {
            Box(Modifier.padding(16.dp)) { body() }
        }
}

/** Carries on after the turn [end] of [session], or lets it go on when its limit ends. */
@Composable
internal fun FailedActions(
    machine: MachineSessions,
    session: String,
    data: EntityData.Session,
    end: ItemContent.TurnEnd,
    failed: FailedEnd,
    connected: Boolean,
) {
    val state by machine.link.state.collectAsState()
    val connection = (state as? MachineState.Connected)?.takeIf { connected }
    val controls = machine.composer?.takeIf { it.id == session }
    val free =
        connection != null &&
            controls != null &&
            !controls.folderRecovery.blocked &&
            !data.worktreeBlocked &&
            !controls.busy(Operation.AGAIN) &&
            !controls.busy(Operation.GO_ON)
    if (connection != null && end.limit == null && !data.canCheckFolder(connection))
        RelocateFolder(machine, data.project)
    val resetsAt = end.limit?.resetsAt
    val canGoOn = data.parent == null && connection.knowsGoOn()
    val waits = canGoOn && resetsAt != null && !limitEnded(resetsAt)
    val scheduled = data.limitAction == LimitAction.CONTINUE
    FlowRow(
        Modifier.fillMaxWidth().padding(top = 8.dp),
        Arrangement.spacedBy(8.dp, Alignment.End),
    ) {
        if (canGoOn && scheduled)
            Action("Undo", "go-on-undo", enabled = free) {
                if (connection != null) controls?.goOn(connection, false)
            }
        Action(
            "Try again",
            "try-again",
            enabled = free,
            look = if (waits) Look.TONAL else Look.FILLED,
        ) {
            if (connection != null)
                if (failed.message == null) controls?.carryOn(connection)
                else controls?.sendAgain(connection, failed.message)
        }
        if (waits && !scheduled)
            Action("Go on then", "go-on", enabled = free, look = Look.FILLED) {
                if (connection != null) controls?.goOn(connection, true)
            }
    }
}

private fun MachineState.Connected?.knowsGoOn() = this != null && GO_ON in features
