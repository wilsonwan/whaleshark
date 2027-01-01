package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.hub.LinkedPicture
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal val SessionMove?.blocksWriting
    get() = this is SessionMove.Progress || this is SessionMove.Unknown

internal data class MoveSelection(
    val computer: String,
    val folder: String,
    val agent: String,
    val code: Boolean,
)

internal class SessionMoving(private val machine: MachineSessions) {
    private var unsupported by mutableStateOf<Connected?>(null)
    private val pending = mutableStateMapOf<String, String>()
    private val failures = mutableStateMapOf<String, SessionResult.Failure>()

    private val selections = mutableMapOf<String, MoveSelection>()
    private val dismissed = mutableStateMapOf<String, SessionMove.Failed>()

    val preparing = mutableStateMapOf<String, String>()
    private val jobs = mutableMapOf<String, Job>()
    private val proposed = mutableMapOf<String, String>()

    fun prepare(plan: MovePreparation) {
        val id = plan.target.row.id
        if (busy(id) || id in preparing) return
        failures.remove(id)
        selections[id] = plan.selection
        plan.target.row.session.moveProposal?.let { proposed[id] = it.id }
        preparing[id] = "Checking the move…"
        jobs[id] =
            machine.scope.launch {
                try {
                    val error = plan.run { preparing[id] = it }
                    if (error != null) failures[id] = error
                } finally {
                    preparing.remove(id)
                    jobs.remove(id)
                    proposed.remove(id)
                }
            }
    }

    fun cancel(id: String) {
        jobs[id]?.cancel()
        failures.remove(id)
    }

    fun previous(id: String) = selections[id]

    fun savedChoices() =
        selections.mapTo(arrayListOf()) { (id, choice) ->
            arrayListOf(id, choice.computer, choice.folder, choice.agent, choice.code)
        }

    fun restoreChoices(saved: List<*>) {
        for (row in saved) {
            val (id, computer, folder, agent, code) = row as List<*>
            selections.putIfAbsent(
                id as String,
                MoveSelection(
                    computer as String,
                    folder as String,
                    agent as String,
                    code as Boolean,
                ),
            )
        }
    }

    fun dismiss(id: String, move: SessionMove?) {
        failures.remove(id)
        if (move is SessionMove.Failed) dismissed[id] = move
    }

    fun sent(id: String, move: SessionMove?) {
        dismiss(id, move)
        selections.remove(id)
    }

    fun visible(id: String, move: SessionMove?) = move?.takeUnless { it == dismissed[id] }

    fun start(
        connection: Connected,
        id: String,
        selection: MoveSelection,
        ticket: MoveTicket,
        compareHistory: Boolean = false,
        proposal: String? = null,
    ) {
        selections[id] = selection
        dismissed.remove(id)
        submit(
            connection,
            id,
            SessionMoves.start(
                id,
                selection.computer,
                ticket.ticket,
                selection.code,
                compareHistory,
                proposal,
            ),
        )
    }

    fun supports(connection: Connected) =
        SESSION_MOVE in connection.features && connection !== unsupported

    fun busy(id: String) = id in pending

    fun starting(id: String) = pending[id] == "sessions.startMove"

    fun failure(id: String) = failures[id]

    suspend fun <T> ask(
        connection: Connected,
        call: SessionCall<T>,
        eligible: () -> Boolean = { true },
    ): SessionResult<T> {
        val result =
            machine.actions.write(connection) { if (eligible()) send(call) else null }
                ?: return SessionResult.Failure("Check the session on ${machine.name} again.")
        if (result is SessionResult.Failure && result.code == ErrorCodes.UNKNOWN_METHOD)
            unsupported = connection
        return result
    }

    fun submit(connection: Connected, id: String, call: SessionCall<Unit>) {
        if (busy(id)) return
        failures.remove(id)
        pending[id] = call.method.name
        val directory = machine.link.directory.snapshot
        val before = directory.value.session(id)?.data as? EntityData.Session
        val epoch = directory.value.cursor?.epoch
        machine.scope.launch {
            try {
                val result =
                    ask(connection, call) {
                        val snapshot = directory.value
                        val session = snapshot.session(id)?.data as? EntityData.Session
                        session != null &&
                            snapshot.cursor?.epoch == epoch &&
                            when (call.method.name) {
                                "sessions.stopMove" -> session.move is SessionMove.Progress
                                "sessions.reclaimMove" -> session.move is SessionMove.Unknown
                                else -> session == before && !session.move.blocksWriting
                            }
                    }
                val now = directory.value.session(id)?.data as? EntityData.Session
                if (result is SessionResult.Failure && now?.move == before?.move)
                    failures[id] = result
            } finally {
                pending.remove(id)
            }
        }
    }

    fun observe(snapshot: DirectorySnapshot) {
        for ((id, proposal) in proposed.toMap()) {
            val session = snapshot.session(id)?.data as? EntityData.Session
            if (session != null && session.moveProposal?.id != proposal) cancel(id)
        }
        dismissed.keys.toList().forEach { id ->
            val session = snapshot.session(id)?.data as? EntityData.Session
            if (session != null && session.move != dismissed[id]) dismissed.remove(id)
        }
        selections.keys.removeAll { id ->
            val session = snapshot.session(id)?.data as? EntityData.Session
            session?.move is SessionMove.Done ||
                (session?.running == true && session.moveProposal == null)
        }
        failures.keys.toList().forEach { id ->
            val session = snapshot.session(id)?.data as? EntityData.Session
            if (
                session == null ||
                    session.move is SessionMove.Done ||
                    (session.running && session.moveProposal == null)
            )
                failures.remove(id)
        }
    }
}

