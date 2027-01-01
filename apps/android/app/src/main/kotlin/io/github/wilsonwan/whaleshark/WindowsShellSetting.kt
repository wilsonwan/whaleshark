package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.WindowsShell

private val WindowsShell.label
    get() =
        when (this) {
            WindowsShell.AUTO -> "Automatic"
            WindowsShell.PWSH -> "PowerShell 7"
            WindowsShell.POWERSHELL -> "Windows PowerShell"
            WindowsShell.GIT_BASH -> "Git Bash"
        }

@Composable
internal fun WindowsShellSetting(targets: SettingsTargets) {
    val writer = targets.sessions.serverSettings
    val choice = targets.settings.windowsShell ?: WindowsShell.AUTO
    val shells = targets.settings.windowsShells
    val enabled = targets.enabled && !writer.checkingShells
    val automatic =
        when {
            shells?.pwsh != null -> WindowsShell.PWSH
            shells?.powershell != null -> WindowsShell.POWERSHELL
            else -> null
        }
    val summary =
        when {
            shells == null -> "Could not check installed shells."
            automatic == null -> "Automatic cannot find a shell."
            else -> "Automatic uses ${automatic.label}."
        }
    fun entry(shell: WindowsShell, path: String?, help: String) =
        PickEntry(shell.wire, shell.label, path ?: "Not installed. $help", path != null)

    val picks =
        listOf(
            PickEntry(WindowsShell.AUTO.wire, WindowsShell.AUTO.label, summary),
            entry(
                WindowsShell.PWSH,
                shells?.pwsh,
                "Run winget install Microsoft.PowerShell on this computer.",
            ),
            entry(
                WindowsShell.POWERSHELL,
                shells?.powershell,
                "Restore Windows PowerShell in Windows.",
            ),
            entry(WindowsShell.GIT_BASH, shells?.gitBash, "Install Git for Windows with Git Bash."),
        )
    Group("Terminals")
    PickRow(
        "Shell",
        "windows-shell",
        if (enabled && shells != null) picks else emptyList(),
        choice.wire,
        detail = "For new terminals, project commands and worktree setup.",
        value = choice.label,
    ) { word ->
        val selected = WindowsShell.entries.first { it.wire == word }
        targets.save(SettingsChange(windowsShell = selected))
    }
    val inset = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
    if (shells != null && picks.any { it.id == choice.wire && !it.enabled }) {
        val fallback = shells.effective?.choice?.let { "Using Automatic (${it.label})." }
        Caption("${choice.label} is no longer installed. ${fallback ?: summary}", inset)
    }
    Caption(summary, inset)
    NavRow(
        when {
            writer.checkingShells -> "Checking…"
            writer.saving -> "Saving…"
            else -> "Check again"
        },
        "check-windows-shells",
        enabled = enabled,
        onClick = writer::checkShells,
    )
}
