package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

private const val MAX_RUNNING_CLONES = 2

/** Brings one computer the projects it is to get, for as long as it is connected. */
internal class MachineBringing(
    private val machine: MachineSessions,
    val list: ProjectsToBring,
) {
    private class Asked(val connection: Connected, var clone: String? = null) {

        /** Whether that clone was in the list of its computer. It can end and leave the list. */
        var listed = clone != null

        /** Whether the computer already ran as many clones as it can. */
        var waits = false
    }

    /** What was asked for since the app started, by key. It counts for its connection. */
    private val asked = mutableMapOf<String, Asked>()

    init {
        machine.scope.launch { list.all.drop(1).collect { observe() } }
    }

    fun observe() {
        val connection = machine.connection ?: return
        val directory = machine.link.directory.snapshot.value
        if (directory.cursor == null) return
        val here = directory.projects().mapNotNullTo(mutableSetOf()) { it.data.sharedKey }
        for (entry in list.on(machine.machineId)) {
            if (entry.key in here) stop(entry)
            else if (entry.failure == null) goOn(entry, connection)
        }
    }

    private fun goOn(entry: Bringing, connection: Connected) {
        val now =
            asked[entry.key]?.takeIf { it.connection === connection }
                ?: run {
                    val id = entry.clone ?: return ask(entry, connection)
                    if (machine.clones.known == null) return
                    Asked(connection, id).also { asked[entry.key] = it }
                }
        val clones = machine.clones.known.orEmpty()
        val clone = now.clone
        if (clone == null) {
            val running = clones.count { it.state is CloneState.Running }
            if (now.waits && running < MAX_RUNNING_CLONES) ask(entry, connection)
            return
        }
        when (val state = clones.find { it.id == clone }?.state) {
            is CloneState.Running -> now.listed = true
            is CloneState.Failed -> failed(entry, BringFailure(state.message, state.code))
            is CloneState.Done,
            CloneState.Cancelled -> stop(entry)
            null -> if (now.listed) ask(entry, connection)
        }
    }

    private fun ask(entry: Bringing, connection: Connected) {
        val request = Asked(connection)
        val before = machine.clones.known
        asked[entry.key] = request
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val reply =
                if (SHARED_PROJECTS in connection.features)
                    machine.actions.clones(connection, bringProject(entry.way))
                else askEarlier(entry, connection)
            if (asked[entry.key] !== request) return@launch
            when (reply) {
                is SessionResult.Success ->
                    when (val brought = reply.value) {
                        is Brought.There -> stop(entry)
                        is Brought.Cloning -> {
                            request.clone = brought.clone
                            list.cloning(entry, brought.clone)
                            observe()
                        }
                    }
                is SessionResult.Failure ->
                    if (reply.replyLost || connection !== machine.connection) return@launch
                    else if (reply.code == ErrorCodes.TOO_MANY_CLONES) {
                        request.waits = true
                        if (machine.clones.known !== before) observe()
                    } else failed(entry, BringFailure(reply.message, reply.code))
            }
        }
    }

    /** An earlier server cannot look for the project itself, except for clones of GitHub. */
    private suspend fun askEarlier(
        entry: Bringing,
        connection: Connected,
    ): SessionResult<Brought> {
        val url = (entry.way as? BringWay.Address)?.url
        if (url == null || !connection.lists)
            return SessionResult.Failure(
                "The server there needs an update before it can add ${entry.name}."
            )
        val gitHub = (repositoryAddress(url) as? RepositoryAddress.Found)?.gitHub
        if (gitHub != null)
            when (val known = machine.actions.clones(connection, projectRepositories())) {
                is SessionResult.Failure -> return known
                is SessionResult.Success ->
                    known.value[gitHub.key]?.let {
                        return SessionResult.Success(Brought.There(it))
                    }
            }
        return when (
            val begun = machine.actions.clones(connection, cloneRepository(CloneRequest(url)))
        ) {
            is SessionResult.Failure -> begun
            is SessionResult.Success -> SessionResult.Success(Brought.Cloning(begun.value))
        }
    }

    private fun failed(entry: Bringing, failure: BringFailure) {
        asked -= entry.key
        list.failed(entry, failure)
    }

    private fun stop(entry: Bringing) {
        asked -= entry.key
        list.stop(entry)
    }

    /** The clone that runs for [entry]. */
    fun clone(entry: Bringing) =
        machine.clones.known?.find { it.state is CloneState.Running && entry.isBroughtBy(it) }

    fun again(entry: Bringing) {
        dismiss(entry)
        asked -= entry.key
        list.again(entry)
    }

    /** Gives up on it, and on the clone that runs for it. */
    fun giveUp(entry: Bringing) {
        dismiss(entry)
        clone(entry)?.let { machine.clones.cancel(it.id) }
        stop(entry)
    }

    private fun dismiss(entry: Bringing) {
        for (clone in machine.clones.known.orEmpty()) if (
            clone.state is CloneState.Failed && entry.isBroughtBy(clone)
        )
            machine.clones.dismiss(clone.id)
    }
}
