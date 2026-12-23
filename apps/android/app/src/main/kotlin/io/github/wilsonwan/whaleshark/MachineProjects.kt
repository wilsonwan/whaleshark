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

internal class RemovalDialog(val id: String, val epoch: String) {
    var shown by mutableStateOf<ProjectRemoval?>(null)
    var changed by mutableStateOf(false)
    var busy by mutableStateOf(false)
    var removing by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    var counted: Map<String, Long>? = null
}

private fun DirectorySnapshot.sessionsOf(project: String) =
    entities.values
        .filter { (it.data as? EntityData.Session)?.project == project }
        .associate { it.id to it.seq }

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

    var removal by mutableStateOf<RemovalDialog?>(null)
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
        removal?.let {
            if (it.epoch != current || snapshot.project(it.id) == null) removal = null
            else if (it.counted != null && it.counted != snapshot.sessionsOf(it.id))
                machine.connection?.let { connection -> count(it, connection) }
        }
        browser?.observe()
    }

    fun back(): Boolean {
        val sheet = editor
        when {
            removal != null -> removal = null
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
        browser?.repositories?.leavePlace()
        browser = null
        forSession = false
    }

    /** Leaves the ways to add a project for [project], chosen for the next session. */
    fun goTo(project: String) {
        startsSession = forSession
        closeBrowser()
        highlight = project
        machine.newSession.startIn(project)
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

    fun askRemoval(sheet: ProjectEditor, connection: Connected) {
        if (editor !== sheet || removal != null || busy(sheet.id)) return
        count(RemovalDialog(sheet.id, sheet.epoch).also { removal = it }, connection)
    }

    fun closeRemoval() {
        if (removal?.removing == true) return
        removal = null
    }

    fun count(dialog: RemovalDialog, connection: Connected, remove: Boolean = false) {
        if (dialog.busy || removal !== dialog) return
        dialog.busy = true
        dialog.removing = remove
        dialog.error = null
        dialog.counted = directory.sessionsOf(dialog.id)
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val removes = removeIfUnchanged(dialog, connection, remove)
                if (removal !== dialog) return@launch
                when (removes) {
                    is SessionResult.Success -> {
                        removal = null
                        if (editor?.id == dialog.id) editor = null
                    }
                    is SessionResult.Failure -> dialog.error = removes.projectMessage()
                    null -> Unit
                }
            } finally {
                dialog.busy = false
                dialog.removing = false
            }
            if (removal === dialog && dialog.counted != directory.sessionsOf(dialog.id))
                count(dialog, connection)
        }
    }

    private suspend fun removeIfUnchanged(
        dialog: RemovalDialog,
        connection: Connected,
        remove: Boolean,
    ): SessionResult<*>? {
        val counts = machine.actions.projectRemoval(connection, dialog.id)
        if (removal !== dialog) return null
        if (counts is SessionResult.Failure) {
            if (counts.code == "not_found") removal = null
            return counts
        }
        val fresh = (counts as SessionResult.Success).value
        val previous = dialog.shown
        dialog.shown = fresh
        if (previous != null && previous != fresh) dialog.changed = true
        if (!remove || previous != fresh) return null
        return machine.actions.write(connection) {
            if (removal === dialog) removeProject(dialog.id) else null
        }
    }

    /** True once a project was added for a new session, until that shows. */
    var startsSession by mutableStateOf(false)

    private var forSession = false

    /** Opens the ways to add a project. With [forSession] New session follows it. */
    fun browse(way: AddWay? = null, forSession: Boolean = false) {
        browser?.let { open ->
            way?.let(open::choose)
            this.forSession = forSession
        }
        if (browser != null || machine.connection == null || directory.cursor == null) return
        highlight = null
        this.forSession = forSession
        browser = FolderBrowser(machine, way)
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

    fun create(view: FolderBrowser, connection: Connected) {
        val epoch = directory.cursor?.epoch ?: return
        val draft = view.newName
        val name = folderName(draft.text) ?: return
        fun eligible() =
            view === browser &&
                draft === view.newName &&
                editor == null &&
                connection === machine.connection &&
                directory.cursor?.epoch == epoch
        if (adding || !eligible()) return
        adding = true
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val result =
                    machine.actions.changeProject(connection, createProject(name), ::eligible)
                if (result is SessionResult.Success) machine.newSession.startIn(result.value.id)
                if (view !== browser) return@launch
                when (result) {
                    is SessionResult.Success -> {
                        closeBrowser()
                        highlight = result.value.id
                    }
                    is SessionResult.Failure -> view.refusedNew(name, result)
                    null -> Unit
                }
            } finally {
                adding = false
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
                if (result is SessionResult.Success) machine.newSession.startIn(result.value.id)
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
