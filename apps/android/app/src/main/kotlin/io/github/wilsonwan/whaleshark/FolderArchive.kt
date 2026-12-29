package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.key
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.FOLDER_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.Project
import io.github.wilsonwan.whaleshark.protocol.setProjectArchived
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.launch

internal class FolderChange(val archived: Boolean, val error: String? = null) {
    val pending = error == null
}

internal class FolderArchive(
    val restore: Boolean,
    val enabled: Boolean,
    val problem: String?,
    val change: () -> Unit,
)

private class ArchiveMember(
    val name: String,
    val sessions: MachineSessions,
    val connection: Connected?,
    val project: Project,
) {
    private val changes = sessions.projects.archiveChanges

    var change: FolderChange?
        get() = changes[project.id]
        set(value) {
            if (value == null) changes.remove(project.id) else changes[project.id] = value
        }

    val unavailable =
        when {
            connection == null -> "Connect to $name."
            FOLDER_ARCHIVE !in connection.features -> "Update the server on $name."
            else -> null
        }

    fun ready() =
        unavailable == null &&
            connection === sessions.connection &&
            sessions.link.directory.snapshot.value.project(project.id) == project.data

    suspend fun write(archived: Boolean): String? {
        val call = setProjectArchived(project.id, archived)
        val result = sessions.actions.changeProject(checkNotNull(connection), call, ::ready)
        return when (result) {
            is SessionResult.Success -> null
            is SessionResult.Failure -> "$name — ${result.projectMessage()}"
            null -> "Check the connection to $name and try again."
        }
    }
}

private fun List<ArchiveMember>.setArchived(target: Boolean) {
    if (any { !it.ready() || it.change?.pending == true }) return
    val request = FolderChange(target)
    for (member in this) member.change = request
    first().sessions.scope.launch(start = CoroutineStart.UNDISPATCHED) {
        var failure: FolderChange? = null
        try {
            val results = map { async { it to it.write(target) } }.awaitAll()
            val errors = results.mapNotNull { it.second }
            if (errors.isNotEmpty()) {
                val changed = results.mapNotNull { (member, error) ->
                    member.name.takeIf { error == null && member.project.data.archived != target }
                }
                val verb = if (target) "Archived" else "Brought back"
                val report = if (changed.isEmpty()) "" else "$verb on ${changed.joinToString()}. "
                failure = FolderChange(target, report + errors.joinToString(" "))
            }
        } finally {
            for (member in this@setArchived) {
                if (member.change === request) member.change = failure
            }
        }
    }
}

@Composable
internal fun JoinedProject.folderArchive(machines: List<Machine>): FolderArchive? {
    val members = places.map { place ->
        val machine = machines.first { it.entry.id == place.machine }
        val state = key(place.machine) { machine.state() as? Connected }
        ArchiveMember(machine.name, checkNotNull(machine.sessions), state, place.project)
    }
    if (members.all { it.connection != null && it.unavailable != null }) return null
    val unavailable = members.mapNotNull { it.unavailable }
    val pending = members.any { it.change?.pending == true }
    val attempt = members.first().change?.takeIf { change -> members.all { it.change === change } }
    val previous = attempt?.takeIf { change ->
        places.any { it.project.data.archived != change.archived }
    }
    if (attempt?.error != null && previous == null)
        SideEffect {
            for (member in members) if (member.change === attempt) member.change = null
        }
    val target = previous?.archived ?: !archived
    val problem = (listOfNotNull(previous?.error) + unavailable).joinToString(" ").ifEmpty { null }
    return FolderArchive(!target, !pending && unavailable.isEmpty(), problem) {
        members.setArchived(target)
    }
}
