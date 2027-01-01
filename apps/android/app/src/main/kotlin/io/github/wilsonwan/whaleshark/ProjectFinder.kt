package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the computer says about a repository that was typed. */
internal sealed interface Lookup {
    data class Found(val repository: ListedRepository) : Lookup

    /** [missing] when GitHub shows no such repository, and else it could not be asked. */
    data class Failed(val missing: Boolean, val message: String) : Lookup
}

/** The folder whose list helps while a path is typed, and the start of a name in it. */
internal data class TypedPlace(val folder: String, val start: String?)

/** Null for a text that is neither an absolute path nor one that starts with `~/`. */
internal fun typedPlace(text: String): TypedPlace? {
    if (!validClientPath(text)) return null
    if (text == "~" || text.endsWith('/')) return TypedPlace(text, null)
    return TypedPlace(text.substringBeforeLast('/').ifEmpty { "/" }, text.substringAfterLast('/'))
}

/** A folder of the computer as a row shows it. */
internal data class FoundFolder(
    val path: String,
    val name: String,
    /** The path with `~` for the home folder. */
    val shown: String,
    val used: Long? = null,
    val pinRank: Int = Int.MAX_VALUE,
)

internal fun foundFolder(path: String, home: String?, used: Long? = null) =
    FoundFolder(
        path,
        path.substringAfterLast('/').ifEmpty { path },
        if (home != null && "$path/".startsWith("$home/")) "~${path.removePrefix(home)}" else path,
        used,
    )

/** The folders that hold every word of [typed], those with them in their name first. */
internal fun List<FoundFolder>.matching(typed: String): List<FoundFolder> {
    val words = typed.split(' ').filter(String::isNotEmpty)
    fun String.holds() = words.all { contains(it, ignoreCase = true) }
    val (named, others) = partition { it.name.holds() }
    return named + others.filter { it.shown.holds() }
}

/** What a person typed to add a project, and what the computer knows about it. */
internal class ProjectFinder(
    private val machine: MachineSessions,
    /** Whether a clone becomes the folder of the next session. */
    private val forSession: Boolean = true,
) {
    val list = RepositoryList(machine)
    val text = TextFieldState()

    var places by mutableStateOf<ProjectPlaces?>(null)
        private set

    /** The folder that new folders and clones go into. */
    val usual
        get() = places?.usual ?: NEW_PROJECTS_FOLDER

    var placesProblem by mutableStateOf<String?>(null)
        private set

    private var lookups by mutableStateOf<Map<String, Lookup>>(emptyMap())
    private var listing by mutableStateOf<Pair<TypedPlace, SessionResult<FolderListing>>?>(null)
    private var problem by mutableStateOf<Pair<String, String>?>(null)

    var starting by mutableStateOf(false)
        private set

    /** The clone that this page shows. */
    var following by mutableStateOf<String?>(null)
        private set

    val typed
        get() = withoutCloneCommand(text.text.toString())

    /** Why what was asked for with [typed] did not work. */
    fun problem(typed: String) = problem?.takeIf { it.first == typed }?.second

    fun refused(message: String, text: String = typed) {
        problem = text to message
    }

    private data class FreeName(val typed: String, val place: String, val name: String?)

    private var freeName by mutableStateOf<FreeName?>(null)

    /** Whether the computer has answered which name is free for [name] in the usual place. */
    fun askedFor(name: String) = freeName?.let { it.typed == name && it.place == usual } == true

    /** The name that nothing has there yet, or null while the computer has given none. */
    fun freeName(name: String) = freeName?.takeIf { askedFor(name) }?.name

    suspend fun askFreeName(connection: Connected, name: String) {
        val place = usual
        val reply = machine.actions.clones(connection, freeFolderName(name))
        freeName = FreeName(name, place, (reply as? SessionResult.Success)?.value)
    }

    fun forgetFreeName() {
        freeName = null
    }

    fun follow(clone: String?) {
        following = clone
    }

    /** Asks again until the computer has looked everywhere. */
    suspend fun readPlaces(connection: Connected) {
        while (true) {
            when (val reply = machine.actions.clones(connection, projectPlaces())) {
                is SessionResult.Success -> {
                    places = reply.value
                    placesProblem = null
                    if (reply.value.complete) return
                }
                is SessionResult.Failure -> {
                    placesProblem = reply.message.takeIf { places == null }
                    return
                }
            }
            delay(ASK_AGAIN_MS)
        }
    }

    /** Null where nobody has asked about [repository] yet. */
    fun lookup(repository: RepositoryName) =
        list.known(repository)?.let(Lookup::Found) ?: lookups[repository.key]

    suspend fun look(connection: Connected, repository: RepositoryName) {
        val reply = machine.actions.forge(connection, gitHubRepository(repository)) { true }
        lookups =
            lookups +
                (repository.key to
                    when (reply) {
                        is SessionResult.Success -> Lookup.Found(reply.value)
                        is SessionResult.Failure ->
                            Lookup.Failed(reply.code == "not_found", reply.message)
                    })
    }

    /** Asks again about what GitHub did not show, as after a sign-in. */
    fun forgetFailedLookups() {
        lookups = lookups.filterValues { it is Lookup.Found }
    }

    fun listing(place: TypedPlace) = listing?.takeIf {
        it.first.folder == place.folder && it.first.hidden == place.hidden
    }

    suspend fun readFolder(connection: Connected, place: TypedPlace) {
        listing = place to machine.actions.folders(connection, place.folder, place.hidden)
    }

    /** [others] are the connections whose computers get the repository too. */
    fun clone(
        connection: Connected,
        address: RepositoryAddress.Found,
        home: String?,
        others: List<String>,
    ) {
        if (starting || following != null) return
        val request =
            if (connection.lists) CloneRequest(address.url, null, null)
            else if (home == null) return
            else if (folderName(address.folder) == null)
                return refused("This address does not say what the folder is called.")
            else CloneRequest(address.url, home, address.folder)
        starting = true
        problem = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val adder = machine.projects.adder
                val writing =
                    forSession &&
                        adder != null &&
                        adder.finder === this@ProjectFinder &&
                        adder.opensSession
                when (
                    val reply = machine.clones.begin(connection, request, forSession && !writing)
                ) {
                    is SessionResult.Success -> {
                        if (writing && machine.projects.adder === adder) {
                            machine.clones.write(reply.value, address.folder)
                            machine.projects.closeAdder()
                            machine.clones.openDraft = true
                        } else following = reply.value
                        machine.bringing.list.bring(
                            others,
                            address.folder,
                            BringWay.Address(address.url),
                        )
                    }
                    is SessionResult.Failure -> refused(reply.projectMessage())
                }
            } finally {
                starting = false
            }
        }
    }

    private companion object {
        const val ASK_AGAIN_MS = 1500L
    }
}

internal val TypedPlace.hidden
    get() = start?.startsWith('.') == true
