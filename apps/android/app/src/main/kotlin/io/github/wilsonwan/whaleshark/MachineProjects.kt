package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal fun DirectorySnapshot.project(id: String) =
    entities[EntityKey("project", id)]?.data as? EntityData.Project

internal fun DirectorySnapshot.projectAt(path: String) =
    entities.values.firstOrNull { (it.data as? EntityData.Project)?.path == path }?.id

/** A part of how the sessions of a project start, that the person is choosing. */
internal enum class StartPart {
    PERMISSIONS,
    PLACE,
    TRUST,
    GIT_TEXT,
}

/** The open page of a project. [alone] tells that it was not opened from the list of projects. */
internal class ProjectEditor(val id: String, val epoch: String, val alone: Boolean = false) {
    var focusAgent by mutableStateOf<String?>(null)
    var rename by mutableStateOf<Draft?>(null)
    var error by mutableStateOf<String?>(null)

    /** Why computers did not change how texts are written in the folder. */
    val gitTextFailures = mutableStateListOf<String>()

    var choosing by mutableStateOf<StartPart?>(null)
    var iconDraft by mutableStateOf<FolderIconDraft?>(null)
    var savingIcon by mutableStateOf(false)
    var resetIconFailure by mutableStateOf<String?>(null)
    val agents = AgentSheetState()
    var showsAll by mutableStateOf(false)

    /** The connection to the computer whose permissions and trust the person is choosing. */
    var trusting by mutableStateOf<String?>(null)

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
    var counted: Map<String, RemovalSession>? = null
}

internal data class RemovalSession(
    val state: SessionState,
    val held: Boolean,
    val archivedAt: Long?,
    val worktree: WorktreeState?,
)

private fun DirectorySnapshot.sessionsOf(project: String) = buildMap {
    for (entity in entities.values) {
        val session = entity.data as? EntityData.Session ?: continue
        if (session.project == project)
            put(
                entity.id,
                RemovalSession(
                    session.state,
                    session.hold != null,
                    session.archivedAt,
                    session.worktree,
                ),
            )
    }
}

internal fun SessionResult.Failure.projectMessage() = if (replyLost) displayMessage() else message

internal class MachineProjects(private val machine: MachineSessions) {
    private val directory
        get() = machine.link.directory.snapshot.value

    val archiveChanges = mutableStateMapOf<String, FolderChange>()

    val commandEdits = mutableStateMapOf<String, CommandEdit>()

    /** Rules for texts that were typed and not saved, by the project they are for. */
    val gitTextDrafts = mutableStateMapOf<String, String>()

    private val changes = mutableStateMapOf<String, Unit>()

    /** The connections whose computers get a project too, once the directory shows it here. */
    private val alsoOn = mutableMapOf<String, List<String>>()

    fun busy(id: String) = id in changes

    var adding by mutableStateOf(false)
        private set

    var editor by mutableStateOf<ProjectEditor?>(null)
        private set

    /** The open page that adds a project. */
    var adder by mutableStateOf<ProjectAdder?>(null)
        private set

    /** Whether the open page is on its way to a project, or asks about the trust of a new one. */
    val addsNow
        get() = adding || adder?.goesOn == true

    var removal by mutableStateOf<RemovalDialog?>(null)
        private set

    private var epoch: String? = null

    fun observe() {
        val snapshot = directory
        val current = snapshot.cursor?.epoch
        if (epoch != current) archiveChanges.clear()
        epoch = current
        editor?.let {
            if (it.epoch != current || snapshot.project(it.id) == null) editor = null
        }
        removal?.let {
            if (it.epoch != current || snapshot.project(it.id) == null) removal = null
            else if (it.counted != null && it.counted != snapshot.sessionsOf(it.id))
                machine.connection?.let { connection -> count(it, connection) }
        }
        adder?.folders?.observe()
        observeTrust()
        bringAdded()
    }

    private fun observeTrust() {
        val view = adder ?: return
        val project = view.trusting ?: return
        when (directory.project(project)?.trust) {
            ProjectTrust.ASK -> Unit
            null -> view.trusting = null
            else -> goTo(project)
        }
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
        if (sheet?.iconDraft != null) {
            if (!sheet.savingIcon) sheet.iconDraft = null
            return true
        }
        when {
            removal != null -> closeRemoval()
            sheet?.rename != null -> {
                sheet.rename = null
                sheet.error = null
            }
            sheet?.alone == true -> return false
            sheet != null -> editor = null
            adder?.goesBack() == true -> Unit
            adder != null -> closeAdder()
            else -> return false
        }
        return true
    }

