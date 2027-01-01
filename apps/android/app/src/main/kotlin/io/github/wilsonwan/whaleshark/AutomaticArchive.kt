package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AUTOMATIC_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.previewArchive
import io.github.wilsonwan.whaleshark.protocol.setAutoArchive
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

@Composable
internal fun AutomaticArchive(targets: SettingsTargets) {
    val sessions = targets.sessions
    val connection = sessions.connection ?: return
    if (AUTOMATIC_ARCHIVE !in connection.features) return
    val settings = targets.settings
    val active = settings.archiveInactive ?: false
    val days = (settings.archiveIdleDays ?: 7).toString()
    val keep = settings.archiveKeepPullRequests ?: false
    key(sessions, connection, active, days, keep) {
        var on by remember { mutableStateOf(active) }
        var field by remember { mutableStateOf(days) }
        var skip by remember { mutableStateOf(keep) }
        fun cancel() {
            on = active
            field = days
            skip = keep
        }
        SwitchRow(
            "Archive inactive sessions",
            "archive-inactive",
            on,
            "Move idle sessions and their subagents to Archived when work has stopped.",
            enabled = targets.enabled,
        ) {
            when {
                it -> on = true
                active -> targets.save(SettingsChange(archiveInactive = false))
                else -> cancel()
            }
        }
        if (on) {
            val count =
                field.toIntOrNull()?.takeIf { it in 1..365 && field.all { ch -> ch in '0'..'9' } }
            OutlinedTextField(
                value = field,
                onValueChange = { field = it },
                modifier =
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp).testTag("archive-days"),
                enabled = targets.enabled,
                label = { Text("Days without activity") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                isError = count == null,
                supportingText = {
                    Text(
                        if (count == null) "Enter a whole number from 1 to 365."
                        else
                            "Full 24-hour days since activity in the conversation or its subagents."
                    )
                },
            )
            SwitchRow(
                "Keep sessions with pull requests",
                "archive-keep-pulls",
                skip,
                "Skip linked pull requests for inactivity. Merge and close rules still apply.",
                enabled = targets.enabled,
            ) {
                skip = it
            }
            if (!active || count != days.toInt() || keep != skip) {
                key(count, skip) { ArchivePreview(targets, count, skip, ::cancel) }
            }
        }
    }
    SwitchRow(
        "Archive when a pull request closes without merging",
        "archive-on-close",
        settings.archiveOnClose ?: false,
        "Wait for all linked pull requests to close or merge and for work to stop.",
        enabled = targets.enabled,
    ) {
        targets.save(SettingsChange(archiveOnClose = it))
    }
}

@Composable
private fun ArchivePreview(
    targets: SettingsTargets,
    days: Int?,
    keep: Boolean,
    cancel: () -> Unit,
) {
    val sessions = targets.sessions
    val connection = sessions.connection ?: return
    var attempt by remember { mutableIntStateOf(0) }
    Column(Modifier.padding(horizontal = 20.dp), Arrangement.spacedBy(8.dp)) {
        val result =
            key(attempt) {
                produceState<SessionResult<Long>?>(null) {
                        if (days != null)
                            value =
                                sessions.actions.write(connection) {
                                    send(previewArchive(true, days, keep))
                                } ?: SessionResult.Failure("Computer disconnected.")
                    }
                    .value
            }
        if (days != null) {
            when (result) {
                null -> Text("Checking sessions on this computer…")
                is SessionResult.Failure -> {
                    Text("Could not count sessions. ${result.message}")
                    Action("Retry", "archive-retry") { attempt++ }
                }
                is SessionResult.Success -> {
                    val unit = if (result.value == 1L) "session" else "sessions"
                    Text("${result.value} $unit would move to Archived now.")
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Action("Cancel", "archive-cancel", enabled = !targets.saving, onClick = cancel)
            Action(
                "Apply",
                "archive-apply",
                enabled = targets.enabled && result is SessionResult.Success,
                look = Look.FILLED,
            ) {
                targets.save(
                    SettingsChange(
                        archiveInactive = true,
                        archiveIdleDays = days,
                        archiveKeepPullRequests = keep,
                    )
                )
            }
        }
    }
}

@Composable
internal fun ArchiveChoices(
    target: RowTarget,
    never: Boolean,
    enabled: Boolean,
    dismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    for (choice in listOf(false, true)) {
        Option(
            if (choice) "Never archive automatically" else "Use computer settings",
            if (choice) "archive-never" else "archive-computer",
            choice == never,
            enabled && !saving && AUTOMATIC_ARCHIVE in target.connection.features,
        ) {
            if (choice == never) dismiss()
            else {
                saving = true
                scope.launch {
                    val reply =
                        target.machine.actions.write(target.connection) {
                            send(setAutoArchive(target.row.id, choice))
                        }
                    when (reply) {
                        is SessionResult.Success -> dismiss()
                        is SessionResult.Failure -> error = reply.message
                        null -> error = "Computer disconnected."
                    }
                    saving = false
                }
            }
        }
    }
    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
}
