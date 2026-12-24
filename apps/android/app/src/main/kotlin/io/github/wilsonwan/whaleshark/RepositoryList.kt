package io.github.wilsonwan.whaleshark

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

    /** What the computer already told about [repository]. */
    fun known(repository: RepositoryName) =
        (listed?.repositories.orEmpty() + found?.second?.repositories.orEmpty()).find {
            it.repository.key == repository.key
        }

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

/** Whether the computer lists repositories and chooses the folder of a clone. */
internal val Connected.lists
    get() = GITHUB_REPOSITORIES in features
