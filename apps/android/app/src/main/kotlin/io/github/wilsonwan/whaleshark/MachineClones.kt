package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * The clones on one computer. They go on there while the phone is away, and a computer that lists
 * repositories is asked about them on each connection.
 */
internal class MachineClones(
    private val machine: MachineSessions,
    private val projects: ProjectsToBring,
) {
    var incoming by mutableStateOf<IncomingClone?>(null)
        private set

    var openDraft by mutableStateOf(false)
    var startedHere by mutableStateOf(false)

    fun write(id: String, name: String, previous: String? = null) {
        started -= id
        apart -= id
        if (machine.newSession.reserved) return
        val draft = IncomingClone(machine, id, name, previous)
        incoming = draft
        machine.newSession.forClone()
        find(id)?.let(draft::receive)
        draft.observe()
    }

    fun arrived(draft: IncomingClone, project: String) {
        if (incoming !== draft) return
        incoming = null
        machine.newSession.chooseProject(project, keepAgent = draft.waiting != null)
    }

    fun leaveDraft() {
        incoming = null
        openDraft = false
    }

    private var source: Connected? = null
    private var listening: Job? = null

    /** Null until the computer told, and again once the connection is lost. */
    var known by mutableStateOf<List<Clone>?>(null)
        private set

    private var last by mutableStateOf<List<Clone>>(emptyList())

    /** Those that ran while the app was open. A failure among them is news. */
    private var seen by mutableStateOf<Set<String>>(emptySet())
    private var pending by mutableStateOf<Set<String>>(emptySet())
    private val restored =
        machine.scope.launch {
            pending = projects.pendingClones(machine.machineId)
            if (pending.isNotEmpty()) source?.let(::follow)
        }

    private fun keep(ids: Set<String>) {
        if (pending == ids) return
        pending = ids
        projects.keepClones(machine.machineId, ids)
    }

    /** Those that ran and are no longer known to the computer, as after it was started again. */
    private var lost by mutableStateOf<Set<String>>(emptySet())

    /** Those asked for here, whose project becomes the chosen one. */
    private val started = mutableSetOf<String>()

    /** Those of them whose project is only for who asked, and never chosen for a session. */
    private val apart = mutableSetOf<String>()

    /** Why a clone could not be cancelled or begun again, by its id. */
    val problems = mutableStateMapOf<String, String>()
    private val busy = mutableStateMapOf<String, Unit>()

    val open
        get() = last.filter { clone ->
            when (val state = clone.state) {
                is CloneState.Running -> true
                is CloneState.Failed -> clone.id in seen || clone.id in pending
                is CloneState.Done -> incoming?.id == clone.id && incoming?.trust == state.project
                CloneState.Cancelled -> false
            }
        }

    fun find(id: String) = last.find { it.id == id }

    fun busy(id: String) = id in busy

    fun lost(id: String) = id in lost

    fun observe() {
        val connection = machine.connection
        if (connection !== source) {
            source = connection
            listening?.cancel()
            listening = null
            known = null
            if (
                connection != null &&
                    (connection.lists ||
                        SHARED_PROJECTS in connection.features ||
                        incoming != null ||
                        pending.isNotEmpty())
            )
                follow(connection)
        }
        finish()
    }

    private fun follow(connection: Connected) {
        if (listening != null) return
        listening =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                restored.join()
                launch(start = CoroutineStart.UNDISPATCHED) {
                    machine.link.events.collect {
                        if (it.name == CLONES_CHANGED && connection === source)
                            receive(readClonesEvent(it.data))
                    }
                }
                val reply = machine.actions.clones(connection, subscribeClones())
                if (connection === source && known == null && reply is SessionResult.Success)
                    receive(reply.value)
            }
    }

    private fun receive(clones: List<Clone>) {
        lost =
            lost +
                last
                    .filter {
                        it.state is CloneState.Running && clones.none { one -> one.id == it.id }
                    }
                    .map { it.id }
        known = clones
        last = clones
        incoming?.let { it.receive(find(it.id)) }
        val running = clones.filter { it.state is CloneState.Running }.map { it.id }
        val failed = clones.filter { it.state is CloneState.Failed }.map { it.id }
        seen = seen.intersect(failed) + running
        keep(pending.intersect(running + failed))
        finish()
        machine.bringing.observe()
    }

    private fun finish() {
        incoming?.observe()
        for (clone in known.orEmpty()) {
            val done = clone.state as? CloneState.Done ?: continue
            if (clone.id !in started) continue
            if (machine.link.directory.snapshot.value.project(done.project) == null) continue
            started -= clone.id
            val forSession = !apart.remove(clone.id)
            val connection = machine.connection
            if (connection != null && machine.projects.adder?.finder?.following == clone.id)
                machine.scope.launch { machine.projects.arrive(connection, done.project) }
            else if (forSession && incoming == null && !machine.drafts.writesNew)
                machine.newSession.startIn(done.project)
        }
    }

    suspend fun begin(
        connection: Connected,
        request: CloneRequest,
        forSession: Boolean = true,
    ): SessionResult<String> {
        restored.join()
        follow(connection)
        val reply = machine.actions.clones(connection, cloneRepository(request))
        if (reply is SessionResult.Success) {
            started += reply.value
            if (!forSession) apart += reply.value
            val state = find(reply.value)?.state
            if (state !is CloneState.Done && state != CloneState.Cancelled)
                keep(pending + reply.value)
            finish()
        }
        return reply
    }

    fun cancel(id: String) =
        act(id) { connection ->
            machine.actions.clones(connection, cancelClone(id))
        }

    /** Begins the failed clone [id] again, and calls [begun] with the new one. */
    fun again(id: String, begun: (String) -> Unit = {}) {
        val draft = incoming?.takeIf { it.id == id }
        val clone = draft?.job ?: find(id) ?: return
        act(id) { connection ->
            val reply =
                begin(connection, clone.again(connection.lists), draft == null && id !in apart)
            if (reply is SessionResult.Success) {
                if (draft != null && draft === incoming) write(reply.value, clone.name, id)
                dismiss(id)
                begun(reply.value)
            }
            reply
        }
    }

    private fun act(id: String, call: suspend (Connected) -> SessionResult<*>) {
        val connection = machine.connection ?: return
        if (busy(id)) return
        busy[id] = Unit
        problems -= id
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                val reply = call(connection)
                if (reply is SessionResult.Failure) problems[id] = reply.projectMessage()
            } finally {
                busy -= id
            }
        }
    }

    fun dismiss(id: String) {
        seen = seen - id
        keep(pending - id)
        problems -= id
    }
}

/** The same clone. A folder name the server chose is chosen anew where it can do that. */
internal fun Clone.again(serverChooses: Boolean): CloneRequest {
    val usual = (repositoryAddress(url) as? RepositoryAddress.Found)?.folder.orEmpty()
    val numbered = usual.isNotEmpty() && Regex(Regex.escape(usual) + "(-\\d+)?").matches(name)
    return CloneRequest(url, parent, name.takeUnless { serverChooses && numbered })
}
