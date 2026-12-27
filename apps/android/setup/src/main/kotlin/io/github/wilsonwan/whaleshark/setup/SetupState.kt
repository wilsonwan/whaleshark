package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotInstalledReason
import io.github.wilsonwan.whaleshark.connection.VerifiedAttach
import io.github.wilsonwan.whaleshark.protocol.PROTOCOL_MAJOR

enum class Action {
    PROBE,
    INSTALL,
    UPDATE,
    PREVIEW,
    ROLLBACK,
    LINGER,
    /** Leaves an update to the computer. */
    HAND_OVER,
    CANCEL_HANDED,
    HURRY_HANDED,
    /** Looks again without a prompt, a report or hiding what is known. */
    LOOK,
}

enum class Idle {
    UNKNOWN,
    BUSY,
    IDLE,
}

enum class Status {
    UNSUPPORTED,
    NEWER,
    MISSING_TOOLS,
    NOT_INSTALLED,
    REPAIR,
    OLDER,
    CURRENT,
}

sealed interface SetupState {
    data object Unknown : SetupState

    data object Probing : SetupState

    @ConsistentCopyVisibility
    data class Ready
    internal constructor(
        internal val reading: Reading,
        internal val attempt: VerifiedAttach?,
        internal val reviewed: Plan?,
        internal val waitingUpdate: WaitId?,
        val carried: String?,
        val status: Status?,
        val message: String?,
        val idle: Idle,
        val idleToRollBack: Idle,
        val confirmation: String?,
    ) : SetupState {
        val facts
            get() = reading.facts

        val target
            get() = reading.target

        val plan
            get() = reviewed?.preview

        val needsConfirmation
            get() = confirmation != null

        val canInstall
            get() = carried != null && (status == Status.NOT_INSTALLED || status == Status.REPAIR)

        val canUpdate
            get() = status == Status.OLDER && carried != null

        val canWait
            get() = canUpdate && !needsConfirmation

        val canRollback
            get() = attempt?.state is MachineState.Connected && facts.update == null

        /** True when an install takes the place of a Whaleshark server that is set up there. */
        val replaces
            get() = canInstall && (facts.service || attempt?.state is MachineState.Connected)
    }
}

sealed interface Outcome {
    data class Checked(val facts: Probe) : Outcome

    /** [version] is null when the computer could not be looked at after the installer finished. */
    data class Installed(val version: String?) : Outcome

    data class Reviewed(val plan: Preview) : Outcome

    data class RolledBack(val change: Rollback) : Outcome

    data class UnexpectedRollback(val reviewed: Preview, val change: Rollback) : Outcome {
        val message = display("The rollback differed from the preview. ${change.message}")
    }

    data object Enabled : Outcome

    data object Waiting : Outcome

    /** The computer does the update from here on, or has one that is as new. */
    data object HandedOver : Outcome

    /** The computer cannot do the update by itself, so the app has to stay open for it. */
    data object NotTaken : Outcome

    data object Cancelled : Outcome

    class Failure
    internal constructor(
        message: String,
        val step: RunResult.Failure? = null,
        val reason: NeedsPersonReason? = step?.reason,
    ) : Outcome {
        val message = display(message)
    }
}

data class Progress(
    val action: Action? = null,
    val step: Step? = null,
    val waiting: Boolean = false,
    val waitingProblem: String? = null,
    val canCancel: Boolean = false,
    val result: Outcome? = null,
    val changedHostKeys: List<NeedsPersonReason.HostKeyChanged> = emptyList(),
    val refreshFailure: Outcome.Failure? = null,
    val restarting: Boolean = false,
)

internal fun MachineState?.tooOld() =
    (this is MachineState.NotInstalled && reason == NotInstalledReason.Old) ||
        (this is MachineState.Incompatible && protocol < PROTOCOL_MAJOR)

internal fun MachineState?.running() =
    when (this) {
        is MachineState.Connected -> ServerVersion.parse(app.version)
        is MachineState.Incompatible -> ServerVersion.parse(server.version)
        else -> null
    }

private fun Probe.isNewerThan(carried: ServerVersion, state: MachineState?) =
    listOfNotNull(current, state.running()).any { it > carried }

/** Whether the server there is older, and this app carries one that can take its place. */
internal fun MachineState?.updatesTo(carried: ServerVersion, there: Probe?) =
    there?.isNewerThan(carried, this) != true &&
        (running()?.let { it < carried } == true || tooOld())

internal fun MachineState?.failedStart() =
    this is MachineState.NotRunning || this is MachineState.Failed

internal fun Probe.status(state: MachineState?, carried: ServerVersion?): Status? =
    when {
        unsupported != null -> Status.UNSUPPORTED
        state is MachineState.Incompatible && state.protocol > PROTOCOL_MAJOR -> Status.NEWER
        carried != null && isNewerThan(carried, state) -> Status.NEWER
        missing != null -> Status.MISSING_TOOLS
        state.tooOld() -> Status.OLDER
        carried != null &&
            update == null &&
            (state is MachineState.NotRunning ||
                state is MachineState.NotInstalled ||
                state is MachineState.Failed &&
                    (state.programExited ||
                        incomplete ||
                        result?.outcome == UpdateResult.Outcome.FAILED)) &&
            current != null -> Status.REPAIR
        current == null -> Status.NOT_INSTALLED
        carried == null -> null
        current < carried -> Status.OLDER
        current.text == carried.text && state.updatesTo(carried, this) -> Status.OLDER
        else -> Status.CURRENT
    }

internal fun Probe.message(
    status: Status?,
    name: String,
    state: MachineState?,
    carried: ServerVersion?,
) =
    when (status) {
        Status.UNSUPPORTED -> "Not supported. $unsupported"
        Status.NEWER -> {
            val running = state.running()
            when {
                state.tooOld() -> "This app has no newer server for $name. Update this app."
                state is MachineState.Connected &&
                    running != null &&
                    carried != null &&
                    running <= carried -> null
                else -> "The server on $name is newer than this app. Update this app."
            }
        }
        Status.MISSING_TOOLS -> "Missing tools. $missing"
        Status.REPAIR -> {
            val problem =
                when {
                    result?.outcome == UpdateResult.Outcome.FAILED ->
                        "The last server update on $name failed."
                    incomplete -> "Some server files on $name are missing or damaged."
                    else -> "The server on $name could not start."
                }
            "$problem Repair installs server ${carried?.text} and keeps your folders and sessions."
        }
        Status.NOT_INSTALLED -> "Not installed"
        Status.OLDER -> "Older"
        Status.CURRENT -> "Current"
        null -> null
    }?.let(::display)

internal fun confirmation(name: String) =
    display(
        "The server on $name is too old for this app to see whether a session is working there. " +
            "Without that information, Update when idle would wait forever. Updating restarts " +
            "the server. Any turn running there will be cut short and recorded as interrupted."
    )