internal fun LinkedPicture.moveObstacle(source: String, destination: String): String? {
    val here = states[source]
    val there = states[destination]
    val link = here?.to?.find { it.computer == destination }
    return when {
        source in old || destination in old -> "Update the server"
        source in looking || destination in looking -> "Checking links…"
        there?.closed != null -> there.closed
        here?.uses != true ||
            there?.takes != true ||
            here.hub == null ||
            here.hub != there.hub ||
            destination in here.out ||
            source in there.out ||
            link == null ||
            there.from.none { it.computer == source && it.key == link.key } -> "Not linked for work"
        link.state == LinkedTo.OTHER_KEY -> "The computer’s key changed"
        link.state == LinkedTo.UNREACHABLE -> "The computers can’t connect"
        link.state != LinkedTo.OPEN -> "Waiting for the link"
        else -> null
    }
}

private fun EntityData.Project.moveKeys() = listOfNotNull(sharedKey, address?.let(::addressKey))

internal fun EntityData.Project.matchesMove(other: EntityData.Project): Boolean {
    if (apart || other.apart || withoutFolder || other.withoutFolder) return false
    val keys = moveKeys()
    val others = other.moveKeys()
    if (keys.any { it in others }) return true
    if (address != null || other.address != null) return false
    fun EntityData.Project.folderIdentity() =
        sharedKey ?: folderKey(path.trimEnd('/').substringAfterLast('/'))
    return folderIdentity() == other.folderIdentity()
}

internal val EntityData.Session.completedMove: SessionMove.Done?
    get() = if (archivedAt == null) null else move as? SessionMove.Done

internal fun SessionMove.listWords() =
    when (this) {
        is SessionMove.Progress ->
            "Moving to ${computer.name.oneLine()}, ${fileSize(bytes)} of ${fileSize(total)}"
        is SessionMove.Unknown -> "Not sure it arrived"
        is SessionMove.Failed -> "Move failed"
        is SessionMove.Done -> "Moved to ${computer.name.oneLine()}"
    }

internal fun EntityData.Session.wantedForMove(agentId: String, settings: Boolean): MoveChoice? {
    val permission = PermissionMode.entries.find { it.wire == mode } ?: return null
    val same = agent == agentId
    return MoveChoice(
        agentId,
        model.takeIf { same },
        thinkingLevel.takeIf { same && model != null },
        permission,
        fast = same && settings && fast && model != null,
        ultracode = same && settings && ultracode,
    )
}

internal fun MovePreview.total(code: Boolean) = bytes + if (code) repository?.bytes ?: 0L else 0L

internal fun MovePreview.summary(code: Boolean): String {
    val repo = repository
    val details = buildList {
        if (code && repo != null) {
            add("${repo.commits} ${if (repo.commits == 1L) "commit" else "commits"} not pushed")
            val files = repo.changed + repo.untracked
            add("$files changed ${if (files == 1L) "file" else "files"}")
        }
        add(fileSize(total(code)))
    }
    return details.joinToString("\n")
}

internal fun MovePreview.leftBehind(resume: Boolean = false): String {
    val items = buildList {
        repository?.let {
            when (it.ignored) {
                null -> add("Files Git ignores")
                0L -> Unit
                1L -> add("1 file Git ignores")
                else -> add("${it.ignored} files Git ignores")
            }
        }
        fun count(n: Long, label: String) {
            if (n > 0) add("$n $label${if (n == 1L) "" else "s"}")
        }
        val branches = stays.branches ?: 0L
        if (branches > 0)
            add(
                branches.toString() +
                    if (branches == 1L) " independent child branch"
                    else " independent child branches"
            )
        count(stays.terminals, "terminal")
        count(stays.previews, "preview")
        count(stays.background, "background task")
        count(stays.sideChats, "side chat")
        count(stays.guestLinks, "guest link")
        count(stays.automations, "automation")
    }
    return listOfNotNull(
            items.takeIf { it.isNotEmpty() }?.joinToString("\n"),
            if (resume)
                "The original will be archived. The agent will continue there with a summary and the completed answer."
            else
                "The original will be archived. The agent’s memory\n\nThe agent gets a summary with your next message. Go back stops at the move.",
        )
        .joinToString("\n")
}

internal fun SessionMove.statusWords(): String {
    val name = computer.name.oneLine()
    return when (this) {
        is SessionMove.Progress -> {
            val action =
                when (step) {
                    MoveStep.PACKING -> "Packing"
                    MoveStep.SENDING -> "Sending"
                    MoveStep.UNPACKING -> "Unpacking"
                }
            "$action · ${fileSize(bytes)} of ${fileSize(total)} · $name"
        }
        is SessionMove.Unknown ->
            "We can’t tell whether the session arrived on $name. We’ll check again. Using it here could leave you with two copies."
        is SessionMove.Failed -> {
            val size = bytes?.let { " (${fileSize(it)})" }.orEmpty()
            val cause =
                if (reason == MoveReason.TICKET) "$name can no longer accept this move."
                else message
            "$cause$size The session is still here."
        }
        is SessionMove.Done -> "Moved to $name"
    }
}

internal fun ItemContent.SessionMove.moveWords(): String {
    val way = if (direction == MoveDirection.TO) "to" else "from"
    val suffix = if (code) "" else " · Code didn’t come along"
    return "Moved $way ${computer.name.oneLine()}$suffix"
}
