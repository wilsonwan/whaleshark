package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.text.DateFormat
import java.time.Instant
import java.time.ZoneId
import java.util.Date
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal const val CUT_OFF_BY_RESTART = "Cut off by the restart"
private const val RESTARTING = "Restarting\u2026"
private const val DONE_FOR = 5_000L

/** The restarts of coordinators on one connection. They go on when their page closes. */
internal class CoordinatorRestarts(private val machine: MachineSessions) {
    /** A restart that runs, or [done] one that is still shown. */
    class Step(val inChat: Boolean, val done: Boolean = false)

    private val steps = mutableStateMapOf<String, Step>()
    private val problems = mutableStateMapOf<String, String>()

    fun step(id: String) = steps[id]

    fun runs(id: String) = steps[id]?.done == false

    /** Why the last restart from the chat of the project [id] failed, until one works. */
    fun problem(id: String) = problems[id]

    fun leaveChat(id: String) {
        problems -= id
    }

    fun restartInChat(id: String) = begin(id, inChat = true) { problems[id] = it }

    /** Restarts the coordinator of the project [id]. Why that failed goes to [failed]. */
    fun restart(id: String, failed: (String) -> Unit) = begin(id, inChat = false, failed)

    private fun begin(id: String, inChat: Boolean, failed: (String) -> Unit) {
        val connection = machine.connection
        if (connection == null || runs(id)) return
        steps[id] = Step(inChat)
        machine.scope.launch {
            val call = Missions.restartCoordinator(id)
            when (val result = machine.actions.missions(connection, call)) {
                is SessionResult.Failure -> {
                    steps -= id
                    failed(result.missionMessage())
                }
                is SessionResult.Success -> {
                    problems -= id
                    val done = Step(inChat, done = true)
                    steps[id] = done
                    delay(DONE_FOR)
                    if (steps[id] === done) steps -= id
                }
            }
        }
    }
}

/** Says above the message box of a coordinator that it gives no sign, and restarts it. */
@Composable
internal fun SilentLine(
    sessions: MachineSessions?,
    directory: DirectorySnapshot,
    row: SessionRow?,
    connected: Boolean,
) {
    val mission = directory.coordinatedBy(row)?.takeIf { it.archivedAt == null }
    val id = (row?.owner as? MissionOf)?.mission
    if (sessions == null || mission == null || id == null) return
    val restarts = sessions.missions.changes.restarts
    RetainedEffect(restarts, id) { onRetire { restarts.leaveChat(id) } }
    val since = mission.silentSince
    val step = restarts.step(id)?.takeIf { !it.done }
    val problem = restarts.problem(id)
    val text =
        when {
            step != null && (step.inChat || since != null) -> RESTARTING
            problem != null -> problem
            since != null -> "No sign of the coordinator since ${lastSign(since)}."
            else -> return
        }
    SlimLine(
        text,
        if (problem != null && step == null) "Try again" else "Restart",
        "restart-coordinator",
        LineIcons.circleAlert,
        announced = true,
        enabled = connected && step == null,
        maxLines = 8,
    ) {
        restarts.restartInChat(id)
    }
}

@Composable
private fun lastSign(since: Long): String {
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val now = clock(60_000)
    return remember(context, locale, since, now) {
        val zone = ZoneId.systemDefault()
        fun day(at: Long) = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
        val at = Date(since)
        val time = android.text.format.DateFormat.getTimeFormat(context).format(at)
        if (day(since) == day(now)) time
        else "${DateFormat.getDateInstance(DateFormat.MEDIUM, locale).format(at)} $time"
    }
}

/** The entry of the project's menu, or null when the server cannot do it. */
internal fun restartEntry(
    source: HomeSource,
    id: String,
    mission: EntityData.Mission,
    ask: () -> Unit,
): MenuEntry? {
    val book = source.sessions?.missions?.takeIf { it.canRestart } ?: return null
    val reason =
        when {
            book.changes.restarts.runs(id) -> RESTARTING
            mission.archivedAt != null -> "This project is archived."
            source.connected == null -> "Not connected"
            mission.pausedAt != null -> "This project is paused."
            mission.session == null -> NOT_STARTED
            else -> null
        }
    return MenuEntry(
        MissionChoice.RESTART.label,
        MissionChoice.RESTART.icon,
        enabled = reason == null,
        tag = "project-restart",
        detail = reason,
        act = ask,
    )
}

@Composable
internal fun RestartQuestion(connected: Boolean, dismiss: () -> Unit, restart: () -> Unit) {
    val focus = remember { FocusRequester() }
    CoverConversation()
    AlertDialog(
        onDismissRequest = dismiss,
        modifier =
            Modifier.onPreviewKeyEvent {
                if (it.key != Key.Escape) return@onPreviewKeyEvent false
                if (it.type == KeyEventType.KeyUp) dismiss()
                true
            },
        title = { Text("Restart the coordinator?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(
                    "It is back in a few seconds. What it is doing now is cut off, and then it " +
                        "goes on. Threads keep working."
                )
                if (!connected) MessageLine("Not connected")
            }
        },
        confirmButton = {
            LaunchedEffect(Unit) { focus.requestFocus() }
            Action(
                "Restart",
                "confirm",
                Modifier.focusRequester(focus).focusProperties { canFocus = connected },
                enabled = connected,
                look = Look.FILLED,
                onClick = restart,
            )
        },
        dismissButton = { Action("Cancel", "cancel", onClick = dismiss) },
    )
}

/** Says how a restart from the menu goes, for as long as it runs and a moment longer. */
@Composable
internal fun RestartNote(restarts: CoordinatorRestarts, id: String) {
    val step = restarts.step(id)?.takeIf { !it.inChat } ?: return
    Row(
        missionSide.fillMaxWidth().padding(vertical = 8.dp).testTag("restart-note").semantics(
            mergeDescendants = true
        ) {
            liveRegion = LiveRegionMode.Polite
        },
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        if (step.done)
            Icon(
                LineIcons.check,
                contentDescription = null,
                Modifier.size(18.dp),
                tint = LocalWhalesharkColors.current[ColorTokens.statusDone],
            )
        Text(
            if (step.done) "Restarted" else "Restarting the coordinator\u2026",
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}
