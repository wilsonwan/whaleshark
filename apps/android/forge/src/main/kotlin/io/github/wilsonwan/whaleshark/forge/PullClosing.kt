package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ChangedPull
import io.github.wilsonwan.whaleshark.protocol.ForgeDestination
import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.protocol.RepositoryName
import io.github.wilsonwan.whaleshark.protocol.pullState
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The most pull requests that are closed in one go. */
const val MOST_AT_ONCE = 50

/** A pull request, and the project and login it is closed through. */
data class PullToClose(
    val link: MachineLink,
    val actions: SessionActions,
    val work: ForgeWork,
    val project: String,
    val repository: ForgeRepository,
    val number: Int,
    val title: String,
    /** Null while nobody is signed in on its computer. */
    val login: String?,
    /** The projects whose lists show its repository. */
    val shownBy: Set<String> = setOf(project),
) {
    /** The same for every project that shows this pull request. */
    val key = pullKey(RepositoryName(repository.owner, repository.name), number)

    val destination
        get() = login?.let { ForgeDestination(project, repository, it) }?.takeIf { it.valid }
}

fun pullKey(repository: RepositoryName, number: Int) = "${repository.key}#$number"

/** A pull request that a run did not close, or of which it is not known. */
data class NotClosed(
    val pull: PullToClose,
    val how: How,
    val reason: String,
    /** Whether it makes sense to try it again. */
    val again: Boolean = true,
) {
    enum class How {
        REFUSED,
        /** No answer came, so it may be closed. */
        UNKNOWN,
        UNTRIED,
    }
}

/**
 * Closes several pull requests, one after the other. It outlives the page that starts it, and does
 * one run at a time.
 */
class PullClosing(private val scope: CoroutineScope) {
    /** [at] counts from 1 and is the one being closed now. */
    data class Running(val at: Int, val total: Int, val stopping: Boolean = false)

    /** How one run ended. */
    data class Ended(val id: Int, val closed: Int, val left: List<NotClosed>)

    /** [ended] has the runs that were not dismissed, the oldest first. */
    data class State(val running: Running? = null, val ended: List<Ended> = emptyList())

    private val mutable = MutableStateFlow(State())
    val state = mutable.asStateFlow()
    private val over = mutableMapOf<String, Long>()
    private var runs = 0

    /**
     * Whether GitHub already answered that the pull request with this [key] is closed or merged,
     * though a list read since may still call it open.
     */
    fun isOver(key: String, updatedAt: Long) = over[key]?.let { updatedAt <= it } == true

    fun stop() = mutable.update { it.copy(running = it.running?.copy(stopping = true)) }

    fun dismiss(id: Int) = mutable.update { state ->
        state.copy(ended = state.ended.filter { it.id != id })
    }

    /** Closes those of [pulls] that have a login. Does nothing while another run is under way. */
    fun start(pulls: List<PullToClose>) {
        val sent = pulls.filter { it.destination != null }
        if (state.value.running != null || sent.isEmpty()) return
        val keys = sent.map { it.key }.toSet()
        mutable.update { state ->
            State(Running(1, sent.size), state.ended.mapNotNull { it.without(keys) })
        }
        val connections = sent.associate { it.link to it.link.state.value as? Connected }
        scope.launch { run(sent, connections) }
    }

