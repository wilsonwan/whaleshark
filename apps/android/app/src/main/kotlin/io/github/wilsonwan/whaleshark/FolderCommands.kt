package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.COMMAND_PAGES
import io.github.wilsonwan.whaleshark.protocol.FolderCommand
import io.github.wilsonwan.whaleshark.protocol.MAX_COMMAND_PAGE_LENGTH
import io.github.wilsonwan.whaleshark.protocol.MAX_FOLDER_COMMANDS
import io.github.wilsonwan.whaleshark.protocol.REPOSITORY_DEFAULTS
import io.github.wilsonwan.whaleshark.protocol.RepositoryDefaults
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_ARCHIVE_COMMAND
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_SETUP
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_SETUP_WAIT
import io.github.wilsonwan.whaleshark.protocol.readCommandPage
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal class CommandEdit(val original: FolderCommand?) {
    var failure by mutableStateOf<String?>(null)
    var name by mutableStateOf(original?.name.orEmpty())
    var line by mutableStateOf(original?.line.orEmpty())
        private set

    var setup by mutableStateOf(original?.setup == true)
        private set

    var cleanup by mutableStateOf(original?.cleanup == true)
    var renewCleanup by mutableStateOf(false)
    var waitForSetup by mutableStateOf(original?.waitForSetup == true)

    fun approve(automatic: Boolean) {
        setup = automatic
        if (!automatic) waitForSetup = false
    }

    fun changeLine(text: String) {
        if (text != line && text.length <= 1024 && text.none(Char::isISOControl)) {
            line = text
            if (cleanup) renewCleanup = true
            cleanup = false
            approve(false)
        }
    }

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
        return FolderCommand(name.trim(), line, address, setup, waitForSetup, cleanup)
    }
}

private const val NOT_A_PAGE = "The page takes a port or an address on this session’s computer."

@Composable
internal fun FolderCommands(one: StartPlace, several: Boolean) {
    FolderCommands(
        one.sessions,
        one.connection,
        one.project.id,
        one.project.data.commands.orEmpty(),
        several,
        one.project.data.repositoryDefaults,
    )
}

@Composable
internal fun FolderCommands(
    sessions: MachineSessions,
    connection: Connected,
    id: String,
    commands: List<FolderCommand>,
    several: Boolean = false,
    repository: RepositoryDefaults? = null,
    onSaved: () -> Unit = {},
) {
    val cleanupSupported = WORKTREE_ARCHIVE_COMMAND in connection.features
    val setupSupported = WORKTREE_SETUP in connection.features
    val enabled = !sessions.projects.busy(id)
    val edits = sessions.projects.commandEdits
    fun close() {
        edits.remove(id)
    }
    Column {
        RepositoryHeading(
            sessions,
            id,
            repository?.takeIf { REPOSITORY_DEFAULTS in connection.features },
            several,
        )
        commands.forEachIndexed { index, command ->
            NavRow(
                command.name.marked(),
                "command-$index",
                command.line.marked(),
                value =
                    when {
                        setupSupported && command.setup && cleanupSupported && command.cleanup ->
                            "Setup · Cleanup"
                        setupSupported && command.setup -> "Setup"
                        cleanupSupported && command.cleanup -> "Cleanup"
                        else -> null
                    },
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
            sessions.projects.setCommands(id, next, commands, { edit.failure = it }) {
                if (edits[id] === edit) {
                    close()
                    onSaved()
                }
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
                    edit::changeLine,
                    Modifier.fillMaxWidth().testTag("command-line"),
                    label = { Text("Command") },
                    enabled = enabled,
                    singleLine = true,
                )
                if (COMMAND_PAGES in connection.features)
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
                if ((setupSupported || cleanupSupported) && line.isNotEmpty())
                    Text(
                        line.marked(),
                        Modifier.fillMaxWidth().testTag("command-preview"),
                        fontFamily = FontFamily.Monospace,
                        style = MaterialTheme.typography.bodySmall,
                    )
                if (setupSupported)
                    SetupSwitch(
                        edit,
                        others.firstOrNull { it.setup },
                        enabled && !stale,
                        WORKTREE_SETUP_WAIT in connection.features,
                    )
                if (cleanupSupported)
                    CleanupSwitch(edit, others.firstOrNull { it.cleanup }, enabled && !stale)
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
                            edit.command()?.let { command ->
                                val keepSetup = !setupSupported || !command.setup
                                val keepCleanup = !cleanupSupported || !command.cleanup
                                val next = others.map {
                                    it.copy(
                                        setup = it.setup && keepSetup,
                                        waitForSetup = it.waitForSetup && keepSetup,
                                        cleanup = it.cleanup && keepCleanup,
                                    )
                                }
                                save(next.toMutableList().apply { add(index, command) })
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

@Composable
private fun SetupSwitch(
    edit: CommandEdit,
    previous: FolderCommand?,
    enabled: Boolean,
    waitSupported: Boolean,
) {
    SwitchRow(
        "Run when creating a worktree",
        "command-setup",
        edit.setup,
        if (waitSupported) "Runs automatically on this computer in each new worktree."
        else "Runs automatically on this computer in each new worktree, alongside the agent.",
        enabled = enabled && edit.line.isNotBlank(),
        side = 0.dp,
        change = edit::approve,
    )
    if (waitSupported)
        SwitchRow(
            "Wait for setup before starting the agent",
            "command-wait",
            edit.waitForSetup,
            if (edit.waitForSetup) "The agent waits until the command succeeds."
            else "The agent starts alongside the automatic command.",
            enabled = enabled && edit.setup,
            side = 0.dp,
        ) {
            edit.waitForSetup = it
        }
    if (edit.setup && previous != null)
        Caption("Saving will stop ${previous.name.marked()} from running automatically.")
    if (!edit.setup && edit.original?.setup == true && edit.line != edit.original.line)
        Caption("Turn on automatic setup again to approve the changed command.")
}

@Composable
private fun CleanupSwitch(edit: CommandEdit, previous: FolderCommand?, enabled: Boolean) {
    SwitchRow(
        "Run in the worktree when archiving",
        "command-cleanup",
        edit.cleanup,
        "Runs after the session’s other commands stop, never in the main folder.",
        enabled = enabled && edit.line.isNotBlank(),
        side = 0.dp,
    ) {
        edit.cleanup = it
        edit.renewCleanup = false
    }
    if (edit.cleanup && previous != null)
        Caption("Saving replaces ${previous.name.marked()} as the cleanup command.")
    if (edit.renewCleanup) Caption("Turn on cleanup again to approve the changed command.")
}
