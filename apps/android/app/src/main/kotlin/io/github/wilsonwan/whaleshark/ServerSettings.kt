package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.TitleEndpoint
import io.github.wilsonwan.whaleshark.protocol.followSharedSettings
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

/** Changes to the settings a server keeps for every device that connects to it. */
internal class ServerSettings(private val machine: MachineSessions) {
    /** The MCP servers being turned on or off. */
    val switching = mutableStateSetOf<String>()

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

    val mcp
        get() =
            machine.link.directory.snapshot.value.entities[EntityKey("mcp", "machine")]?.data
                as? EntityData.Mcp

    fun save(change: SettingsChange) {
        val connection = machine.connection
        val titleWriter = change.titleWriter != null
        if (connection == null) {
            lastFailure = SaveFailure("Not connected to ${machine.name}.", titleWriter)
            return
        }
        lastFailure = null
        saves++
        machine.scope.launch {
            try {
                val result = machine.actions.write(connection) { changeSettings(change) }
                report(result, titleWriter)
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

    fun enable(server: String, on: Boolean) {
        val connection = machine.connection
        if (connection == null || !switching.add(server)) return
        lastFailure = null
        machine.scope.launch {
            try {
                report(machine.actions.write(connection) { enableMcp(server, on) })
            } finally {
                switching.remove(server)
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
