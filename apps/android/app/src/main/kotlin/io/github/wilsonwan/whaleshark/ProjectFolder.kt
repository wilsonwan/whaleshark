package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.addProject
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

private fun meaning(computer: String) =
    "Let this project use a folder?\n\n" +
        "Threads may read and change files there and run commands, as far as the permissions of " +
        "the project allow. They may do so on $computer also while you are away and the app is " +
        "closed, until you take the folder out of the project or archive the project.\n\n" +
        "A folder is a place to work in, not a wall. What else an agent can reach depends on the " +
        "agent and its permissions."

/** Gives the whole project [mission] a folder from the message box of its chat. */
internal class ProjectFolder(
    private val controls: ComposerState,
    private val mission: String,
) {
    private val machine = controls.machine
    var asks by mutableStateOf(false)
    var chooses by mutableStateOf(false)
    private var busy by mutableStateOf(false)
    private val full = "A project has ${MissionLimits.FOLDERS} folders at most."

    val name
        get() = machine.name

    /** Why no folder can be added now. */
    val problem: String?
        get() {
            val folders = machine.missions.desk(mission).detail?.mission?.plan?.folders.orEmpty()
            return when {
                machine.connection == null -> "${machine.name.oneLine()} is not connected."
                busy -> "Adding a folder…"
                folders.size >= MissionLimits.FOLDERS -> full
                else -> null
            }
        }

    /** Reads the project, for as long as the entry is on the screen. */
    fun follow() = machine.missions.open(mission)

    fun take(path: String) {
        chooses = false
        val connection = machine.connection ?: return
        if (busy) return
        busy = true
        controls.failure = null
        machine.scope.launch {
            try {
                val (id, name) = known(connection, path) ?: return@launch
                if (give(connection, id) && controls.suggest("In the folder ${name.oneLine()}: "))
                    controls.wantsFocus = true
            } finally {
                busy = false
            }
        }
    }

    private fun refused(failure: SessionResult.Failure): Nothing? {
        controls.failure = failure.projectMessage()
        return null
    }

    private suspend fun known(connection: Connected, path: String): Pair<String, String>? {
        val directory = machine.link.directory.snapshot.value
        val id = directory.projectAt(path)
        if (id != null) return id to directory.project(id)?.name.orEmpty()
        val added = machine.actions.changeProject(connection, addProject(path)) { true }
        return when (added) {
            is SessionResult.Success -> added.value.project.let { it.id to it.data.name }
            is SessionResult.Failure -> refused(added)
            null -> null
        }
    }

    private suspend fun give(connection: Connected, folder: String): Boolean {
        val checks = MISSION_EDITS in connection.features
        repeat(2) { tried ->
            val read = machine.actions.missions(connection, Missions.get(mission))
            if (read is SessionResult.Failure) refused(read)
            val folders =
                (read as? SessionResult.Success)?.value?.mission?.plan?.folders ?: return false
            if (folder in folders) return true
            if (folders.size >= MissionLimits.FOLDERS) {
                controls.failure = full
                return false
            }
            val call = Missions.giveFolders(mission, folders + folder, folders.takeIf { checks })
            val given = machine.actions.missions(connection, call)
            if (given !is SessionResult.Failure) return true
            if (given.code != "conflict" || tried > 0) {
                refused(given)
                return false
            }
        }
        return false
    }
}

/** What gives the project of this chat a folder. Null in every other session, and at rest. */
@Composable
internal fun rememberProjectFolder(
    controls: ComposerState,
    session: EntityData.Session,
): ProjectFolder? {
    val id = session.mission?.id.takeIf { session.ofProject && session.coordinates }
    val project = id?.let { controls.machine.shownDirectory().mission(it) }
    if (project == null || project.archivedAt != null || project.pausedAt != null) return null
    return remember(controls, id) { ProjectFolder(controls, id) }
}

/** The entry of the plus menu. */
@Composable
internal fun ProjectFolderRow(folder: ProjectFolder, close: () -> Unit) {
    DisposableEffect(folder) { onDispose(folder.follow()) }
    val problem = folder.problem
    SheetRow(
        "Work in a folder…",
        "add-project-folder",
        opens(problem == null) {
            close()
            folder.asks = true
        },
        detail = problem,
        icon = { SheetIcon(LineIcons.folder) },
    )
}

/** Says what a folder means for a project, and lets the person choose one after that. */
@Composable
internal fun ProjectFolderSheets(folder: ProjectFolder, machine: MachineSessions) {
    if (folder.asks)
        Confirm(meaning(folder.name), "Choose", { folder.asks = false }) {
            folder.asks = false
            folder.chooses = true
        }
    val connection = machine.connection
    if (folder.chooses && connection != null)
        FolderSheet(
            "Folder for this project",
            machine,
            connection,
            { folder.chooses = false },
            choose = folder::take,
        )
}