    /** Goes on adding a project on the computer of [other]. */
    fun addOn(other: MachineProjects) {
        val view = adder
        closeAdder()
        other.add(view?.opensSession ?: true, view?.finder?.text?.text?.toString().orEmpty())
    }

    fun closeAdder() {
        adder?.folders?.close()
        adder = null
    }

    /** Leaves the page that adds a project for [project], chosen for the next session. */
    fun goTo(project: String) {
        val view = adder
        if (view?.taken != null) {
            if (directory.project(project)?.withoutFolder == true)
                return view.finder.refused("Only one session or project can use this folder.")
            closeAdder()
            return view.taken(project)
        }
        if (view?.opensSession == true && directory.project(project)?.archived == true)
            return view.finder.refused(ARCHIVED_DRAFT)
        startsSession = view?.opensSession == true
        closeAdder()
        if (startsSession || machine.newSession.draft.empty) machine.newSession.startIn(project)
    }

    /**
     * Goes to the project [id] that was just added, once the directory lists it. Asks about trust
     * before where its folder holds something to trust.
     */
    suspend fun arrive(connection: Connected, id: String) {
        val view = adder ?: return
        val listed =
            withTimeoutOrNull(LONGEST_WAIT_MS) {
                machine.link.directory.snapshot.first { it.project(id) != null }.project(id)
            }
        if (listed?.trust == ProjectTrust.ASK && PROJECT_PLACES in connection.features) {
            val holds = machine.actions.clones(connection, projectToTrust(id))
            if (view !== adder) return
            if (holds is SessionResult.Success && holds.value) {
                view.trusting = id
                return observeTrust()
            }
        }
        if (view === adder) goTo(id)
    }

    fun open(id: String, epoch: String, alone: Boolean = false) {
        if (directory.cursor?.epoch != epoch || directory.project(id) == null) return
        editor = ProjectEditor(id, epoch, alone)
    }

    /** Leaves the page of a project that was opened from elsewhere, to show the list. */
    fun leaveAlone() {
        if (editor?.alone == true) editor = null
    }

    /** Lets a new session start in the project [id]. */
    fun newSession(id: String) {
        if (directory.project(id)?.archived != false) return
        startsSession = true
        machine.newSession.startHere(id)
    }

    fun openFolder(path: String, epoch: String) {
        val id = directory.projectAt(path) ?: return
        if (adder?.taken != null) goTo(id) else open(id, epoch)
    }

    fun askRemoval(id: String) {
        val connection = machine.connection ?: return
        val epoch = directory.cursor?.epoch ?: return
        if (editor?.id != id || removal != null || busy(id) || directory.project(id) == null) return
        val dialog = RemovalDialog(id, epoch)
        removal = dialog
        count(dialog, connection)
    }

    private fun current(dialog: RemovalDialog) =
        (removal === dialog || dialog.removing) &&
            dialog.epoch == directory.cursor?.epoch &&
            directory.project(dialog.id) != null

    private fun discardRemoval(dialog: RemovalDialog) {
        if (removal === dialog) removal = null
    }

    fun closeRemoval() {
        removal?.takeUnless { it.removing }?.let(::discardRemoval)
    }

    fun count(dialog: RemovalDialog, connection: Connected, remove: Boolean = false): Job? {
        if (dialog.busy || !current(dialog)) return null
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
        if (!current(dialog)) return null
        if (counts is SessionResult.Failure) {
            if (counts.code == "not_found") discardRemoval(dialog)
            return counts
        }
        val fresh = (counts as SessionResult.Success).value
        val previous = dialog.shown
        dialog.shown = fresh
        if (previous != null && previous != fresh) dialog.changed = true
        if (!remove || previous != fresh) return null
        return machine.actions.write(connection) {
            if (current(dialog) && dialog.counted == directory.sessionsOf(dialog.id))
                removeProject(dialog.id, fresh.sessions)
            else null
        }
    }

    /** True once a project was added for a new session, until that shows. */
    var startsSession by mutableStateOf(false)

