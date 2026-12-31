package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.ComputerLinkState
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.WorkChoice
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive

internal fun StartChoices.canShare() =
    project?.id != null &&
        project.id != NO_FOLDER &&
        draft.chips.isEmpty() &&
        !choice.ultracode &&
        (base == null || base is Base.Remote)

internal data class StartComputer(
    val machine: MachineSessions,
    val connection: Connected,
    val server: String,
    val project: String,
    val epoch: String,
    val folder: String,
) {
    fun current(): Boolean {
        val directory = machine.link.directory
        val now = directory.snapshot.value
        if (
            machine.connection !== connection ||
                !directory.activity.value.current ||
                now.server != server ||
                now.cursor?.epoch != epoch
        )
            return false
        return joinProjects(listOf(machine.machineId to now)).forNewSessions().any {
            it.id == folder && it.on(machine.machineId)?.id == project
        }
    }
}

internal const val STALE_COMPUTER =
    "The computers or folders changed. Check the connections and try again."

internal class AutomaticStart
private constructor(
    private val chooser: StartComputer,
    private val source: MachineSessions,
    private val project: String,
    val candidates: List<StartComputer>,
    private val hub: String,
    private val sharing: () -> Map<String, ComputerLinkState>,
) {
    companion object {
        fun forFolder(
            source: MachineSessions,
            folder: JoinedProject?,
            machines: List<MachineSessions>,
            sharing: () -> Map<String, ComputerLinkState>,
        ): AutomaticStart? {
            val projectHere = folder?.on(source.machineId)?.id ?: return null
            val candidates =
                machines
                    .sortedBy { it !== source }
                    .mapNotNull { machine ->
                        val project = folder.on(machine.machineId)?.id ?: return@mapNotNull null
                        val connection = machine.connection ?: return@mapNotNull null
                        if (!machine.link.directory.activity.value.current) return@mapNotNull null
                        val snapshot = machine.link.directory.snapshot.value
                        val server = snapshot.server ?: return@mapNotNull null
                        val epoch = snapshot.cursor?.epoch ?: return@mapNotNull null
                        StartComputer(machine, connection, server, project, epoch, folder.id)
                    }
                    .distinctBy { it.server }
            val states = sharing()
            val chooser =
                candidates.firstOrNull {
                    val state = states[it.server]
                    state?.shares == true &&
                        state.hub != null &&
                        ComputerLinks.FEATURE in it.connection.features
                } ?: return null
            val first = candidates.take(ComputerLinks.MAX_CANDIDATES)
            val among = if (chooser in first) first else first.dropLast(1) + chooser
            return AutomaticStart(
                chooser,
                source,
                projectHere,
                among,
                checkNotNull(states[chooser.server]?.hub),
                sharing,
            )
        }
    }

    fun matches(machine: MachineSessions, id: String) = source === machine && project == id

    private fun current(): Boolean {
        val state = sharing()[chooser.server]
        return state?.shares == true && state.hub == hub && candidates.all { it.current() }
    }

    suspend fun choose(
        agent: String,
        eligible: () -> Boolean,
        waiting: (Int) -> Unit,
    ): SessionResult<StartComputer> {
        val call =
            ComputerLinks.choose(
                hub,
                UUID.randomUUID().toString(),
                chooser.project,
                agent,
                candidates.map { it.server },
            )
        while (current() && eligible()) {
            val result = chooser.machine.actions.chooseComputer(chooser.connection, call)
            currentCoroutineContext().ensureActive()
            if (!current() || !eligible()) break
            when (result) {
                is SessionResult.Failure -> return result
                is SessionResult.Success ->
                    when (val answer = result.value) {
                        is WorkChoice.None -> return SessionResult.Failure(answer.message)
                        is WorkChoice.Chosen -> {
                            val target = candidates.find { it.server == answer.computer } ?: break
                            return SessionResult.Success(target)
                        }
                        is WorkChoice.Waiting -> {
                            waiting(answer.place)
                            delay(1000)
                        }
                    }
            }
        }
        return SessionResult.Failure(STALE_COMPUTER)
    }
}
