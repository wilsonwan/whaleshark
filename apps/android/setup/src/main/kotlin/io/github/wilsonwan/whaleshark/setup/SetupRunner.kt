package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.SetupConnection
import io.github.wilsonwan.whaleshark.connection.VerifiedTarget
import java.security.SecureRandom

class Stage
internal constructor(
    val target: VerifiedTarget,
    val release: ServerRelease,
    val cpu: Cpu,
    internal val run: String,
)

internal enum class UpdateAnswer {
    DONE,
    /** Another update is there than the one the app knows. */
    CHANGED,
    /** The computer cannot take the update over, so the app has to stay. */
    NOT_TAKEN,
    /** The install has begun. */
    TOO_LATE,
}

internal const val NO_RELEASE = "This build of the app carries no server release."
const val TOO_OLD = "This build is too old to install a server. Update Whaleshark first."
private val random = SecureRandom.getInstanceStrong()
private val space = Regex("""^SPACE ([0-9]+) (.+)$""", RegexOption.MULTILINE)

/**
 * Use only within the withSetup block that supplied the connection. A Stage may outlive that block.
 */
class SetupRunner
internal constructor(
    connection: SetupConnection,
    private val name: String,
    val release: ServerRelease?,
    private val gone: suspend (url: String) -> Boolean = { false },
    private val progress: (Step) -> Unit,
) {
    constructor(
        connection: SetupConnection,
        name: String,
        progress: (Step) -> Unit = {},
    ) : this(connection, name, CarriedServerRelease.release, progress = progress)

    val target = connection.target
    private val channel = Channel(connection::run)

    suspend fun probe(checkLaunch: () -> Unit): RunResult<Probe> =
        channel.execute(Operation.PROBE, probeInput.encodeToByteArray(), checkLaunch, progress) {
            output,
            code ->
            if (code != 0) return@execute output.failure(code, "Could not check the computer.")
            val facts =
                if (output.stdout.truncated) null
                else parseProbe(output.stdout.text(), name, release)
            if (facts != null) RunResult.Success(facts)
            else
                RunResult.Failure(
                    Step.PROBE,
                    "Could not read the computer's setup information.",
                    code,
                )
        }

    suspend fun stage(cpu: Cpu, checkLaunch: () -> Unit): RunResult<Stage> {
        val release = release ?: return RunResult.Failure(Step.SPACE, NO_RELEASE)
        val run = ByteArray(6).also(random::nextBytes).toHexString()
        val result =
            channel.execute(
                Operation.STAGE,
                release[cpu].stage.input(run),
                checkLaunch,
                progress,
            ) { output, code ->
                if (code == 0 && output.completeStage)
                    return@execute RunResult.Success(Stage(target, release, cpu, run))
                val match = if (code != 0) space.find(plainText(output.stdout.text())) else null
                if (match != null) {
                    val (free, program) = match.destructured
                    RunResult.Failure(
                        output.failedStep,
                        "$name needs 700 MiB free in $program; it has $free KiB.",
                        code,
                    )
                } else output.failure(code, "Could not stage the server. Nothing was installed.")
            }
        val download = result as? RunResult.Failure
        if (download?.step != Step.DOWNLOAD || download.exit == null || download.unknown)
            return result
        if (!gone(release[cpu].url)) return result
        return RunResult.Failure(Step.DOWNLOAD, TOO_OLD, download.exit)
    }

    suspend fun install(
        stage: Stage,
        ifStopped: Boolean,
        checkLaunch: () -> Unit,
    ): RunResult<Unit> {
        val release = release ?: return RunResult.Failure(Step.INSTALL, NO_RELEASE)
        if (release !== stage.release || !target.sameTarget(stage.target))
            return RunResult.Failure(
                Step.INSTALL,
                "The computer or server release changed. Check again.",
            )
        val file = release[stage.cpu]
        val script = if (ifStopped) file.installIfStopped else file.install
        return channel.execute(Operation.INSTALL, script.input(stage.run), checkLaunch, progress) {
            output,
            code ->
            if (code == 0) return@execute RunResult.Success(Unit)
            val reason =
                when (code) {
                    1 -> "Check the service and executable."
                    2 -> "The installer rejected the command."
                    4 -> "The bundle or program folder is unusable."
                    5 -> "Cannot replace the service on $name."
                    8 -> "$name already runs a newer server."
                    CANNOT_START -> "The server cannot start on $name, so nothing was installed."
                    else -> "Installation failed."
                }
            output.failure(code, reason)
        }
    }

    suspend fun rollbackPreview(checkLaunch: () -> Unit): RunResult<Preview> =
        channel.execute(
            Operation.PREVIEW,
            previewInput.encodeToByteArray(),
            checkLaunch,
            progress,
            Output::preview,
        )

    suspend fun rollback(checkLaunch: () -> Unit): RunResult<Rollback> =
        channel.execute(
            Operation.ROLLBACK,
            rollbackInput.encodeToByteArray(),
            checkLaunch,
            progress,
            Output::rollback,
        )

    /**
     * Leaves the update to the computer. [replaces] is the id of the update it takes the place of.
     */
    internal suspend fun handOver(
        cpu: Cpu,
        byPerson: Boolean,
        now: Boolean,
        replaces: String?,
        checkLaunch: () -> Unit,
    ): RunResult<UpdateAnswer> {
        val release = release ?: return RunResult.Failure(Step.HAND_OVER, NO_RELEASE)
        val run = ByteArray(6).also(random::nextBytes).toHexString()
        val input = release[cpu].handOver.input(run, byPerson, now, replaces)
        return answer(Operation.HAND_OVER, input, checkLaunch, byPerson)
    }

    internal suspend fun cancelUpdate(id: String, checkLaunch: () -> Unit) =
        answer(Operation.CANCEL_UPDATE, cancelUpdateInput.input(id), checkLaunch)

    /** Lets the update go on without waiting until nothing runs there. */
    internal suspend fun hurryUpdate(id: String, checkLaunch: () -> Unit) =
        answer(Operation.HURRY_UPDATE, hurryUpdateInput.input(id), checkLaunch)

    private suspend fun answer(
        operation: Operation,
        input: ByteArray,
        checkLaunch: () -> Unit,
        byPerson: Boolean = true,
    ) =
        channel.execute(operation, input, checkLaunch, progress) { output, code ->
            when (code) {
                0 -> RunResult.Success(UpdateAnswer.DONE)
                UPDATE_CHANGED -> RunResult.Success(UpdateAnswer.CHANGED)
                UPDATE_NOT_TAKEN if byPerson || output.stderr.text().isBlank() ->
                    RunResult.Success(UpdateAnswer.NOT_TAKEN)
                UPDATE_TOO_LATE -> RunResult.Success(UpdateAnswer.TOO_LATE)
                else -> output.failure(code, "The computer did not take the update.")
            }
        }

    suspend fun enableLinger(checkLaunch: () -> Unit): RunResult<Unit> =
        channel.execute(Operation.LINGER, lingerInput.encodeToByteArray(), checkLaunch, progress) {
            _,
            code ->
            if (code == 0) RunResult.Success(Unit)
            else
                RunResult.Failure(
                    Step.LINGER,
                    "$name needs an administrator for this. Run sudo loginctl enable-linger <user> on $name, then press Check again.",
                    code,
                )
        }
}
