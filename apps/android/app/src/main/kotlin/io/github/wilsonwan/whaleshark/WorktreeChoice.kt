package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.Bases
import io.github.wilsonwan.whaleshark.protocol.Checkout
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.same
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal val Bases.needsFirstCommit
    get() = current.commit == null && local.isEmpty() && remote.isEmpty() && default == Base.Current

/** Where a session works: in the project's folder, or in a new worktree from a base. */
internal interface PlaceChoice {
    val machine: MachineSessions
    val bases: Bases?
    val failure: SessionResult.Failure?
    /** Whether the project's answer was read. */
    val known: Boolean
    val worktree: Boolean

    /** What the worktree starts from, or null in the project's folder. */
    val base: Base?

    fun choose(worktree: Boolean)

    fun choose(base: Base)

    fun retry()
}

/** The place of a new session. */
internal class WorktreeChoice(override val machine: MachineSessions) : PlaceChoice {
    private data class Source(
        val connection: Connected,
        val project: String,
        val fromFile: Boolean?,
    )

    private fun fromFile(project: String) =
        machine.link.directory.snapshot.value
            .project(project)
            ?.repositoryDefaults
            ?.worktreeByDefault

    private var source: Source? = null
    private var read by mutableStateOf<SessionResult<Bases>?>(null)
    private var chosen by mutableStateOf<Boolean?>(null)
    private var proposal by mutableStateOf<Base.Remote?>(null)
    private var chosenBeforeProposal: Boolean? = null

    fun propose(base: Base.Remote?) {
        if (proposal == base) return
        if (proposal == null) chosenBeforeProposal = chosen
        proposal = base
        chosen = if (base == null) chosenBeforeProposal else true
        if (base != null) {
            picked = null
            fetch = machine.fetchFirst()
        }
    }

    private var picked by mutableStateOf<Base?>(null)
    private var fetch by mutableStateOf(machine.fetchFirst())

    fun setFetchFirst(value: Boolean) {
        fetch = value
    }

    override val bases
        get() = (read as? SessionResult.Success)?.value

    override val failure
        get() = read as? SessionResult.Failure

    override val known
        get() = read != null

    var comparing by mutableStateOf(false)
    override val worktree
        get() = comparing || (chosen ?: bases?.worktreeByDefault ?: false)

    override val base: Base?
        get() {
            val bases = bases?.takeIf { worktree } ?: return null
            val base =
                (picked ?: proposal)?.takeIf { it == proposal || bases.offers(it) } ?: bases.default
            return if (base is Base.Remote) base.copy(fetch = fetch) else base
        }

    val ready: Boolean
        get() {
            if (!worktree) return known
            val selected = base ?: return false
            return (selected is Base.Remote && proposal?.same(selected) == true) ||
                bases?.offers(selected) == true
        }

    /** Reads what the project offers when the connection or the project changed. */
    fun observe(connection: Connected?, project: String?) {
        val now = source
        if (
            connection != null &&
                project != null &&
                (now?.connection !== connection ||
                    now.project != project ||
                    now.fromFile != fromFile(project))
        )
            load(connection, project)
    }

    /** Reads what the project offers now. The list read before stays until the answer. */
    fun load(connection: Connected, project: String) {
        if (source?.project != project) {
            read = null
            chosen = null
            picked = null
            proposal = null
        }
        fetch = machine.fetchFirst()
        val asked = Source(connection, project, fromFile(project))
        source = asked
        machine.scope.launch {
            val result = machine.actions.bases(connection, project)
            if (source === asked && (result is SessionResult.Success || !result.lost()))
                read = result
        }
    }

    override fun retry() {
        val asked = source ?: return
        read = null
        load(asked.connection, asked.project)
    }

    override fun choose(worktree: Boolean) {
        if (comparing) return
        if (proposal != null) chosenBeforeProposal = worktree
        chosen = worktree
        fetch = machine.fetchFirst()
    }

    override fun choose(base: Base) {
        choose(worktree = true)
        picked = base
    }

    /** Takes the remote branch as it was last fetched. */
    fun skipFetch() {
        fetch = false
    }
}

private fun SessionResult<*>.lost() = this is SessionResult.Failure && replyLost

internal fun Base.label(current: Checkout) =
    when (this) {
        is Base.Local -> branch
        is Base.Remote -> "$remote/$branch"
        Base.Current -> current.branch ?: current.commit?.let { "No branch · $it" } ?: "Current"
    }

internal fun Base.sameAs(other: Base, current: Checkout) =
    when {
        this is Base.Remote && other is Base.Remote -> same(other)
        else -> checkedOut(current) == other.checkedOut(current)
    }

/** The checked-out commit is the same start as the branch that is checked out. */
private fun Base.checkedOut(current: Checkout) =
    current.branch?.takeIf { this == Base.Current }?.let { Base.Local(it) } ?: this

internal fun SessionResult.Failure.worktreeProblem() =
    when (code) {
        ErrorCodes.NOT_A_REPOSITORY ->
            "This folder does not use Git, which a new worktree needs. Sessions work in the folder itself."
        ErrorCodes.UNKNOWN_METHOD -> "The server is too old for worktrees."
        else -> displayMessage()
    }
