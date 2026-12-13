package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

internal fun DirectorySnapshot.project(id: String) =
    entities[EntityKey("project", id)]?.data as? EntityData.Project

internal fun DirectorySnapshot.projectAt(path: String) =
    entities.values.firstOrNull { (it.data as? EntityData.Project)?.path == path }?.id

internal class ProjectEditor(val id: String, val epoch: String) {
    var rename by mutableStateOf<Draft?>(null)
    var error by mutableStateOf<String?>(null)

    fun edit(value: String) {
        rename = rename?.edit(value, MAX_RENAME_INPUT)
        error = null
    }
}

internal fun SessionResult.Failure.projectMessage() = if (replyLost) displayMessage() else message

internal class MachineProjects(private val machine: MachineSessions) {
    private val directory
        get() = machine.link.directory.snapshot.value

    private val changes = mutableStateMapOf<String, Unit>()

    fun busy(id: String) = id in changes

    var adding by mutableStateOf(false)
        private set

    var editor by mutableStateOf<ProjectEditor?>(null)
        private set

    var browser by mutableStateOf<FolderBrowser?>(null)
        private set

    var highlight by mutableStateOf<String?>(null)
        private set

    private var epoch: String? = null

    fun observe() {
        val snapshot = directory
        val current = snapshot.cursor?.epoch
        if (current != epoch) highlight = null
        epoch = current
        editor?.let {
            if (it.epoch != current || snapshot.project(it.id) == null) editor = null
        }
        browser?.observe()
    }

    fun back(): Boolean {
        val sheet = editor
        when {
            sheet?.rename != null -> {
                sheet.rename = null
                sheet.error = null
            }
            sheet != null -> editor = null
            browser != null -> closeBrowser()
            else -> {
                highlight = null
                return false
            }
        }
        return true
    }

    private fun closeBrowser() {
        browser?.close()
        browser = null
    }

    fun open(id: String, epoch: String) {
        if (directory.cursor?.epoch != epoch || directory.project(id) == null) return
        highlight = null
        editor = ProjectEditor(id, epoch)
    }

    fun openFolder(path: String, epoch: String) {
        val id = directory.projectAt(path) ?: return
        open(id, epoch)
    }

    fun browse() {
        if (browser != null || machine.connection == null || directory.cursor == null) return
        highlight = null
        browser = FolderBrowser(machine)
        browser?.observe()
    }

    fun change(sheet: ProjectEditor, connection: Connected, trust: ProjectTrust? = null) {
        val draft = sheet.rename
        val name = draft?.takeIf { it.attempted == null }?.let { projectName(it.text) }
        fun eligible(): Boolean {
            val snapshot = directory
            val project = snapshot.project(sheet.id) ?: return false
            if (
                editor !== sheet ||
                    connection !== machine.connection ||
                    sheet.epoch != snapshot.cursor?.epoch ||
                    draft !== sheet.rename
            )
                return false
            return if (trust != null)
                draft == null && project.trust != null && trust != project.trust
            else name != null && name != project.name
        }
        if (busy(sheet.id) || !eligible()) return
        changes[sheet.id] = Unit
        sheet.error = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val result =
                    if (trust != null)
                        machine.actions.write(connection) {
                            if (eligible()) setTrust(sheet.id, trust) else null
                        }
                    else
                        machine.actions.changeProject(
                            connection,
                            renameProject(sheet.id, checkNotNull(name)),
                            ::eligible,
                        )
                if (editor !== sheet) return@launch
                if (
                    sheet.rename !== draft && !(result is SessionResult.Failure && result.replyLost)
                )
                    return@launch
                when (result) {
                    is SessionResult.Success -> sheet.rename = null
                    is SessionResult.Failure -> sheet.error = result.projectMessage()
                    null -> Unit
                }
            } finally {
                changes.remove(sheet.id)
            }
        }
    }

    fun add(view: FolderBrowser, connection: Connected, path: String) {
        val epoch = directory.cursor?.epoch ?: return
        val lookup = view.lookup
        fun eligible() =
            view === browser &&
                lookup == view.lookup &&
                editor == null &&
                connection === machine.connection &&
                directory.cursor?.epoch == epoch &&
                view.canAdd(connection, directory, path)
        if (adding || !eligible()) return
        adding = true
        view.dismissAddError()
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val result = machine.actions.changeProject(connection, addProject(path), ::eligible)
                if (view !== browser) return@launch
                if (result is SessionResult.Failure && result.replyLost) {
                    view.refused(path, result)
                    return@launch
                }
                if (epoch != directory.cursor?.epoch || lookup != view.lookup || editor != null)
                    return@launch
                when (result) {
                    is SessionResult.Success -> {
                        closeBrowser()
                        highlight = result.value.id
                    }
                    is SessionResult.Failure -> view.refused(path, result)
                    null -> Unit
                }
            } finally {
                adding = false
            }
        }
    }
}
