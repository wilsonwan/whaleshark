package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** What the person has done with files that a session asks about together. */
internal class TogetherAnswers(private val composer: ComposerState) {
    private class Given(val connection: Connected, val result: SessionResult<Unit>) {
        val failure = result as? SessionResult.Failure
        val taken =
            failure == null ||
                failure.code == ErrorCodes.REQUEST_CLOSED ||
                failure.code == ErrorCodes.NOT_FOUND
    }

    private val machine = composer.machine
    private val given = mutableStateMapOf<String, Given>()
    private var sent by mutableStateOf<List<WaitingFile>>(emptyList())
    private var shown = emptySet<String>()

    /** The ids of the requests without a tick, which a yes to the others refuses. */
    var refused by mutableStateOf(emptySet<String>())
    /** How far a yes reaches, in the words of its line, once it was picked. */
    var reach by mutableStateOf<String?>(null)

    /** The request that stood first when the answers went out, until all of them have arrived. */
    var asking by mutableStateOf<PendingRequest?>(null)
        private set

    /** The files to show with the request [oldest]. While answers are on their way, none joins. */
    fun of(items: List<TimelineItem>, oldest: String, connection: Connected): List<WaitingFile> {
        if (asking != null) return sent
        val left = items.filter { item ->
            val before = given[(item.content as? ItemContent.Request)?.request]
            before == null || !before.taken && !(before.lost && before.connection === connection)
        }
        return left.waitingTogether(oldest)
    }

    private val Given.lost
        get() = failure?.replyLost == true

    fun show(files: List<WaitingFile>) {
        shown = files.mapTo(HashSet()) { it.id }
    }

    /** Answers each of [files]. When [inOrder], the last only once the others are answered. */
    fun send(
        connection: Connected,
        files: List<WaitingFile>,
        inOrder: Boolean = false,
        answer: (Int) -> Answer,
    ) {
        val request = composer.request ?: return
        if (asking != null || files.none { it.id == request.summary.id }) return
        if (!request.reserve(connection)) return
        sent = files
        asking = request
        suspend fun give(index: Int) {
            val file = files[index]
            val result =
                machine.actions.write(connection) {
                    answerBeside(composer.id, file.request, file.details, answer(index))
                }
            if (result != null) given[file.id] = Given(connection, result)
        }
        machine.scope.launch {
            try {
                val first =
                    if (inOrder) files.indices.toList().dropLast(1) else files.indices.toList()
                coroutineScope { first.map { async { give(it) } }.awaitAll() }
                if (inOrder && first.all { given[files[it].id]?.taken == true })
                    give(files.lastIndex)
            } finally {
                settle(connection, request)
            }
        }
    }

    private fun settle(connection: Connected, first: PendingRequest) {
        val left = sent.firstOrNull { given[it.id]?.taken != true }
        val wordsTaken = given[sent.last().id]?.result is SessionResult.Success
        val request = composer.request
        val pending =
            request?.summary
                ?: composer.session()?.takeIf { it.state == SessionState.NEEDS_YOU }?.request
        if (left == null) composer.noteAnswered()
        asking = null
        if (left != null && request?.closed != true && sent.any { it.id == pending?.id })
            carry(first, left.request)
        sent = emptyList()
        first.finish(connection, given[first.summary.id]?.result, wordsTaken = wordsTaken)
        if (request != null && request !== first) arrive(request)
    }

    /** Gives a request that now stands first what became of it while it stood beside another. */
    fun arrive(request: PendingRequest) {
        if (asking != null && sent.any { it.id == request.summary.id }) return
        given[request.summary.id]?.let { request.finish(it.connection, it.result) }
    }

    /** Keeps the words of what to do instead when another of the files shown now stands first. */
    fun carry(from: PendingRequest, to: SessionRequest) {
        if (from === asking) return
        if (from.summary.id == to.id || from.summary.id !in shown || to.id !in shown) return
        val words = from.instead.draft
        if (words.text.isBlank()) return
        machine.drafts[DraftKey(machine.machineId, composer.id, to.id)] = words
        from.instead.forget()
        if (composer.request == null && !composer.shown)
            composer.request = PendingRequest(composer, to)
    }
}
