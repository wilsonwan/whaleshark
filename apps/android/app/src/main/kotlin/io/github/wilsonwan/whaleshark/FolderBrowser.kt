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

    var addError by mutableStateOf<String?>(null)
    var parent by mutableStateOf<String?>(null)
        private set

    var home by mutableStateOf<String?>(null)
        private set

    private val currentEpoch
        get() = machine.link.directory.snapshot.value.cursor?.epoch

    fun observe() {
        val connection = machine.connection
        if (connection === source && epoch == currentEpoch) return
        close()
        if (epoch != currentEpoch) {
            duplicate = null
            addError = null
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
        addError = null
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
                val result = machine.actions.folders(connection, path, showHidden)
                if (ticket != lookup || connection !== machine.connection || epoch != currentEpoch)
                    return@launch
                loading = false
                when (result) {
                    is SessionResult.Failure -> error = result.message
                    is SessionResult.Success -> {
                        val row = result.value
                        listed = row
                        parent = row.parent?.takeIf(::validClientPath)
                        home = row.home.takeIf(::validClientPath)
                        requested = row.path.takeIf(::validClientPath) ?: path
                        if (!edited) field = Draft(row.path)
                    }
                }
            }
    }

    fun refused(path: String, failure: SessionResult.Failure) {
        addError = failure.projectMessage()
        if (failure.code == ErrorCodes.ALREADY_ADDED) {
            duplicate = path
            if (machine.link.directory.snapshot.value.projectAt(path) == null) request(path)
        }
    }

    fun alreadyAdded(row: FolderListing, directory: DirectorySnapshot) =
        row.project != null || row.path == duplicate || directory.projectAt(row.path) != null

    fun canAdd(connection: Connected, directory: DirectorySnapshot, path: String): Boolean {
        val row = listing(connection, directory) ?: return false
        return path == row.path &&
            path == field.text &&
            fieldError == null &&
            validClientPath(path) &&
            !alreadyAdded(row, directory)
    }
}