    /** Opens the page that adds a project. New session follows it with [opensSession]. */
    fun add(
        opensSession: Boolean = true,
        typed: String = "",
        taken: ((String) -> Unit)? = null,
    ) {
        if (adder != null || machine.connection == null || directory.cursor == null) return
        editor = null
        adder = ProjectAdder(machine, opensSession, typed, taken).also { it.folders.observe() }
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

    /** Sets what new sessions of the project start with. Null follows the computer. */
    fun setAgent(id: String, agent: NewSessionAgent?, failed: (String) -> Unit) =
        send(id, setProjectAgent(id, agent), failed)

    fun reviewCommand(
        id: String,
        command: FolderCommand,
        allow: Boolean,
        failed: (String) -> Unit,
    ) = send(id, reviewRepositoryCommand(id, command, allow), failed)

    fun setAgentOverride(id: String, agent: String, enabled: Boolean?, failed: (String) -> Unit) {
        if (machine.connection?.features?.contains(FOLDER_AGENTS) != true) return
        change("$id/$agent", failed) { connection ->
            writeChoice(id, connection, setFolderAgent(id, agent, enabled))
        }
    }

    fun setCommands(
        id: String,
        commands: List<FolderCommand>,
        expected: List<FolderCommand>,
        failed: (String) -> Unit,
        done: () -> Unit,
    ) {
        val features = machine.connection?.features.orEmpty()
        val change =
            setFolderCommands(
                id,
                commands,
                expected,
                COMMAND_PAGES in features,
                WORKTREE_SETUP in features,
                WORKTREE_SETUP_WAIT in features,
                WORKTREE_ARCHIVE_COMMAND in features,
            )
        send(id, change, failed, done)
    }

    fun setMode(id: String, mode: PermissionMode?, failed: (String) -> Unit) =
        send(id, setProjectMode(id, mode), failed)

    fun setAutoPull(id: String, choice: Boolean?, failed: (String) -> Unit) {
        if (GIT_AUTO_PULL !in machine.connection?.features.orEmpty())
            return failed("Update the server to keep the default branch up to date.")
        send(id, setProjectAutoPull(id, choice), failed)
    }

    fun setGitText(id: String, text: ProjectGitText, failed: (String) -> Unit) =
        send(id, setProjectGitText(id, text), failed)

    fun setBrowserAccess(id: String, allowed: Boolean?, failed: (String) -> Unit) {
        if (AGENT_BROWSER_ACCESS !in machine.connection?.features.orEmpty())
            return failed("Update the server to change Agent browser access.")
        send(id, setProjectBrowserAccess(id, allowed), failed)
    }

    fun setTitleInstructions(id: String, text: String, failed: (String) -> Unit) {
        if (SESSION_TITLE_INSTRUCTIONS !in machine.connection?.features.orEmpty())
            return failed("Update the server to set instructions for session titles.")
        send(id, setProjectTitleInstructions(id, text), failed)
    }

    fun setIcon(sheet: ProjectEditor, places: List<StartPlace>, choice: FolderIconChoice) {
        if (sheet !== editor || sheet.savingIcon || places.isEmpty()) return
        val draft = sheet.iconDraft
        if (choice.mark != null && places.any { FOLDER_CUSTOM_ICONS !in it.connection.features }) {
            draft?.failure = "Update each connected computer to save a custom folder icon."
            return
        }
        sheet.savingIcon = true
        sheet.error = null
        sheet.resetIconFailure = null
        draft?.failure = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val failures =
                    places
                        .map { place ->
                            async {
                                val failure =
                                    place.projects.writeIcon(
                                        place.project.id,
                                        place.connection,
                                        choice,
                                    )
                                if (failure == null || places.size == 1) failure
                                else "${place.machine.name} did not change. $failure"
                            }
                        }
                        .awaitAll()
                        .filterNotNull()
                val message = failures.joinToString("\n")
                when {
                    failures.isEmpty() -> sheet.iconDraft = null
                    draft != null -> draft.failure = message
                    else -> sheet.resetIconFailure = message
                }
            } finally {
                sheet.savingIcon = false
            }
        }
    }

    private suspend fun writeIcon(
        id: String,
        connection: Connected,
        choice: FolderIconChoice,
    ): String? {
        if (busy(id)) return "Another change is still being saved. Try again."
        changes[id] = Unit
        try {
            val call = setProjectIcon(id, choice.path, choice.mark)
            return when (val result = writeChoice(id, connection, call)) {
                is SessionResult.Success -> null
                is SessionResult.Failure -> result.projectMessage()
                null -> "The folder is no longer connected. Reconnect and try again."
            }
        } finally {
            changes.remove(id)
        }
    }

    fun setPlace(id: String, worktree: Boolean?, failed: (String) -> Unit, done: () -> Unit) =
        send(id, setWorktreeByDefault(id, worktree), failed, done)

    private fun send(
        id: String,
        call: SessionCall<Unit>,
        failed: (String) -> Unit,
        done: () -> Unit = {},
    ) =
        change(id, failed, done) { connection ->
            writeChoice(id, connection, call)
        }

    private suspend fun writeChoice(id: String, connection: Connected, call: SessionCall<Unit>) =
        machine.actions.write(connection) {
            if (directory.project(id) != null) send(call) else null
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

    /** Adds the folder at [path] while the page that adds a project is closed. */
    fun addHere(path: String, failed: (String) -> Unit) =
        change(path, failed) { machine.actions.changeProject(it, addProject(path)) { true } }

    fun promote(
        session: String,
        name: String,
        parent: String,
        failed: (String) -> Unit,
        done: () -> Unit,
    ) =
        change(session, failed, done) { connection ->
            machine.actions.changeProject(
                connection,
                createProject(name, parent.ifBlank { null }, session),
            ) {
                NO_FOLDER in connection.features
            }
        }

    /** Makes a folder called [typed], or with the next free name that the page shows for it. */
    fun create(connection: Connected, typed: String) {
        val finder = adder?.finder ?: return
        val text = finder.typed
        val place = finder.usual
        val name = finder.freeName(typed) ?: typed
        make(connection, createProject(name)) {
            finder.forgetFreeName()
            if (it.code != ErrorCodes.ALREADY_EXISTS)
                return@make finder.refused(it.projectMessage(), text)
            if (NEW_FOLDER_COMMIT in connection.features) finder.askFreeName(connection, typed)
            val free = finder.freeName(typed)
            val next = if (free == null) "Choose another name." else "Press again to make $free."
            finder.refused("There is already something named $name in $place. $next", text)
        }
    }

    /** Goes on to a new folder that has no first commit. */
    fun goOn(connection: Connected) {
        val view = adder ?: return
        val made = view.withoutCommit ?: return
        if (adding) return
        adding = true
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                arrive(connection, made.project.id)
                view.withoutCommit = null
            } finally {
                adding = false
            }
        }
    }

    /** Adds the folder at [path], and on the computers of the connections [others] too. */
    fun addFound(connection: Connected, path: String, others: List<String>) {
        val finder = adder?.finder ?: return
        make(connection, addProject(path), others) { finder.refused(it.projectMessage()) }
    }

    /** Adds the folder at [path] that the browser of folders shows. */
    fun addShown(connection: Connected, path: String, others: List<String>) {
        val view = adder?.folders ?: return
        val lookup = view.lookup
        val epoch = directory.cursor?.epoch
        fun eligible() = lookup == view.lookup && view.canAdd(connection, directory, path)
        if (adding || !eligible()) return
        view.dismissAddError()
        make(connection, addProject(path), others, ::eligible) {
            if (it.replyLost || lookup == view.lookup && epoch == directory.cursor?.epoch)
                view.refused(path, it)
        }
    }

    private fun make(
        connection: Connected,
        call: SessionCall<AddedProject>,
        others: List<String> = emptyList(),
        eligible: () -> Boolean = { true },
        refused: suspend (SessionResult.Failure) -> Unit,
    ) {
        val view = adder ?: return
        val epoch = directory.cursor?.epoch ?: return
        fun current() =
            view === adder &&
                editor == null &&
                connection === machine.connection &&
                directory.cursor?.epoch == epoch &&
                eligible()
        if (adding || !current()) return
        adding = true
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                when (val result = machine.actions.changeProject(connection, call, ::current)) {
                    is SessionResult.Success -> {
                        val id = result.value.project.id
                        val forSession = view.opensSession || machine.newSession.draft.empty
                        if (view.taken == null && forSession) machine.newSession.startIn(id)
                        alsoOn[id] = others
                        bringAdded()
                        if (view !== adder) return@launch
                        if (result.value.noCommit == null) arrive(connection, id)
                        else view.withoutCommit = result.value
                    }
                    is SessionResult.Failure -> if (view === adder) refused(result)
                    null -> Unit
                }
            } finally {
                adding = false
            }
        }
    }

    private companion object {
        const val LONGEST_WAIT_MS = 5000L
    }
}
