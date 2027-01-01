package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FolderCommand
import io.github.wilsonwan.whaleshark.protocol.RepositoryDefaults

@Composable
internal fun RepositoryHeading(
    sessions: MachineSessions,
    id: String,
    repository: RepositoryDefaults?,
    several: Boolean,
) {
    val rows = repository?.commands.orEmpty()
    val computer = sessions.name.takeIf { several }
    if (rows.isEmpty()) {
        Group("Commands", computer)
        return
    }
    val count = rows.count { it.state == "pending" || it.state == "changed" }
    var open by remember(id) { mutableStateOf(false) }
    var failure by remember(id) { mutableStateOf<String?>(null) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { Group("Commands", computer) }
        TextButton({ open = true }, Modifier.weight(1.5f).testTag("review-commands")) {
            Text("Review repository commands ($count)")
        }
    }
    if (!open) return
    Sheet("Review repository commands", { open = false }, tall = true) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("whaleshark.json · ${sessions.name}")
            Caption(
                "Allow saves a command on this computer. Setup runs automatically in future worktrees. Personal names and setup take priority. Up to 20 commands can be active."
            )
            failure?.let { MessageLine(it) }
            rows.forEachIndexed { index, row ->
                HorizontalDivider()
                row.previous?.let {
                    Text("Previously approved")
                    Definition(it)
                    Text("Proposed")
                }
                Definition(row.command)
                row.reason?.let { Caption(it) }
                val approved =
                    row.state == "approved" || (row.state == "blocked" && row.previous != null)
                if (row.state == "approved") Caption("Approved from whaleshark.json")
                if (row.state != "blocked" || approved)
                    Row {
                        TextButton(
                            {
                                failure = null
                                sessions.projects.reviewCommand(id, row.command, !approved) {
                                    failure = it
                                }
                            },
                            Modifier.testTag("review-command-$index"),
                            enabled = !sessions.projects.busy(id),
                        ) {
                            Text(if (approved) "Revoke" else "Allow")
                        }
                        if (!approved) TextButton({ open = false }) { Text("Not now") }
                    }
            }
        }
    }
}

@Composable
private fun Definition(command: FolderCommand) {
    Text(command.name.marked(), style = MaterialTheme.typography.titleSmall)
    Text(command.line.marked(), fontFamily = FontFamily.Monospace)
    Caption(
        when {
            !command.setup -> "Manual · no waiting"
            command.waitForSetup -> "Setup · agent waits"
            else -> "Setup · agent starts immediately"
        }
    )
    command.page?.let { Text(it) }
}

@Composable
internal fun DefaultSource(
    label: String,
    tag: String,
    personal: String?,
    file: String?,
    fallback: String,
    enabled: Boolean,
    reset: () -> Unit,
) {
    val choices = listOf("Personal" to personal, "whaleshark.json" to file, "Default" to fallback)
    val used = choices.indexOfFirst { it.second != null }
    var open by remember { mutableStateOf(false) }
    TextButton({ open = true }, Modifier.padding(horizontal = 12.dp).testTag(tag)) {
        Text("$label · ${choices[used].first}")
    }
    if (open)
        Sheet("$label source", { open = false }) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                choices.forEachIndexed { i, (source, value) ->
                    Text((if (i == used) "✓ " else "") + "$source · ${value?:"Not set"}")
                }
                if (used == 0)
                    TextButton(
                        {
                            open = false
                            reset()
                        },
                        Modifier.testTag("reset-$tag"),
                        enabled = enabled,
                    ) {
                        Text(if (file == null) "Follow default" else "Follow whaleshark.json")
                    }
            }
        }
}