    private suspend fun run(pulls: List<PullToClose>, connections: Map<MachineLink, Connected?>) {
        val halted = mutableMapOf<MachineLink, String>()
        val left = mutableListOf<NotClosed>()
        val changed = mutableListOf<PullToClose>()
        for ((index, pull) in pulls.withIndex()) {
            val link = pull.link
            val connection = connections[link]
            if (connection == null || link.state.value !== connection)
                halted[link] = halted[link] ?: CONNECTION_LOST
            val stopped = state.value.running?.stopping == true
            val reason = if (stopped) STOPPED else halted[link]
            if (reason != null || connection == null) {
                left += NotClosed(pull, NotClosed.How.UNTRIED, reason ?: CONNECTION_LOST)
                continue
            }
            mutable.update { it.copy(running = it.running?.copy(at = index + 1)) }
            val result =
                pull.actions.write(connection) {
                    forgeWrite(checkNotNull(pull.destination).pullState(pull.number, closed = true))
                }
            when (result) {
                is SessionResult.Success -> {
                    left += listOfNotNull(pull.notClosed(result.value))
                    changed += pull
                }
                is Failure -> {
                    val lost = result.uncertain
                    val said = result.message.withoutAdvice()
                    val unsent = !lost && result.code == null && link.state.value !== connection
                    left +=
                        if (unsent) NotClosed(pull, NotClosed.How.UNTRIED, CONNECTION_LOST)
                        else if (lost) NotClosed(pull, NotClosed.How.UNKNOWN, said, again = false)
                        else NotClosed(pull, NotClosed.How.REFUSED, said)
                    val halts = result.code in wholeComputer || gitHubAway.any(said::startsWith)
                    if (halts) halted[link] = said
                    if (result.code == "forge_rate_limited") pull.work.coolDown(link, scope)
                    if (lost || !halts && !unsent) changed += pull
                }
                null -> left += NotClosed(pull, NotClosed.How.UNTRIED, CONNECTION_LOST)
            }
        }
        val end = Ended(++runs, pulls.size - left.size, left)
        mutable.update { State(ended = it.ended + end) }
        readAgain(changed)
    }

    private fun PullToClose.notClosed(answer: ChangedPull): NotClosed? {
        val (state, updatedAt) = answer.pullRequest.run { state to updatedAt }
        if (state == "closed" || state == "merged") over[key] = updatedAt
        return when (state) {
            "closed" -> null
            "merged" ->
                NotClosed(this, NotClosed.How.REFUSED, "It is already merged.", again = false)
            else -> NotClosed(this, NotClosed.How.REFUSED, "GitHub still says that it is $state.")
        }
    }

    /** Makes the lists and pages that show any of [pulls] read again, once for each repository. */
    private fun readAgain(pulls: List<PullToClose>) {
        pulls
            .flatMap { pull -> pull.shownBy.map { pull.work to it } }
            .distinct()
            .forEach { (work, project) -> work.wrote(project) }
        for ((place, own) in pulls.groupBy { Triple(it.work, it.link, it.repository) }) {
            val (work, link, repository) = place
            work.changed(link, repository)
            val items = own.map { it.number.toString() }.toSet()
            for (store in work.stores.toList()) {
                val view = store.state.value
                if (
                    store.link === link &&
                        view.repository == repository &&
                        view.tab == ForgeTab.PULLS &&
                        view.item in items
                )
                    store.refresh()
            }
        }
    }

    private companion object {
        const val CONNECTION_LOST = "The connection to the computer was lost."
        const val STOPPED = "You stopped before its turn."
        const val UNCERTAIN = "The change may have happened."

        /** The failures after which nothing more can be done on the same computer. */
        val wholeComputer =
            setOf("forge_rate_limited", "forge_signed_out", "forge_unavailable", "unknown_method")

        /**
         * What the server says when it cannot reach GitHub or GitHub is down. No code stands for
         * this. The last is from `gh` itself, when the computer cannot look up the address of
         * GitHub.
         */
        val gitHubAway =
            listOf(
                "The computer with the server cannot reach GitHub: ",
                "GitHub has a problem of its own ",
                "check your internet connection or ",
            )

        val Failure.uncertain
            get() = replyLost || message.startsWith(UNCERTAIN)

        fun String.withoutAdvice() =
            if (startsWith(UNCERTAIN))
                removePrefix(UNCERTAIN).trim().removePrefix("Load the item again.").trim().ifEmpty {
                    this
                }
            else this

        /** What it said about [keys] no longer counts once they are tried again. */
        fun Ended.without(keys: Set<String>): Ended? {
            val rest = left.filter { it.pull.key !in keys }
            return copy(left = rest).takeIf { rest.isNotEmpty() }
        }
    }
}
