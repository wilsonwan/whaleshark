package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.Dispatchers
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

    private val entity = Entity(row.id, row.revision, row.session)
    private val project = directory.entities[EntityKey("project", row.session.project)]
    private val visit = machine.watching.visit

    fun sameScreen() = visit == machine.watching.visit

    val pull = checkNotNull(row.session.pullRequest)

    fun matches(reading: PullReading): Boolean {
        val linked = reading.pullRequest ?: return false
        return reading.supportsWatch &&
            reading.linkedRepository != null &&
            linked.number == pull.number &&
            linked.state == pull.state
    }

    fun connected() = machine.connection === connection && directory.cursor?.epoch == epoch

    fun current(): Boolean {
        val snapshot = directory
        return connected() &&
            snapshot.session(row.id) == entity &&
            row.session.archivedAt == null &&
            snapshot.entities[EntityKey("project", row.session.project)] == project &&
            pull.watchable
    }
}

internal class PullWatchActions(val machine: MachineSessions) {
    private data class Answer(
        val target: WatchTarget,
        val repository: ForgeRepository,
        val watch: WatchSummary?,
    )

    private val navigation = AtomicLong()
    val visit
        get() = navigation.get()

    init {
        for (selection in listOf(machine.selected, machine.project)) {
            machine.scope.launch(Dispatchers.Unconfined) {
                selection.collect { navigation.incrementAndGet() }
            }
        }
    }

    private val answers = mutableStateMapOf<String, Answer>()
    private val pending = mutableStateMapOf<String, Unit>()
    private val recent = mutableStateMapOf<String, Unit>()
    var failure by mutableStateOf<String?>(null)
        private set

    /** Whether the server is too old for what failed. */
    var old by mutableStateOf(false)
        private set

    var menu by mutableStateOf(false)

    fun dismiss() {
        failure = null
    }

    fun observe() {
        answers.entries.removeAll { !it.value.target.current() }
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

    fun matchesRepository(row: SessionRow, repository: ForgeRepository): Boolean {
        val answer = answers[row.id] ?: return true
        return !answer.target.current() || answer.repository == repository
    }

    fun change(
        target: WatchTarget,
        repository: ForgeRepository,
        shown: WatchSummary?,
        active: () -> Boolean,
        sameView: () -> Boolean = active,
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
                !matchesRepository(row, repository) ||
                !shown.known ||
                position(row, repository) != shown
        )
            return
        failure = null
        pending[id] = Unit
        recent[id] = Unit
        machine.scope.launch {
            delay(350)
            recent.remove(id)
        }
        machine.scope.launch {
            try {
                val reply =
                    machine.actions.write(target.connection) {
                        if (!target.current() || !target.sameScreen() || !active())
                            return@write null
                        watch(id, repository, number, !shown.checked)
                    }
                when (reply) {
                    is SessionResult.Success ->
                        if (target.current() && target.sameScreen() && sameView())
                            answers[id] = Answer(target, repository, reply.value.watch?.summary)
                    is SessionResult.Failure -> {
                        old = reply.code == "unknown_method"
                        failure = "Could not change watching for #$number. ${reply.watchMessage()}"
                        if (
                            reply.code in setOf("pull_request_closed", "forge_conflict") &&
                                target.connected() &&
                                target.sameScreen() &&
                                sameView()
                        )
                            refresh()
                    }
                    null -> Unit
                }
            } finally {
                pending.remove(id)
            }
        }
    }
}
