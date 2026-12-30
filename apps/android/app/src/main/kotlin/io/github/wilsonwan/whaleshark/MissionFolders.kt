package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.GoneFolder
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.setWorktreeByDefault
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay

private const val WHOLE_FOLDER =
    "This holds for all new sessions in this folder, not only for those of this project."
private const val WORKTREE_REFRESH_MS = 5_000L

private val markRoom = 34.dp

/** Where a project works. What Git knows of a folder is asked only while this is on the screen. */
@Composable
internal fun MissionFolders(
    source: HomeSource,
    settings: MissionSettings,
    mission: Mission,
    able: Boolean,
    visible: Boolean,
) {
    val folders = settings.folders.value(mission)
    val hidden = mission.privateFolder
    val shown = folders - setOfNotNull(hidden)
    val gone = mission.goneFolders
    val others =
        source.directory.orderedChoices(source.connected).filter {
            it.id != null && it.id !in folders
        }
    val room = folders.size < MissionLimits.FOLDERS
    val place = settings.context
    val rows = settings.folderRows(folders) - setOfNotNull(hidden)
    Column(Modifier.fillMaxWidth().testTag("settings-folders")) {
        for (id in rows) key(id) {
            if (id in shown)
                FolderRow(
                    source,
                    settings,
                    id,
                    able,
                    visible,
                    coordinates = hidden == null && id == folders.firstOrNull(),
                ) {
                    settings.removeFolder(id)
                }
            else
                RemovedRow(source.folderName(id), "folder-undo-$id", able && room) {
                    settings.returnFolder(id)
                }
        }
        for (one in gone) key("gone-${one.id}") {
            GoneFolder(
                one,
                able,
                choose = { place.step = ContextStep.MENU }.takeIf { room },
                leave = { settings.folders.edit { it } }.takeIf { folders.isNotEmpty() },
            )
        }
        SettingProblem(settings.folders.problem)
        if (room) AddMissionFolder(source, settings, others, able)
    }
}

private fun HomeSource.folderName(id: String) =
    directory.project(id)?.name?.oneLine() ?: "Unknown folder"

@Composable
private fun FolderRow(
    source: HomeSource,
    settings: MissionSettings,
    id: String,
    able: Boolean,
    visible: Boolean,
    coordinates: Boolean,
    remove: () -> Unit,
) {
    val name = source.folderName(id)
    var open by remember { mutableStateOf(false) }
    Column(missionSide.fillMaxWidth().testTag("settings-folder-$id")) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            ProjectMark(settings.machine, id, name)
            Column(Modifier.weight(1f)) {
                Text(name, style = MaterialTheme.typography.bodyLarge)
                source.directory.project(id)?.path?.let { QuietWords(it) }
                if (coordinates) QuietWords("The coordinator works here")
            }
            if (!coordinates)
                Box {
                    IconAction(
                        LineIcons.ellipsisVertical,
                        "Menu for $name",
                        "folder-menu-$id",
                        enabled = able,
                    ) {
                        open = true
                    }
                    RoundMenu(open, { open = false }) {
                        MenuItem("Remove from the project", LineIcons.x, "folder-remove-$id") {
                            open = false
                            remove()
                        }
                    }
                }
        }
        NewSessionsIn(source.connected, settings.startIn(id), id, name, able, visible)
    }
}

/** The choice for new sessions in one folder, including presses still on their way. */
internal class FolderStart(private val settings: MissionSettings, private val id: String) {
    private val machine = settings.machine
    private var saved by mutableStateOf<Boolean?>(null)
    private var pending by mutableStateOf<Boolean?>(null)
    private var last = 0

    val worktree
        get() = pending ?: saved

    var problem by mutableStateOf<String?>(null)
        private set

