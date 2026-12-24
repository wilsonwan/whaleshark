package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch

internal fun DirectorySnapshot.project(id: String) =
    entities[EntityKey("project", id)]?.data as? EntityData.Project

internal fun DirectorySnapshot.projectAt(path: String) =
    entities.values.firstOrNull { (it.data as? EntityData.Project)?.path == path }?.id

internal class ProjectEditor(val id: String, val epoch: String) {
    var rename by mutableStateOf<Draft?>(null)
    var error by mutableStateOf<String?>(null)

    /** The connection to the computer whose trust the person is choosing. */
    var trusting by mutableStateOf<String?>(null)

    /** Whether the person is choosing the computers it goes from. */
    var removing by mutableStateOf(false)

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

    /** The connections whose computers get a project too, once the directory shows it here. */
    private val alsoOn = mutableMapOf<String, List<String>>()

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

    fun forgetHighlight() {
        highlight = null
    }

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
        bringAdded()
    }

    private fun bringAdded() {
        val here = alsoOn.keys.mapNotNull { id -> directory.project(id)?.let { id to it } }
        for ((id, project) in here) {
            val machines = alsoOn.remove(id).orEmpty()
            val way = bringWay(project.sharedKey, project.address) ?: continue
            if (!project.apart) machine.bringing.list.bring(machines, project.name, way)
        }
    }

    fun back(): Boolean {
        val sheet = editor
        when {
            removal != null -> closeRemoval()
            sheet?.removing == true -> sheet.removing = false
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

    /** Goes on adding a project on the computer of [other]. */
    fun browseOn(other: MachineProjects) {
        val way = browser?.chosen
        val next = forSession
        closeBrowser()
        other.browse(way, next)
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

    fun askRemoval(id: String) {
        val connection = machine.connection ?: return
        val epoch = directory.cursor?.epoch ?: return
        if (removal != null || busy(id) || directory.project(id) == null) return
        count(RemovalDialog(id, epoch).also { removal = it }, connection)
    }

    /**
     * Removes the project here and on the computers of [others], where that was asked. This one is
     * the last, so that the page of the project stays while another can still fail.
     */
    fun removeWith(others: List<MachineProjects>) {
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            others.mapNotNull { it.removeAsked() }.joinAll()
            if (others.any { it.removal != null }) return@launch
            removeAsked()?.join()
            if (removal == null) editor?.removing = false
        }
    }

    private fun removeAsked(): Job? {
        val connection = machine.connection ?: return null
        return removal?.let { count(it, connection, remove = true) }
    }

    fun closeRemoval() {
        if (removal?.removing == true) return
        removal = null
    }

    fun count(dialog: RemovalDialog, connection: Connected, remove: Boolean = false): Job? {
        if (dialog.busy || removal !== dialog) return null
        dialog.busy = true
        dialog.removing = remove
        dialog.error = null
        dialog.counted = directory.sessionsOf(dialog.id)
        return machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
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
        editor = null
        this.forSession = forSession
        browser = FolderBrowser(machine, way)
        browser?.observe()
    }

    /** Renames the project here, and in the [others] where it is on another computer too. */
    fun rename(
        sheet: ProjectEditor,
        connection: Connected,
        others: List<Pair<MachineProjects, String>> = emptyList(),
    ) {
        val draft = sheet.rename ?: return
        val name = draft.takeIf { it.attempted == null }?.let { projectName(it.text) } ?: return
        fun eligible() =
            editor === sheet &&
                connection === machine.connection &&
                sheet.epoch == directory.cursor?.epoch &&
                draft === sheet.rename &&
                directory.project(sheet.id).let { it != null && it.name != name }
        if (busy(sheet.id) || !eligible()) return
        sheet.error = null
        for ((other, id) in others) other.change(id, { sheet.error = it }) {
            val here = other.directory.project(id)
            other.machine.actions.changeProject(it, renameProject(id, name)) {
                here != null && here.name != name
            }
        }
        change(
            sheet.id,
            { if (editor === sheet) sheet.error = it },
            { if (sheet.rename === draft) sheet.rename = null },
        ) {
            machine.actions.changeProject(it, renameProject(sheet.id, name), ::eligible)
        }
    }

    fun setTrust(id: String, trust: ProjectTrust, failed: (String) -> Unit) =
        change(id, failed) { connection ->
            val epoch = directory.cursor?.epoch
            machine.actions.write(connection) {
                val now = directory.project(id)?.trust
                val eligible = epoch == directory.cursor?.epoch && now != null && now != trust
                if (eligible) setTrust(id, trust) else null
            }
        }

    /** Keeps the project apart from others with the name of its folder, or joins it with them. */
    fun setApart(id: String, apart: Boolean, failed: (String) -> Unit) =
        change(id, failed) { connection ->
            val epoch = directory.cursor?.epoch
            machine.actions.write(connection) {
                val eligible =
                    epoch == directory.cursor?.epoch && directory.project(id)?.apart == !apart
                if (eligible) setApart(id, apart) else null
            }
        }

    private fun change(
        id: String,
        failed: (String) -> Unit,
        done: () -> Unit = {},
        call: suspend (Connected) -> SessionResult<*>?,
    ) {
        val connection = machine.connection ?: return
        if (busy(id)) return
        changes[id] = Unit
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                when (val result = call(connection)) {
                    is SessionResult.Success -> done()
                    is SessionResult.Failure -> failed(result.projectMessage())
                    null -> Unit
                }
            } finally {
                changes.remove(id)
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

    /** [others] are the connections whose computers get the project too. */
    fun add(
        view: FolderBrowser,
        connection: Connected,
        path: String,
        others: List<String> = emptyList(),
    ) {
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
                if (result is SessionResult.Success) {
                    machine.newSession.startIn(result.value.id)
                    alsoOn[result.value.id] = others
                    bringAdded()
                }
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
