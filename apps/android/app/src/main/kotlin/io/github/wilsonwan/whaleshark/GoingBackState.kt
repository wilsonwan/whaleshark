package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.GOING_BACK
import io.github.wilsonwan.whaleshark.protocol.GoneBack
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.LostFiles
import io.github.wilsonwan.whaleshark.protocol.LostFilesAnswer
import io.github.wilsonwan.whaleshark.protocol.MessagePoint
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Files that the agent did not change, which the person decides on. */
internal class LostFilesQuestion(
    val undoes: Boolean,
    val lost: LostFiles,
    val answer: (LostFilesAnswer) -> Unit,
)

private val listingTime = 10.seconds
private val leavingTime = 60.seconds
private val leavingPause = 2.seconds

/** What can be done from the messages of a [session], and what was done last. */
internal class GoingBackState(private val machine: MachineSessions, private val session: String) {
    private val key = DraftKey(machine.machineId, session)

    /** By the id of the message. */
    var points by mutableStateOf<Map<String, MessagePoint>>(emptyMap())
        private set

    /** Whether an answer of the server is awaited. */
    var busy by mutableStateOf(false)
        private set

    var question by mutableStateOf<LostFilesQuestion?>(null)
        private set

    /** The new session that waits to be shown. */
    var copied by mutableStateOf<String?>(null)
        private set

    private var words: Draft? = null
    private var unanswered: Job? = null

    suspend fun load(connection: Connected) {
        if (GOING_BACK !in connection.features) {
            points = emptyMap()
            return
        }
        val result = machine.actions.goingBack.points(connection, session)
        if (result is SessionResult.Success) points = result.value.associateBy { it.item }
    }

    fun dismissQuestion() {
        question = null
    }

    fun showedCopy() {
        copied = null
    }

    private fun fail(result: SessionResult.Failure) {
        machine.composer?.takeIf { it.id == session }?.failure = result.displayMessage()
    }

    private fun <T> call(
        ask: suspend (Connected) -> SessionResult<T>,
        lost: (SessionResult.Failure) -> Unit = {},
        done: suspend (T) -> Unit,
    ) {
        val connection = machine.connection
        if (busy || connection == null || machine.drafts.protected(key)) return
        busy = true
        question = null
        machine.composer?.takeIf { it.id == session }?.failure = null
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                when (val result = ask(connection)) {
                    is SessionResult.Failure -> {
                        fail(result)
                        if (result.replyLost) lost(result)
                    }
                    is SessionResult.Success -> done(result.value)
                }
            } finally {
                busy = false
            }
        }
    }

    private fun change(
        undoes: Boolean,
        answer: LostFilesAnswer?,
        ask: suspend (Connected, LostFilesAnswer?) -> SessionResult<GoneBack>,
        lost: (SessionResult.Failure) -> Unit = {},
        done: () -> Unit,
    ) {
        call({ ask(it, answer) }, lost) { result ->
            val files = result.lost
            if (files == null) {
                stopWaiting()
                done()
            } else
                question = LostFilesQuestion(undoes, files) { change(undoes, it, ask, lost, done) }
        }
    }

    /** Gives up on a reply that was lost, as a newer step decided what the conversation holds. */
    fun stopWaiting() {
        unanswered?.cancel()
    }

    /** The messages that are listed once [item] left, or null when it stays. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun listedWithout(item: String): Set<String>? =
        combine(machine.link.state, machine.link.directory.activity) { state, activity ->
                (state as? Connected)?.takeIf { activity.current }
            }
            .distinctUntilChanged()
            .mapLatest { connection ->
                connection?.let {
                    val listed =
                        withTimeoutOrNull(leavingTime) {
                            var listed = listedWithout(it, item)
                            while (listed == null) {
                                delay(leavingPause)
                                listed = listedWithout(it, item)
                            }
                            listed
                        }
                    Result.success(listed)
                }
            }
            .filterNotNull()
            .first()
            .getOrNull()

    private suspend fun listedWithout(connection: Connected, item: String): Set<String>? {
        val points = machine.actions.goingBack.points(connection, session)
        if (points !is SessionResult.Success) return null
        val row = machine.link.directory.snapshot.value.session(session)?.data
        val wentBack = (row as? EntityData.Session)?.wentBack != null
        val listed = points.value.mapTo(HashSet()) { it.item }
        return listed.takeIf { item !in it && (wentBack || it.isNotEmpty()) }
    }

    /** Whether the answer to a newer step is awaited, which may decide what the box holds. */
    private fun newerStep() = busy || machine.drafts.outbox[key].any { it.replaces != null }

    private fun takeLater(item: String, message: ItemContent.User, failure: SessionResult.Failure) {
        val box = machine.composer?.takeIf { it.id == session }
        stopWaiting()
        unanswered =
            machine.scope.launch {
                val listed = listedWithout(item) ?: return@launch
                snapshotFlow { machine.drafts.protected(key) || newerStep() }.first { !it }
                val edited = machine.drafts.replaces(key)
                if (edited != null && edited !in listed) machine.drafts.endEdit(key)
                take(message)
                if (box?.failure == failure.displayMessage()) box.failure = null
            }
    }

    private fun take(message: ItemContent.User) {
        words?.let { machine.drafts.takeBack(key, it) }
        words = message.asDraft().also { machine.drafts.giveBack(key, it) }
        if (machine.drafts.replaces(key) == null) moveCaret()
    }

    /** Takes the message and all after it out of the conversation, and its words to the box. */
    fun goBack(item: String, message: ItemContent.User) {
        change(
            undoes = false,
            null,
            { on, answer -> machine.actions.goingBack.goBack(on, session, item, answer) },
            { takeLater(item, message, it) },
        ) {
            if (machine.drafts.replaces(key) != null) machine.drafts.dropEdit(key)
            take(message)
        }
    }

    fun undo() {
        change(
            undoes = true,
            null,
            { on, answer -> machine.actions.goingBack.undo(on, session, answer) },
        ) {
            words?.let { machine.drafts.takeBack(key, it) }
            words = null
            moveCaret()
        }
    }

    private fun moveCaret() {
        val box = machine.composer?.takeIf { it.id == session } ?: return
        box.input.moveCaret(box.draft.text.length)
    }

    /** Makes a session that goes on from the answer to the message, and shows it. */
    fun copy(item: String) {
        call({ machine.actions.goingBack.copy(it, session, item) }) { id ->
            val listed =
                withTimeoutOrNull(listingTime) {
                    machine.link.directory.snapshot.first { it.session(id) != null }
                }
            if (listed != null && machine.selected.value == session) copied = id
        }
    }
}
