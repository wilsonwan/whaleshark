package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

/** The repositories of the GitHub account of one computer, and which of them are projects there. */
internal class RepositoryList(private val machine: MachineSessions) {
    private var source: Connected? = null
    private var reading = 0

    private var listed by mutableStateOf<RepositoryPage?>(null)
    private var found by mutableStateOf<Pair<String, RepositoryPage>?>(null)
    private var projects by mutableStateOf<Map<String, String>>(emptyMap())

    /** Why there is no list. */
    var refusal by mutableStateOf<SessionResult.Failure?>(null)
        private set

    /** Why a search or more of the list did not come. */
    var problem by mutableStateOf<String?>(null)
        private set

    var adding by mutableStateOf(false)
        private set

    val loading
        get() = listed == null && refusal == null

    val more
        get() = listed?.next != null

    fun read(connection: Connected, refresh: Boolean = false) {
        if (connection === source && !refresh) return
        source = connection
        val own = ++reading
        listed = null
        found = null
        refusal = null
        problem = null
        adding = false
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val reply = ask(connection, listRepositories(refresh = refresh.takeIf { it }))
            if (own != reading) return@launch
            when (reply) {
                is SessionResult.Success -> listed = reply.value
                is SessionResult.Failure -> refusal = reply
            }
        }
    }

    fun readProjects(connection: Connected) {
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val reply = machine.actions.clones(connection, projectRepositories())
            if (reply is SessionResult.Success) projects = reply.value
        }
    }

    fun projectOf(repository: RepositoryName, directory: DirectorySnapshot) =
        projects[repository.key]?.takeIf { directory.project(it) != null }

    /** Whether the computer has to be asked for what matches [query]. */
    fun asks(query: String) = query.isNotEmpty() && more && found?.first != query

    fun forgetProblem() {
        problem = null
    }

    suspend fun search(query: String) {
        val connection = source ?: return
        val own = reading
        val reply = ask(connection, listRepositories(query = query))
        if (own != reading) return
        when (reply) {
            is SessionResult.Success -> found = query to reply.value
            is SessionResult.Failure -> problem = reply.message
        }
    }

    fun readMore() {
        val connection = source ?: return
        val before = listed ?: return
        val next = before.next ?: return
        if (adding) return
        val own = reading
        adding = true
        problem = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val reply = ask(connection, listRepositories(cursor = next))
            if (own != reading) return@launch
            adding = false
            when (reply) {
                is SessionResult.Success ->
                    listed =
                        reply.value.copy(
                            repositories =
                                (before.repositories + reply.value.repositories).distinctBy {
                                    it.repository.key
                                }
                        )
                is SessionResult.Failure -> problem = reply.message
            }
        }
    }

    /** What is known to match [query], until the computer answered with all of it. */
    fun matching(query: String): RepositoryPage {
        val all = listed ?: return RepositoryPage(emptyList(), null, true)
        found
            ?.takeIf { it.first == query && all.next != null }
            ?.let {
                return it.second
            }
        if (query.isEmpty()) return all.copy(complete = true)
        val words = query.lowercase().split(spaces)
        return RepositoryPage(
            all.repositories.filter { one ->
                val text = "${one.repository.key} ${one.description.lowercase()}"
                words.all { it in text }
            },
            null,
            true,
        )
    }

    private suspend fun ask(connection: Connected, call: SessionCall<RepositoryPage>) =
        machine.actions.forge(connection, call) { connection === source }

    private companion object {
        val spaces = Regex("\\s+")
    }
}

/** What a person chose to clone, and where. */
internal class RepositoryForm(private val machine: MachineSessions) {
    enum class Part {
        ADDRESS,
        NAME,
        PLACE,
        ALL,
    }

    val list = RepositoryList(machine)
    val text = TextFieldState()

    var name by mutableStateOf("")
        private set

    var parent by mutableStateOf<String?>(null)
        private set

    var showsWhere by mutableStateOf(false)

    /** Open while the person chooses the folder that the clone goes into. */
    var choosing by mutableStateOf<FolderBrowser?>(null)
        private set

    var starting by mutableStateOf(false)
        private set

    /** The clone that this page shows. */
    var following by mutableStateOf<String?>(null)
        private set

    private var problem by mutableStateOf<Pair<Part, String>?>(null)

    fun problem(part: Part) = problem?.takeIf { it.first == part }?.second

    fun forgetProblem() {
        problem = null
    }

    fun rename(value: String) {
        name = value.take(MAX_NAME_INPUT)
        problem = null
    }

    fun choosePlace() {
        choosing = FolderBrowser(machine).also { it.observe() }
    }

    fun leavePlace(chosen: String? = null) {
        choosing?.close()
        choosing = null
        if (chosen == null) return
        parent = chosen
        problem = null
    }

    fun observe() {
        choosing?.observe()
    }

    fun follow(clone: String?) {
        following = clone
    }

    /** Where it goes when the person says nothing, or null while that is not known. */
    fun place(connection: Connected?, home: String?) =
        parent ?: if (connection?.lists == true) NEW_PROJECTS_FOLDER else home

    /**
     * [folder] is what the repository's folder is usually called, and [others] are the connections
     * whose computers get the repository too.
     */
    fun clone(
        connection: Connected,
        url: String,
        folder: String,
        home: String?,
        others: List<String> = emptyList(),
    ) {
        if (starting || following != null) return
        val typed = name.trim().ifEmpty { null }
        val chosen = if (connection.lists) typed else typed ?: folder
        val place = if (connection.lists) parent else parent ?: home
        if (chosen != null && folderName(chosen) == null) {
            showsWhere = true
            problem = Part.NAME to "Choose another name for the folder."
            return
        }
        if (place == null && !connection.lists) {
            showsWhere = true
            problem = Part.PLACE to "Choose the folder it goes into."
            return
        }
        starting = true
        problem = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                when (
                    val reply = machine.clones.begin(connection, CloneRequest(url, place, chosen))
                ) {
                    is SessionResult.Success -> {
                        following = reply.value
                        machine.bringing.list.bring(others, folder, BringWay.Address(url))
                    }
                    is SessionResult.Failure -> refused(reply)
                }
            } finally {
                starting = false
            }
        }
    }

    private fun refused(failure: SessionResult.Failure) {
        val part =
            when (failure.code) {
                "invalid_url" -> Part.ADDRESS
                ErrorCodes.ALREADY_EXISTS -> Part.NAME
                "not_found",
                "not_a_folder",
                "permission_denied",
                "not_allowed" -> Part.PLACE
                else -> Part.ALL
            }
        if (part == Part.NAME || part == Part.PLACE) showsWhere = true
        problem = part to failure.projectMessage()
    }

    private companion object {
        const val MAX_NAME_INPUT = 255
    }
}

/** Whether the computer lists repositories and chooses the folder of a clone. */
internal val Connected.lists
    get() = GITHUB_REPOSITORIES in features
