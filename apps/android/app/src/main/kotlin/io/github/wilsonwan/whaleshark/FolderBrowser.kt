package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal class FolderBrowser(private val machine: MachineSessions) {
    private var source by mutableStateOf<Connected?>(null)
    private var epoch by mutableStateOf<String?>(null)
    private var wait: Job? = null
    private var requested: String? = null
    private var listed by mutableStateOf<FolderListing?>(null)
    var duplicate by mutableStateOf<String?>(null)
        private set

    private var edited = false
    var lookup by mutableIntStateOf(0)
        private set

    var field by mutableStateOf(Draft())
        private set

    var hidden by mutableStateOf(false)
        private set

    var loading by mutableStateOf(false)
        private set

    var error by mutableStateOf<String?>(null)
        private set

    private data class FailedAdd(
        val path: String,
        val message: String,
        val uncertain: Boolean,
        val cursor: Cursor?,
    )

    private var failedAdd by mutableStateOf<FailedAdd?>(null)

    /** Whether the person chose to make a folder, or null until they chose. */
    private var chosenNew by mutableStateOf<Boolean?>(null)
    private var codeAtHome by mutableStateOf(false)

    var newName by mutableStateOf(Draft())
        private set

    var newError by mutableStateOf<String?>(null)
        private set

    /** Makes a folder rather than choosing one: at first when there is no project to be seen. */
    fun makesNew(connection: Connected?, directory: DirectorySnapshot) =
        connection != null &&
            NEW_FOLDER in connection.features &&
            (chosenNew ?: (directory.projects().isEmpty() && !codeAtHome))

    fun chooseNew(value: Boolean) {
        chosenNew = value
    }

    fun nameFolder(text: String) {
        newName = newName.edit(text, MAX_RENAME_INPUT)
        newError = null
        chosenNew = true
    }

    val newNameError
        get() =
            newName.warning("Names", MAX_RENAME_INPUT)
                ?: newError
                ?: if (newName.text.isNotBlank() && folderName(newName.text) == null)
                    "Choose another name. It cannot contain a slash or start with a dash, and it cannot be very long."
                else null

    fun refusedNew(name: String, failure: SessionResult.Failure) {
        newError =
            if (failure.code == ErrorCodes.ALREADY_EXISTS)
                "There is already something named ${name.marked()} in $NEW_PROJECTS_FOLDER. Choose another name."
            else failure.projectMessage()
    }

    val addError
        get() = failedAdd?.message

    val uncertain
        get() = failedAdd?.uncertain == true

    fun dismissAddError() {
        failedAdd = null
    }

    var parent by mutableStateOf<String?>(null)
        private set

    var home by mutableStateOf<String?>(null)
        private set

    private val directory
        get() = machine.link.directory.snapshot.value

    private val currentEpoch
        get() = directory.cursor?.epoch

    fun observe() {
        val snapshot = directory
        failedAdd?.let {
            if (it.uncertain && it.cursor != snapshot.cursor && snapshot.projectAt(it.path) != null)
                dismissAddError()
        }
        val connection = machine.connection
        if (connection === source && epoch == currentEpoch) return
        close()
        if (epoch != currentEpoch) {
            duplicate = null
            if (!uncertain) dismissAddError()
        }
        parent = null
        home = null
        source = connection
        epoch = currentEpoch
        if (connection != null && epoch != null) request(requested)
    }

    fun close() {
        lookup++
        wait?.cancel()
        wait = null
        listed = null
        loading = false
        source = null
    }

    fun listing(connection: Connected?, directory: DirectorySnapshot) = listed?.takeIf {
        connection != null && connection === source && epoch == directory.cursor?.epoch
    }

    fun edit(text: String) {
        field = field.edit(text, ProtocolLimits.MAX_PATH_LENGTH)
        edited = true
    }

    val fieldError
        get() =
            field.warning("Paths", ProtocolLimits.MAX_PATH_LENGTH)
                ?: if (field.text.isNotEmpty() && !validClientPath(field.text))
                    "Enter an absolute path, ~ or ~/ followed by a path, without NUL."
                else null

    fun go() {
        if (fieldError == null && field.text.isNotEmpty()) navigate(field.text)
    }

    fun navigate(path: String) {
        if (!validClientPath(path)) return
        edited = false
        if (!uncertain) dismissAddError()
        duplicate = null
        request(path)
    }

    fun showHidden(value: Boolean) {
        hidden = value
        request(requested)
    }

    fun retry() = request(requested)

    private fun request(path: String?) {
        val connection = source ?: return
        if (connection !== machine.connection || epoch != currentEpoch) return
        wait?.cancel()
        val ticket = ++lookup
        val showHidden = hidden
        requested = path
        listed = null
        error = null
        loading = true
        wait =
            machine.scope.launch {
                receive(ticket, connection, machine.actions.folders(connection, path, showHidden))
            }
    }

    fun receive(ticket: Int, connection: Connected, result: SessionResult<FolderListing>) {
        if (ticket != lookup || connection !== machine.connection || epoch != currentEpoch) return
        loading = false
        when (result) {
            is SessionResult.Failure -> error = result.message
            is SessionResult.Success -> {
                val row = result.value
                if (duplicate != null && row.path != duplicate) return
                listed = row
                if (row.path == row.home)
                    codeAtHome = row.entries.any { it.git || it.project != null }
                parent = row.parent?.takeIf(::validClientPath)
                home = row.home.takeIf(::validClientPath)
                if (validClientPath(row.path)) requested = row.path
                if (!edited) field = Draft(row.path)
            }
        }
    }

    fun refused(path: String, failure: SessionResult.Failure) {
        failedAdd = FailedAdd(path, failure.projectMessage(), failure.replyLost, directory.cursor)
        if (failure.code == ErrorCodes.ALREADY_ADDED) {
            duplicate = path
            if (directory.projectAt(path) == null) request(path)
        }
    }

    fun alreadyAdded(row: FolderListing, directory: DirectorySnapshot) =
        row.project != null || row.path == duplicate || directory.projectAt(row.path) != null

    fun canAdd(connection: Connected, directory: DirectorySnapshot, path: String): Boolean {
        val row = listing(connection, directory) ?: return false
        return !uncertain &&
            path == row.path &&
            path == field.text &&
            fieldError == null &&
            validClientPath(path) &&
            !alreadyAdded(row, directory)
    }
}
