package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.setup.*
import io.github.wilsonwan.whaleshark.setup.Action as Operation
import io.github.wilsonwan.whaleshark.setup.Status as ServerStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

internal enum class ServerCommand {
    OPEN,
    CHECK,
    INSTALL,
    CANCEL,
    PREVIEW,
    ROLLBACK,
    LINGER,
}

internal data class ServerOffer(
    val facts: Probe,
    val status: ServerStatus?,
    val message: String?,
    val idle: Idle,
    val idleToRollBack: Idle,
    val confirmation: String?,
    val install: Boolean,
    val canRollback: Boolean,
    val plan: Preview?,
    val source: SetupState.Ready?,
    /** True when installing puts this server in the place of one that is set up there. */
    val replaces: Boolean = source?.replaces == true,
)

internal data class ServerFailure(
    val message: String,
    val reason: NeedsPersonReason? = null,
    val step: Step? = null,
    val exit: Int? = null,
    val unknown: Boolean = false,
    val launched: Boolean = true,
    val change: Rollback? = null,
)

private fun Outcome.Failure.details() =
    ServerFailure(
        message,
        reason,
        step?.step,
        step?.exit,
        step?.unknown == true,
        step?.launched != false,
        step?.change,
    )

internal data class ServerView(
    val release: String?,
    val attempt: Any?,
    val offer: ServerOffer? = null,
    val checking: Boolean = false,
    val progress: Progress = Progress(),
    val failure: ServerFailure? = (progress.result as? Outcome.Failure)?.details(),
    val refreshFailure: ServerFailure? = progress.refreshFailure?.details(),
    /** True while the computer is to get a server by itself. */
    val adding: Boolean = false,
) {
    val repair = offer?.status == ServerStatus.REPAIR && offer.install
    val running = progress.action != null && progress.result == null && failure == null
    val busy = running || checking
    val installing = running && progress.action == Operation.INSTALL
    val installFailed = failure != null && progress.action == Operation.INSTALL
    val asksSignIn =
        listOfNotNull(failure, refreshFailure).any { it.reason == NeedsPersonReason.SignInNeeded }

    fun sameOffer(other: ServerView) =
        offer != null &&
            offer.facts === other.offer?.facts &&
            attempt === other.attempt &&
            offer.plan === other.offer.plan &&
            offer.status == other.offer.status &&
            offer.confirmation == other.offer.confirmation &&
            release == other.release
}

internal interface ServerPanel {
    val updates: ServerUpdates
        get() = NoServerUpdates

    @Composable fun view(): ServerView

    fun current(): ServerView

    fun send(command: ServerCommand, shown: ServerView)

    /** The computer gets a server by itself as soon as one can be installed there. */
    fun want() = Unit

    fun close() = Unit
}

internal class MachineServerPanel(
    private val connection: MachineConnection,
    private val setup: MachineSetup,
    private val scope: CoroutineScope,
    private val added: AddedConnections = AddedConnections(),
    pauses: InstallPauses = InstallPauses(),
) : ServerPanel {
    private val id = connection.entry.id
    private val update = ServerUpdate(connection, setup, scope)
    override val updates = MachineServerUpdates(update, scope)
    private var lastChange by mutableStateOf<Progress?>(null)
    private var connected by mutableStateOf<Outcome?>(null)
    private var refused by mutableStateOf<Pair<Progress, Outcome.Failure>?>(null)

    private val ending = scope.launch {
        combine(setup.progress, connection.attaches) { progress, attempt ->
                progress.result.takeIf {
                    progress.action == Operation.INSTALL &&
                        it is Outcome.Installed &&
                        attempt?.state is MachineState.Connected
                }
            }
            .collect { if (it != null) connected = it }
    }

    private val installation = scope.launch { installAdded(id, connection, setup, added, pauses) }

    private val observation = scope.launch {
        setup.progress.collect { progress ->
            when (progress.action) {
                Operation.INSTALL,
                Operation.ROLLBACK,
                Operation.LINGER -> if (progress.result != null) lastChange = progress
                null -> lastChange = null
                else -> Unit
            }
        }
    }

    override fun close() {
        update.close()
        observation.cancel()
        ending.cancel()
        installation.cancel()
    }

    @Composable
    override fun view(): ServerView {
        val state by setup.setupState.collectAsState()
        val progress by setup.progress.collectAsState()
        val attempt by connection.attaches.collectAsState()
        val wanted by added.ids.collectAsState()
        return display(state, progress, attempt, id in wanted)
    }

    override fun current() =
        display(
            setup.setupState.value,
            setup.progress.value,
            connection.currentAttach,
            added.holds(id),
        )

    private fun display(
        state: SetupState,
        progress: Progress,
        attempt: Any?,
        wanted: Boolean,
    ): ServerView {
        val ready = state as? SetupState.Ready
        val previous = lastChange?.takeIf { progress.action == Operation.PROBE }
        val report =
            previous?.copy(
                changedHostKeys = progress.changedHostKeys,
                refreshFailure = progress.result as? Outcome.Failure,
            ) ?: progress
        val shown =
            if (report.succeeded())
                Progress(
                    changedHostKeys = report.changedHostKeys,
                    refreshFailure = report.refreshFailure,
                )
            else report
        return ServerView(
            ready?.carried ?: CarriedServerRelease.release?.version,
            attempt,
            ready?.run {
                ServerOffer(
                    facts,
                    status,
                    message,
                    idle,
                    idleToRollBack,
                    confirmation,
                    canInstall,
                    canRollback,
                    plan,
                    this,
                )
            },
            state == SetupState.Probing ||
                (progress.action == Operation.PROBE && progress.result == null),
            shown,
            refreshFailure =
                (refused?.takeIf { it.first === progress }?.second ?: shown.refreshFailure)
                    ?.details(),
            adding = wanted,
        )
    }

    /** True once nothing is left to tell about it. An install counts when the computer answers. */
    private fun Progress.succeeded() =
        when (result) {
            is Outcome.Installed -> result === connected
            is Outcome.RolledBack,
            Outcome.Enabled,
            Outcome.Cancelled -> true
            else -> false
        }

    override fun want() = added.add(id)

    override fun send(command: ServerCommand, shown: ServerView) {
        val offer = shown.offer?.source
        refused = null
        if (command == ServerCommand.INSTALL && !shown.repair && offer?.replaces == false) want()
        val before = setup.progress.value
        scope.launch {
            val result =
                when (command) {
                    ServerCommand.OPEN -> setup.probe()
                    ServerCommand.CHECK -> setup.probe(person = true)
                    ServerCommand.INSTALL -> setup.install(offer)
                    ServerCommand.CANCEL -> setup.cancelInstall()
                    ServerCommand.PREVIEW -> setup.rollbackPreview()
                    ServerCommand.ROLLBACK -> setup.rollback(offer)
                    ServerCommand.LINGER -> setup.enableLinger()
                }
            if (command == ServerCommand.CANCEL && result == Outcome.Cancelled) added.remove(id)
            if (
                command != ServerCommand.OPEN &&
                    result is Outcome.Failure &&
                    setup.progress.value === before &&
                    before.result !== result
            )
                refused = before to result
        }
    }
}
