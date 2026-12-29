package io.github.wilsonwan.whaleshark.protocol

enum class WorktreeSetupState {
    RUNNING,
    SUCCEEDED,
    FAILED,
    CANCELLED,
    SKIPPED,
}

enum class WorktreeStepKind {
    FETCH,
    CHECKOUT,
    COPY,
    SUBMODULES,
    SETUP,
    AGENT,
}

enum class WorktreeStepState {
    PENDING,
    RUNNING,
    SUCCEEDED,
    FAILED,
    CANCELLED,
    SKIPPED,
}

data class WorktreeSetupStep(
    val kind: WorktreeStepKind,
    val state: WorktreeStepState,
    val elapsedMs: Long?,
    val reason: String?,
)

data class WorktreeCommand(val name: String, val line: String)

/** [started] and [ended] are milliseconds since the epoch on the server. */
data class WorktreeSetup(
    val attempt: String,
    val command: WorktreeCommand,
    val state: WorktreeSetupState,
    val started: Long,
    val ended: Long?,
    val terminal: String?,
    val exitCode: Long?,
    val reason: String?,
    val steps: List<WorktreeSetupStep>,
)

data class WorktreeSetupResult(val setup: WorktreeSetup?)

private fun Fields.reason() = optional("reason") { value, path -> readText(value, path, 1024) }

internal fun readWorktreeSetup(result: Fields) =
    WorktreeSetupResult(
        result.orNull("setup") { _, _ ->
            val setup = result.fields("setup")
            val command = setup.fields("command")
            WorktreeSetup(
                setup.text("attempt", ProtocolLimits.MAX_ENTITY_ID_LENGTH),
                WorktreeCommand(command.text("name", 32), command.text("line", 1024)),
                setup.enum("state"),
                setup.count("started"),
                setup.optional("ended", ::readCount),
                setup.optional("terminal") { _, _ -> setup.terminalId("terminal") },
                setup.optional("exitCode", ::readInteger),
                setup.reason(),
                setup.list("steps", max = 6) {
                    WorktreeSetupStep(
                        it.enum("kind"),
                        it.enum("state"),
                        it.optional("elapsedMs", ::readCount),
                        it.reason(),
                    )
                },
            )
        }
    )

fun worktreeSetup(session: String) =
    SessionCall(SessionMethods.worktreeSetup, worktreeFolder(session).params)