    suspend fun read(connection: Connected) {
        if (pending != null) return
        val asked = last
        val result = machine.actions.bases(connection, id)
        if (asked != last || pending != null) return
        when (result) {
            is SessionResult.Success ->
                saved = result.value.takeUnless { it.needsFirstCommit }?.worktreeByDefault
            is SessionResult.Failure ->
                if (
                    result.code == ErrorCodes.NOT_A_REPOSITORY ||
                        result.code == ErrorCodes.UNKNOWN_METHOD
                )
                    saved = null
        }
    }

    fun choose(value: Boolean) {
        if (!settings.reachable || settings.archived || value == worktree) return
        val press = ++last
        pending = value
        problem = null
        settings.inOrder { connection ->
            val result =
                when {
                    connection == null -> SessionResult.Failure("Not connected")
                    settings.archived -> SessionResult.Failure(PROJECT_ARCHIVED_LINE)
                    machine.shownDirectory().project(id) == null ->
                        SessionResult.Failure(SETTING_CONFLICT)
                    else ->
                        machine.actions.write(connection) { send(setWorktreeByDefault(id, value)) }
                }
            if (result is SessionResult.Success) saved = value
            if (press == last) {
                pending = null
                problem =
                    when (result) {
                        is SessionResult.Failure -> result.projectMessage()
                        is SessionResult.Success -> null
                        null -> "Not connected"
                    }
            }
        }
    }
}

@Composable
private fun NewSessionsIn(
    connection: Connected?,
    start: FolderStart,
    id: String,
    name: String,
    able: Boolean,
    visible: Boolean,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(connection, start, visible, lifecycle) {
        if (!visible || connection == null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            start.read(connection)
            while (start.worktree != null) {
                delay(WORKTREE_REFRESH_MS)
                start.read(connection)
            }
        }
    }
    val worktree = start.worktree ?: return
    var open by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth()
            .clickable(able, role = Role.Button) { open = true }
            .heightIn(min = touchTarget)
            .padding(start = markRoom + 16.dp, end = 12.dp)
            .testTag("folder-start-$id"),
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            if (worktree) "New sessions get their own worktree"
            else "New sessions work in the folder",
            Modifier.weight(1f),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        RowEnd()
    }
    start.problem?.let { MessageLine(it) }
    if (!open) return
    Sheet("New sessions in $name", { open = false }) {
        Caption(WHOLE_FOLDER, Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
        Column(Modifier.selectableGroup().padding(vertical = 8.dp)) {
            for ((value, words) in placeNames) Option(
                words,
                "folder-start-in-${if (value) "worktree" else "folder"}",
                value == worktree,
                able,
            ) {
                open = false
                start.choose(value)
            }
        }
    }
}

@Composable
internal fun RemovedRow(name: String, tag: String, able: Boolean, undo: () -> Unit) =
    Row(
        missionSide.fillMaxWidth().heightIn(min = 56.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(revealHidden(name).text, style = MaterialTheme.typography.bodyLarge)
            QuietWords("Removed")
        }
        Chip("Undo", tag, label = "Undo, $name", enabled = able, filled = true, onClick = undo)
    }

@Composable
private fun GoneFolder(
    folder: GoneFolder,
    able: Boolean,
    choose: (() -> Unit)?,
    leave: (() -> Unit)?,
) =
    Row(
        missionSide.fillMaxWidth().padding(vertical = 8.dp).testTag("folder-gone-${folder.id}"),
        Arrangement.spacedBy(16.dp),
    ) {
        Icon(
            LineIcons.triangleAlert,
            contentDescription = null,
            Modifier.padding(5.dp).size(24.dp),
            tint = MaterialTheme.colorScheme.error,
        )
        Column(Modifier.weight(1f)) {
            Text(
                revealHidden(folder.name.oneLine()).text,
                style = MaterialTheme.typography.bodyLarge,
            )
            QuietWords("This folder was removed from Whaleshark.")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (choose != null)
                    Chip(
                        "Choose another",
                        "folder-gone-other",
                        enabled = able,
                        filled = true,
                        onClick = choose,
                    )
                if (leave != null)
                    Chip("Leave it out", "folder-gone-out", enabled = able, onClick = leave)
            }
        }
    }
