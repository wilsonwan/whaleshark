package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.AGENT_BROWSER_ACCESS
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATES
import io.github.wilsonwan.whaleshark.protocol.AGENT_UPDATE_CHECKS
import io.github.wilsonwan.whaleshark.protocol.AUTOMATIC_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.GIT_AUTO_PULL
import io.github.wilsonwan.whaleshark.protocol.SESSION_TITLE_INSTRUCTIONS
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.TitleEndpoint
import io.github.wilsonwan.whaleshark.protocol.WINDOWS_SHELL
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_PREPARATION
import io.github.wilsonwan.whaleshark.protocol.checkWindowsShells
import io.github.wilsonwan.whaleshark.protocol.followSharedSettings
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

/** Changes to the settings a server keeps for every device that connects to it. */
internal class ServerSettings(private val machine: MachineSessions) {
    var removedTitleKey by mutableStateOf<TitleEndpoint?>(null)

    val presetSheet = AgentSheetState()
    val titleSheet = AgentSheetState()

    private var saves by mutableIntStateOf(0)
    val saving: Boolean
        get() = saves > 0

    private data class SaveFailure(val message: String, val titleWriter: Boolean)

    private var lastFailure by mutableStateOf<SaveFailure?>(null)

    val failure
        get() = lastFailure?.message

    val titleWriterFailure
        get() = lastFailure?.takeIf { it.titleWriter }?.message

    val current
        get() =
            machine.link.directory.snapshot.value.entities[EntityKey("settings", "machine")]?.data
                as? EntityData.Settings

    var pendingUpdates by mutableStateOf<Boolean?>(null)

    var pendingChecks by mutableStateOf<Boolean?>(null)

    fun applyPendingUpdates() {
        applyPendingChecks()
        val wanted = pendingUpdates ?: return
        val connection = machine.connection ?: return
        if (AGENT_UPDATES !in connection.features) {
            pendingUpdates = null
            lastFailure = SaveFailure("Automatic updates were left out. Update the server.", false)
            return
        }
        val now = current?.updateAgents ?: return
        pendingUpdates = null
        if (now != wanted) save(SettingsChange(updateAgents = wanted))
    }

    var checkingShells by mutableStateOf(false)
        private set

    fun checkShells() {
        val connection = machine.connection ?: return
        if (WINDOWS_SHELL !in connection.features || checkingShells || saving) return
        lastFailure = null
        checkingShells = true
        machine.scope.launch {
            try {
                report(machine.actions.write(connection) { send(checkWindowsShells()) })
            } finally {
                checkingShells = false
            }
        }
    }

    private fun applyPendingChecks() {
        val wanted = pendingChecks ?: return
        val connection = machine.connection ?: return
        if (AGENT_UPDATE_CHECKS !in connection.features) {
            pendingChecks = null
            lastFailure = SaveFailure("Update checks were left out. Update the server.", false)
            return
        }
        val now = current?.checkAgentUpdates ?: return
        pendingChecks = null
        if (now != wanted) save(SettingsChange(checkAgentUpdates = wanted))
    }

    fun save(change: SettingsChange, saved: () -> Unit = {}) {
        val connection = machine.connection
        val titleWriter = change.titleWriter != null
        if (connection == null) {
            lastFailure = SaveFailure("Not connected to ${machine.name}.", titleWriter)
            return
        }
        if (change.windowsShell != null && WINDOWS_SHELL !in connection.features) {
            lastFailure = SaveFailure("Windows shell selection is unavailable.", false)
            return
        }
        if (
            AUTOMATIC_ARCHIVE !in connection.features &&
                (change.archiveInactive != null ||
                    change.archiveIdleDays != null ||
                    change.archiveKeepPullRequests != null ||
                    change.archiveOnClose != null)
        ) {
            lastFailure = SaveFailure("Update the server to change automatic archive.", false)
            return
        }
        if (change.gitAutoPull != null && GIT_AUTO_PULL !in connection.features) {
            lastFailure =
                SaveFailure("Update the server to keep the default branch up to date.", false)
            return
        }
        if (change.prepareWorktrees != null && WORKTREE_PREPARATION !in connection.features) {
            lastFailure = SaveFailure("Update the server to prepare worktrees while typing.", false)
            return
        }
        if (change.agentBrowserAccess != null && AGENT_BROWSER_ACCESS !in connection.features) {
            lastFailure = SaveFailure("Update the server to change Agent browser access.", false)
            return
        }
        if (change.checkAgentUpdates != null && AGENT_UPDATE_CHECKS !in connection.features) {
            lastFailure = SaveFailure("Update the server to check for agent updates.", false)
            return
        }
        if (
            change.titleInstructions != null && SESSION_TITLE_INSTRUCTIONS !in connection.features
        ) {
            lastFailure =
                SaveFailure("Update the server to set instructions for session titles.", false)
            return
        }
        lastFailure = null
        saves++
        machine.scope.launch {
            try {
                val result = machine.actions.write(connection) { changeSettings(change) }
                report(result, titleWriter)
                if (result is SessionResult.Success) saved()
            } finally {
                saves--
            }
        }
    }

    /** Makes the computer use the values that the person's others have for [settings]. */
    fun follow(settings: Set<FollowedSetting>) {
        val connection = machine.connection ?: return
        lastFailure = null
        saves++
        machine.scope.launch {
            try {
                report(machine.actions.write(connection) { send(followSharedSettings(settings)) })
            } finally {
                saves--
            }
        }
    }

    private fun report(result: SessionResult<Unit>?, titleWriter: Boolean = false) {
        val message =
            when (result) {
                is SessionResult.Success -> return
                is SessionResult.Failure ->
                    if (titleWriter && !result.replyLost) result.message
                    else result.displayMessage()
                null -> "Not connected to ${machine.name}."
            }
        lastFailure = SaveFailure(message, titleWriter)
    }
}
