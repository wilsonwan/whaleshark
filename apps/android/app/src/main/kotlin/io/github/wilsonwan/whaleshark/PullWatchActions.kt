package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal val SessionPull.watchable
    get() = supportsWatch && number in 1L..Int.MAX_VALUE.toLong() && state in setOf("open", "draft")
internal val WatchSummary?.checked
    get() = this?.state == "on" || this?.state == "paused"
internal val WatchSummary?.known
    get() = this == null || state in setOf("on", "paused", "stopped")

internal fun SessionResult.Failure.watchMessage() =
    when {
        replyLost -> displayMessage()
        code == "unknown_method" -> "$message Update the server."
        else -> message
    }

internal class WatchTarget(
    val machine: MachineSessions,
    val row: SessionRow,
    val connection: Connected,
    val epoch: String,
) {
    private val directory
        get() = machine.link.directory.snapshot.value

    private val project = directory.entities[EntityKey("project", row.session.project)]
    private val selected = machine.selected.value
    private val filter = machine.project.value

    fun sameScreen() = selected == machine.selected.value && filter == machine.project.value

    val pull = checkNotNull(row.session.pullRequest)

    fun matches(reading: PullReading): Boolean {
        val linked = reading.pullRequest ?: return false
        return reading.supportsWatch &&
            reading.linkedRepository != null &&
            linked.number == pull.number &&
            linked.state == pull.state
    }

    fun current(): Boolean {
        val snapshot = directory
        return machine.connection === connection &&
            snapshot.cursor?.epoch == epoch &&
            snapshot.session(row.id)?.data === row.session &&
            row.session.archivedAt == null &&
            snapshot.entities[EntityKey("project", row.session.project)] === project &&
            pull.watchable
    }
}

internal class PullWatchActions(private val machine: MachineSessions) {
    private data class Answer(
        val target: WatchTarget,
        val repository: ForgeRepository,
        val watch: WatchSummary?,
    )

    private val answers = mutableStateMapOf<String, Answer>()
    private val pending = mutableStateMapOf<String, WatchTarget>()
    private val recent = mutableStateMapOf<String, Unit>()
    var failure by mutableStateOf<String?>(null)
        private set

    var menu by mutableStateOf(false)

    fun dismiss() {
        failure = null
    }

    fun observe() {
        answers.entries.removeAll { !it.value.target.current() }
        pending.entries.removeAll { !it.value.current() }
    }

    fun busy(id: String) = id in pending || id in recent

    fun acceptReading(target: WatchTarget, reading: PullReading) {
        val repository = reading.linkedRepository ?: return
        val id = target.row.id
        if (target.current() && id !in pending && target.matches(reading))
            answers[id] = Answer(target, repository, reading.watch?.summary)
    }

    fun rowWatch(row: SessionRow): WatchSummary? {
        val answer = answers[row.id]
        if (answer != null && answer.target.current()) return answer.watch
        return row.session.pullRequest?.watch
    }

    fun position(row: SessionRow, repository: ForgeRepository?): WatchSummary? {
        val answer = answers[row.id]
        if (answer != null && answer.target.current() && answer.repository == repository)
            return answer.watch
        return row.session.pullRequest?.watch
    }

    fun change(
        target: WatchTarget,
        repository: ForgeRepository,
        shown: WatchSummary?,
        active: () -> Boolean,
        refresh: () -> Unit,
    ) {
        val row = target.row
        val id = row.id
        val number = target.pull.number
        if (
            !target.sameScreen() ||
                target.machine !== machine ||
                busy(id) ||
                !target.current() ||
                !active() ||
                !shown.known ||
                position(row, repository) != shown
        )
            return
        pending[id] = target
        recent[id] = Unit
        machine.scope.launch {
            delay(350)
            recent.remove(id)
        }
        machine.scope.launch {
            try {
                val reply =
                    machine.actions.write(target.connection) {
                        if (
                            !target.current() ||
                                !target.sameScreen() ||
                                !active() ||
                                pending[id] !== target
                        )
                            return@write null
                        watch(id, repository, number, !shown.checked)
                    }
                when (reply) {
                    is SessionResult.Success ->
                        if (
                            pending[id] === target &&
                                target.current() &&
                                target.sameScreen() &&
                                active()
                        )
                            answers[id] = Answer(target, repository, reply.value.watch?.summary)
                    is SessionResult.Failure -> {
                        failure = "Could not change watching for #$number. ${reply.watchMessage()}"
                        if (
                            reply.code in setOf("pull_request_closed", "forge_conflict") &&
                                target.current() &&
                                target.sameScreen() &&
                                active()
                        )
                            refresh()
                    }
                    null -> Unit
                }
            } finally {
                if (pending[id] === target) pending.remove(id)
            }
        }
    }
}
