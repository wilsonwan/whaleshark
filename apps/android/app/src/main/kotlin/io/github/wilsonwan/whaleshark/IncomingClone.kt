package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

internal class IncomingClone(
    private val machine: MachineSessions,
    val id: String,
    private val initial: String,
    private val previousAttempt: String? = null,
) {
    private val beganOn = machine.connection
    var job by mutableStateOf<Clone?>(null)
        private set

    val name
        get() = job?.name ?: initial

    var changed by mutableStateOf(machine.clock.markNow())
        private set

    var unknown by mutableStateOf(false)
        private set

    var waiting by mutableStateOf<StartChoices?>(null)
        private set

    var trust by mutableStateOf<String?>(null)
        private set

    private var checking: Connected? = null
    private var checked: Connected? = null
    private var preparing: Connected? = null

    val accepts
        get() =
            !unknown &&
                waiting == null &&
                trust == null &&
                (job == null || job?.state is CloneState.Running || job?.state is CloneState.Done)

    fun send(sent: StartChoices): Boolean {
        if (
            !accepts ||
                !sent.draft.sendable ||
                sent.draft !== machine.newSession.draft ||
                sent.agent == null ||
                sent.attachmentProblem != null ||
                sent.modeProblem != null
        )
            return false
        waiting = sent.copy(project = null, base = null)
        machine.models.observe()
        observe()
        return true
    }

    fun edit() {
        waiting = null
    }

    fun receive(next: Clone?) {
        if (unknown) return
        val before = job?.state
        if (before is CloneState.Failed || before == CloneState.Cancelled) return
        if (before is CloneState.Done && next != null) return
        if (next == null) {
            if (
                before == null &&
                    previousAttempt != null &&
                    beganOn === machine.connection &&
                    machine.clones.find(previousAttempt) != null
            )
                return
            unknown = true
            trust = null
            waiting = null
            return
        }
        if (before != next.state) changed = machine.clock.markNow()
        job = next
        if (next.state is CloneState.Failed || next.state == CloneState.Cancelled) waiting = null
    }

    private fun current(connection: Connected, project: String): Boolean {
        val clones = machine.clones
        return !unknown &&
            clones.incoming === this &&
            connection === machine.connection &&
            clones.known?.any { it.id == id && it.state == CloneState.Done(project) } == true &&
            machine.link.directory.snapshot.value.project(project) != null
    }

    fun observe() {
        if (unknown) return
        val connection = machine.connection ?: return
        val id = (job?.state as? CloneState.Done)?.project ?: return
        val snapshot = machine.link.directory.snapshot.value
        val project = snapshot.project(id) ?: return
        if (snapshot.cursor == null || !current(connection, id)) return
        if (
            project.trust == ProjectTrust.ASK &&
                PROJECT_PLACES in connection.features &&
                checked !== connection
        ) {
            if (checking === connection) return
            checking = connection
            machine.scope.launch {
                val reply = machine.actions.clones(connection, projectToTrust(id))
                if (checking !== connection) return@launch
                checking = null
                if (!current(connection, id)) return@launch
                checked = connection
                if (reply is SessionResult.Success && reply.value) trust = id
                observe()
            }
            return
        }
        if (project.trust == ProjectTrust.ASK && trust != null) return
        trust = null
        val sent = waiting
        if (sent == null) {
            machine.clones.arrived(this, id)
            return
        }
        if (preparing === connection) return
        preparing = connection
        machine.scope.launch {
            snapshotFlow {
                val agent = sent.agent
                val read = machine.agents.current(connection)
                waiting !== sent ||
                    machine.clones.incoming !== this@IncomingClone ||
                    machine.clones.known == null ||
                    read != null &&
                        (read is SessionResult.Failure ||
                            agent == null ||
                            sent.choice.model == null ||
                            machine.agents.agent(connection, agent.id)?.models != true ||
                            machine.models.current(connection, agent.id) != null)
            }
                .first { it }
            if (preparing !== connection) return@launch
            preparing = null
            if (!current(connection, id)) return@launch
            if (waiting !== sent) return@launch observe()
            machine.clones.arrived(this@IncomingClone, id)
            val now = machine.link.directory.snapshot.value
            val choices =
                sent.copy(
                    project =
                        now.projectList(null, forNewSession = true).projects.find { it.id == id },
                    epoch = now.cursor?.epoch,
                )
            if (!machine.newSession.start(connection, choices, checkout = true))
                machine.newSession.failure =
                    "The session could not start. Check your choices and send again."
            else if (machine.newSession.shown) machine.clones.startedHere = true
        }
    }
}
