package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.COMMAND_PAGES
import io.github.wilsonwan.whaleshark.protocol.FolderCommand
import io.github.wilsonwan.whaleshark.protocol.MAX_COMMAND_PAGE_LENGTH
import io.github.wilsonwan.whaleshark.protocol.MAX_FOLDER_COMMANDS
import io.github.wilsonwan.whaleshark.protocol.readCommandPage
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal class CommandEdit(val original: FolderCommand?) {
    var failure by mutableStateOf<String?>(null)
    var name by mutableStateOf(original?.name.orEmpty())
    var line by mutableStateOf(original?.line.orEmpty())
    private val savedPage =
        original?.page?.let { (webAddress(it) as? WebAddress.Here)?.shown ?: it }
    var page by mutableStateOf(savedPage.orEmpty())
    var pageFailure by mutableStateOf<String?>(null)

    /** The command as it is written now, or null with [pageFailure] when its page is no address. */
    fun command(): FolderCommand? {
        val typed = page.trim()
        val address =
            when {
                typed.isEmpty() -> null
                typed == savedPage -> original?.page
                else -> {
                    val read = readCommandPage(typed)
                    pageFailure =
                        when {
                            read == null -> NOT_A_PAGE
                            webAddress(read) == WebAddress.Encrypted -> ENCRYPTED_PAGE
                            else -> null
                        }
                    if (pageFailure != null) return null
                    read
                }
            }
        return FolderCommand(name.trim(), line, address)
    }
}

private const val NOT_A_PAGE = "The page takes a port or an address on this session’s computer."

@Composable
internal fun FolderCommands(one: StartPlace, several: Boolean) {
    val commands = one.project.data.commands.orEmpty()
    val enabled = !one.projects.busy(one.project.id)
    val edits = one.projects.commandEdits
    val id = one.project.id
    fun close() {
        edits.remove(id)
    }
    Column {
        Group("Commands", if (several) one.sessions.name else null)
        commands.forEachIndexed { index, command ->
            NavRow(
                command.name.marked(),
                "command-$index",
                command.line.marked(),
                enabled = enabled,
            ) {
                edits[id] = CommandEdit(command)
            }
        }
        if (commands.size < MAX_FOLDER_COMMANDS)
            NavRow("Add command", "add-command", LineIcons.plus, enabled = enabled) {
                edits[id] = CommandEdit(null)
            }
    }
    edits[id]?.let { edit ->
        fun save(next: List<FolderCommand>) {
            edit.failure = null
            one.projects.setCommands(id, next, commands, { edit.failure = it }) {
                if (edits[id] === edit) close()
            }
        }
        val index = if (edit.original == null) commands.size else commands.indexOf(edit.original)
        val stale = index < 0
        val name = edit.name
        val line = edit.line
        val others = commands.filterIndexed { i, _ -> i != index }
        val taken = !stale && others.any { it.name == name.trim() }
        Sheet(if (edit.original == null) "Add command" else "Edit command", ::close) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
                Arrangement.spacedBy(12.dp),
            ) {
                OutlinedTextField(
                    name,
                    { if (it.length <= 32 && it.none(Char::isISOControl)) edit.name = it },
                    Modifier.fillMaxWidth().testTag("command-name"),
                    label = { Text("Name") },
                    isError = taken,
                    supportingText = if (taken) ({ Text("Choose a different name.") }) else null,
                    enabled = enabled,
                    singleLine = true,
                )
                OutlinedTextField(
                    line,
                    { if (it.length <= 1024 && it.none(Char::isISOControl)) edit.line = it },
                    Modifier.fillMaxWidth().testTag("command-line"),
                    label = { Text("Command") },
                    enabled = enabled,
                    singleLine = true,
                )
                if (COMMAND_PAGES in one.connection.features)
                    OutlinedTextField(
                        edit.page,
                        {
                            if (
                                it.length <= MAX_COMMAND_PAGE_LENGTH && it.none(Char::isISOControl)
                            ) {
                                edit.page = it
                                edit.pageFailure = null
                            }
                        },
                        Modifier.fillMaxWidth().testTag("command-page"),
                        label = { Text("Page (optional)") },
                        isError = edit.pageFailure != null,
                        supportingText = {
                            Text(
                                edit.pageFailure
                                    ?: "The terminal offers it, for example 5173 or localhost:5173/admin."
                            )
                        },
                        enabled = enabled,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                        singleLine = true,
                    )
                if (stale) MessageLine("This command changed or was removed.")
                else edit.failure?.let { MessageLine(it) }
                Row {
                    if (edit.original != null && !stale)
                        TextButton(
                            onClick = { save(others) },
                            enabled = enabled,
                        ) {
                            Text("Remove")
                        }
                    Spacer(Modifier.weight(1f))
                    Button(
                        onClick = {
                            edit.command()?.let {
                                save(others.toMutableList().apply { add(index, it) })
                            }
                        },
                        modifier = Modifier.testTag("save-command"),
                        enabled =
                            enabled &&
                                !stale &&
                                others.size < MAX_FOLDER_COMMANDS &&
                                name.isNotBlank() &&
                                line.isNotBlank() &&
                                !taken,
                    ) {
                        Text("Save")
                    }
                }
            }
        }
    }
}
