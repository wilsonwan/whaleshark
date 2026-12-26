package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FolderCommand
import io.github.wilsonwan.whaleshark.protocol.MAX_FOLDER_COMMANDS
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun FolderCommands(
    one: StartPlace,
    several: Boolean,
    save: (List<FolderCommand>) -> Unit,
) {
    val commands = one.project.data.commands.orEmpty()
    val enabled = !one.projects.busy(one.project.id)
    var editing by remember(commands) { mutableStateOf<Int?>(null) }
    Column {
        Group("Commands", if (several) one.sessions.name else null)
        commands.forEachIndexed { index, command ->
            NavRow(
                command.name.marked(),
                "command-$index",
                command.line.marked(),
                enabled = enabled,
            ) {
                editing = index
            }
        }
        if (commands.size < MAX_FOLDER_COMMANDS)
            NavRow("Add command", "add-command", LineIcons.plus, enabled = enabled) {
                editing = commands.size
            }
    }
    editing?.let { index ->
        val old = commands.getOrNull(index)
        var name by remember { mutableStateOf(old?.name.orEmpty()) }
        var line by remember { mutableStateOf(old?.line.orEmpty()) }
        val others = commands.filterIndexed { i, _ -> i != index }
        val taken = others.any { it.name == name.trim() }
        Sheet(if (old == null) "Add command" else "Edit command", { editing = null }) {
            Column(Modifier.padding(horizontal = 20.dp), Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    name,
                    { if (it.length <= 32 && it.none(Char::isISOControl)) name = it },
                    Modifier.fillMaxWidth().testTag("command-name"),
                    label = { Text("Name") },
                    isError = taken,
                    supportingText = if (taken) ({ Text("Choose a different name.") }) else null,
                    singleLine = true,
                )
                OutlinedTextField(
                    line,
                    { if (it.length <= 1024 && it.none(Char::isISOControl)) line = it },
                    Modifier.fillMaxWidth().testTag("command-line"),
                    label = { Text("Command") },
                    singleLine = true,
                )
                Row {
                    if (old != null)
                        TextButton(
                            onClick = {
                                save(others)
                                editing = null
                            },
                            enabled = enabled,
                        ) {
                            Text("Remove")
                        }
                    Spacer(Modifier.weight(1f))
                    Button(
                        onClick = {
                            val next = others.toMutableList()
                            next.add(index, FolderCommand(name.trim(), line))
                            save(next)
                            editing = null
                        },
                        modifier = Modifier.testTag("save-command"),
                        enabled = enabled && name.isNotBlank() && line.isNotBlank() && !taken,
                    ) {
                        Text("Save")
                    }
                }
            }
        }
    }
}
