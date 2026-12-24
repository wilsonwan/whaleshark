package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.fitsTitleInput
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import io.github.wilsonwan.whaleshark.protocol.sessionTitle

@Composable
internal fun RowMenu(
    row: SessionRow,
    section: Section,
    name: String,
    target: RowTarget?,
    start: RowAction? = null,
    dismiss: () -> Unit,
) {
    var step by remember { mutableStateOf(start) }
    val actions = target?.machine?.rowActions
    val enabled =
        target != null &&
            target.connection === target.machine.connection &&
            !target.machine.rowActions.busy(row.id)
    val original = target?.row ?: row
    var title by
        rememberSaveable(stateSaver = Saver({ hideKeys(it) }, { it })) {
            mutableStateOf(original.session.title.takeIf(::fitsTitleInput).orEmpty())
        }
    var oversized by rememberSaveable { mutableStateOf(!fitsTitleInput(original.session.title)) }
    fun submit(action: RowAction, until: Long? = null) {
        dismiss()
        if (target != null) actions?.choose(target, action, title, until)
    }
    val time = rememberTimeWords()
    CoverConversation()
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(revealHidden(original.title), inlineContent = marks, maxLines = 2) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (target == null) Revealed("Not connected to $name.")
                if (step == null) MenuWatch(row, name, target, enabled)
                when (step) {
                    RowAction.RENAME -> {
                        OutlinedTextField(
                            title,
                            {
                                oversized = !fitsTitleInput(it)
                                if (!oversized) title = it
                            },
                            label = { Text("Title") },
                            modifier = Modifier.testTag("session-title"),
                            isError = oversized || sessionTitle(title) == null,
                        )
                        if (oversized)
                            Text(
                                "Enter at most 1,000 characters before trimming. The longer title was not accepted."
                            )
                        else if (sessionTitle(title) == null)
                            Text(
                                "Enter 1 to ${ProtocolLimits.MAX_TITLE_LENGTH} characters after trimming, without control characters or invalid Unicode."
                            )
                    }
                    RowAction.SNOOZE ->
                        for (choice in Snooze.entries) {
                            Action(
                                choice.label(time),
                                "snooze-${choice.name}",
                                enabled = enabled,
                            ) {
                                submit(RowAction.SNOOZE, choice.until())
                            }
                        }
                    else ->
                        for (action in original.session.choices(section)) {
                            Action(
                                action.label,
                                "row-${action.name}",
                                enabled =
                                    enabled &&
                                        (action != RowAction.ARCHIVE || !row.session.running),
                            ) {
                                if (action == RowAction.RENAME || action == RowAction.SNOOZE)
                                    step = action
                                else submit(action)
                            }
                        }
                }
            }
        },
        confirmButton = {
            if (step == RowAction.RENAME)
                Action(
                    "Save",
                    "save-title",
                    enabled = enabled && !oversized && sessionTitle(title) != null,
                    look = Look.FILLED,
                ) {
                    submit(RowAction.RENAME)
                }
        },
        dismissButton = { Action("Cancel", "cancel-row", onClick = dismiss) },
    )
}
