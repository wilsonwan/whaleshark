package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.UUID
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

internal val EntityData.Session.worktreeBlocked
    get() = worktree == WorktreeState.MISSING || worktree == WorktreeState.REMOVED

internal fun EntityData.Session.restoreHint(connection: Connected?): String? {
    if (connection == null || WORKTREE_RESTORE !in connection.features || running) return null
    if (worktree == WorktreeState.MISSING || worktree == WorktreeState.REMOVED && worktreeCleaned)
        return "Sending a message will try to restore this worktree."
    return null
}

internal fun EntityData.Session.canCheckFolder(connection: Connected) =
    SESSION_FOLDER_RECOVERY in connection.features &&
        parent == null &&
        worktree == null &&
        archivedAt == null &&
        !running

internal class FolderRecovery(private val controls: ComposerState) {
    private val machine = controls.machine

    private class Attempt(
        val project: String,
        val path: String,
        val turn: FailedEnd?,
        val draft: SavedText?,
        val warning: String?,
    ) {
        val key = UUID.randomUUID().toString()
    }

    private enum class Phase {
        LOOKING,
        MISSING,
        READY,
        SENT,
    }

    private var attempt by mutableStateOf<Attempt?>(null)
    private var phase by mutableStateOf(Phase.LOOKING)

    var progress by mutableStateOf<String?>(null)
        private set

    var answer by mutableStateOf<String?>(null)
        private set

    val missing
        get() = attempt != null && phase == Phase.MISSING

    val blocked
        get() = missing || attempt != null && phase == Phase.LOOKING

    val busy
        get() = progress != null

    val project
        get() = attempt?.project

    val path
        get() = attempt?.path

    val rejected
        get() = attempt?.draft != null

    val replacesRetry
        get() = blocked || rejected || attempt?.turn?.message != null

    val repeat
        get() = attempt?.turn?.message?.takeIf { phase == Phase.READY }

    val resumeDraft
        get() = phase == Phase.READY && attempt?.draft == controls.draft.saved()

    fun observe(connection: Connected, failed: FailedEnd?) {
        val current = attempt
        if (current != null) {
            if (current.turn == null || current.turn.id == failed?.id) return
            clear()
        }
        if (failed != null) inspect(connection, failed, null)
    }

    fun rejected(connection: Connected, draft: SavedText) {
        inspect(connection, null, draft)
    }

    private fun inspect(connection: Connected, turn: FailedEnd?, draft: SavedText?) {
        val row = controls.session() ?: return
        if (!row.canCheckFolder(connection) || machine.connection !== connection) return
        val folder = machine.shownDirectory().project(row.project) ?: return
        if (folder.withoutFolder) return
        val next = Attempt(row.project, folder.path, turn, draft, controls.failure)
        attempt = next
        phase = Phase.LOOKING
        answer = null
        progress = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val result = machine.actions.clones(connection, projectMissing(row.project))
            if (attempt !== next || phase != Phase.LOOKING) return@launch
            if (result is SessionResult.Success && result.value) phase = Phase.MISSING else clear()
        }
    }

    private fun clear() {
        attempt = null
        phase = Phase.LOOKING
        progress = null
        answer = null
    }

    fun follow(row: EntityData.Session, connection: Connected?) {
        val current = attempt ?: return
        if (connection == null) return
        if (!row.canCheckFolder(connection)) {
            clear()
            return
        }
        val folder = machine.shownDirectory().project(row.project) ?: return
        if (
            row.project != current.project ||
                folder.path != current.path ||
                (missing && folder.folderMissing == false)
        )
            recovered()
    }

    fun recovered() {
        if (!blocked) return
        if (rejected && controls.failure == attempt?.warning) controls.failure = null
        phase = Phase.READY
        progress = null
        answer = null
    }

    fun relocated(missing: List<String>) {
        if (missing.isNotEmpty())
            controls.failure = "Worktrees not found: " + missing.joinToString()
    }

    fun start(message: String): Boolean {
        if (busy || !missing) return false
        progress = message
        answer = null
        return true
    }

    fun finish(message: String?) {
        progress = null
        answer = message
    }

    fun check(connection: Connected) {
        val current = attempt ?: return
        if (!start("Checking the folder…")) return
        machine.scope.launch {
            val result = machine.actions.clones(connection, projectMissing(current.project))
            if (attempt !== current || !missing) return@launch
            when (result) {
                is SessionResult.Failure -> finish("Could not check the folder. " + result.message)
                is SessionResult.Success ->
                    if (result.value) finish("The folder is still missing.")
                    else machine.folderFound(current.project)
            }
        }
    }

    fun empty(connection: Connected) {
        val current = attempt ?: return
        if (!start("Creating an empty folder…")) return
        machine.scope.launch {
            val result =
                machine.actions.changeProject(
                    connection,
                    continueWithoutFolder(controls.id, current.project),
                ) {
                    attempt === current &&
                        missing &&
                        controls.live(connection)?.project == current.project
                }
            if (attempt !== current || !missing) return@launch
            when (result) {
                is SessionResult.Success -> recovered()
                is SessionResult.Failure -> finish(result.displayMessage())
                null -> finish("The session changed. Check the folder again.")
            }
        }
    }

    fun resume(connection: Connected) {
        val current = attempt ?: return
        val message = repeat ?: return
        controls.sendAgain(
            connection,
            message,
            current.key.takeIf { MESSAGE_KEYS in connection.features },
        ) {
            if (attempt === current) phase = Phase.SENT
        }
    }

    fun sentDraft() {
        if (rejected && phase == Phase.READY) clear()
    }
}
