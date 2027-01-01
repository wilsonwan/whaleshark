package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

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
    val waitForSetup: Boolean = false,
    val cacheCleanup: String? = null,
    val fromStart: Boolean = false,
)

data class WorktreeSetupResult(val setup: WorktreeSetup?, val pendingCleanup: String? = null)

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
                setup.optional("waitForSetup", ::readBoolean) == true,
                setup.optional("cacheCleanup") { _, _ ->
                    setup.text("cacheCleanup", ProtocolLimits.MAX_ENTITY_ID_LENGTH)
                },
                setup.optional("fromStart", ::readBoolean) == true,
            )
        },
        result.optional("pendingCleanup") { _, _ ->
            result.text("pendingCleanup", ProtocolLimits.MAX_ENTITY_ID_LENGTH)
        },
    )

fun worktreeSetup(session: String) =
    SessionCall(SessionMethods.worktreeSetup, worktreeFolder(session).params)

private fun setupAction(session: String, attempt: String) = buildJsonObject {
    put("session", entityId(session))
    put("attempt", entityId(attempt))
}

fun cancelWorktreeSetup(session: String, attempt: String) =
    SessionCall(SessionMethods.cancelWorktreeSetup, setupAction(session, attempt))

fun retryWorktreeSetup(session: String, attempt: String) =
    SessionCall(SessionMethods.retryWorktreeSetup, setupAction(session, attempt))

fun setupAfterCleanup(session: String, cacheCleanup: String) =
    SessionCall(
        SessionMethods.setupAfterCleanup,
        buildJsonObject {
            put("session", entityId(session))
            put("cacheCleanup", entityId(cacheCleanup))
        },
    )
