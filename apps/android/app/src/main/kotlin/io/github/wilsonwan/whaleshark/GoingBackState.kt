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
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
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

    /** Whether an answer of the server is awaited. */
    var busy by mutableStateOf(false)
        private set

    var question by mutableStateOf<LostFilesQuestion?>(null)
        private set

    /** The new session that waits to be shown. */
    var copied by mutableStateOf<String?>(null)
        private set

    private var unanswered: Job? = null

    suspend fun load(connection: Connected): Map<String, MessagePoint>? {
        if (GOING_BACK !in connection.features) return emptyMap()
        val result = machine.actions.goingBack.points(connection, session)
        return if (result is SessionResult.Success) result.value.associateBy { it.item } else null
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

    private suspend fun refreshHistory() {
        val store = machine.timeline.value ?: return
        if (store.session == session && store.snapshot.value.detached) store.returnToLatest()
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
                refreshHistory()
                done()
            } else
                question = LostFilesQuestion(undoes, files) { change(undoes, it, ask, lost, done) }
        }
    }

    /** Gives up on a reply that was lost, as a newer step decided what the conversation holds. */
    fun stopWaiting() {
        unanswered?.cancel()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun listedAfter(item: String, undone: ReturnedMessage?): List<String>? =
        combine(machine.link.state, machine.link.directory.activity) { state, activity ->
                (state as? Connected)?.takeIf { activity.current }
            }
            .distinctUntilChanged()
            .mapLatest { connection ->
                connection?.let {
                    val listed =
                        withTimeoutOrNull(leavingTime) {
                            var listed = listedAfter(it, item, undone)
                            while (listed == null) {
                                delay(leavingPause)
                                listed = listedAfter(it, item, undone)
                            }
                            listed
                        }
                    Result.success(listed)
                }
            }
            .filterNotNull()
            .first()
            .getOrNull()

    private suspend fun listedAfter(
        connection: Connected,
        item: String,
        undone: ReturnedMessage?,
    ): List<String>? {
        val points = machine.actions.goingBack.points(connection, session)
        if (points !is SessionResult.Success) return null
        val row = machine.link.directory.snapshot.value.session(session)?.data
        val wentBack = (row as? EntityData.Session)?.wentBack != null
        val listed = points.value.map { it.item }
        return listed.takeIf {
            if (undone == null) item !in it && (wentBack || it.isNotEmpty())
            else !wentBack && (item in it || isLongAgo(undone, it))
        }
    }

    /** Whether the message is back, but so far up that the list of the newest leaves it out. */
    private fun isLongAgo(undone: ReturnedMessage, listed: List<String>) =
        listed.size == ProtocolLimits.MAX_SESSION_POINTS && undone.previous !in listed

    /** Whether the answer to a newer step is awaited, which may decide what the box holds. */
    private fun newerStep() = busy || machine.drafts.outbox[key].any { it.replaces != null }

    private fun reconcile(
        item: String,
        undone: ReturnedMessage?,
        failure: SessionResult.Failure,
        done: (String?) -> Unit,
    ) {
        val box = machine.composer?.takeIf { it.id == session }
        stopWaiting()
        unanswered =
            machine.scope.launch {
                val listed = listedAfter(item, undone) ?: return@launch
                refreshHistory()
                snapshotFlow { machine.drafts.protected(key) || newerStep() }.first { !it }
                done(listed.lastOrNull())
                if (box?.failure == failure.displayMessage()) box.failure = null
            }
    }

    /** Takes the message and all after it out of the conversation, and its words to the box. */
    fun goBack(
        item: String,
        message: ItemContent.User,
        messageIds: Set<String>,
        files: LostFilesAnswer? = null,
    ) {
        val row = machine.link.directory.snapshot.value.session(session)?.data
        val alreadyBack = (row as? EntityData.Session)?.wentBack != null
        var previous = messageIds.takeWhile { it != item }.lastOrNull()
        val removed = messageIds.dropWhile { it != item }
        fun take(previous: String?) {
            val earlier = machine.drafts.returnedMessage(key)
            if (alreadyBack && earlier != null && earlier.previous == messageIds.lastOrNull())
                machine.drafts.takeBack(key)
            if (machine.drafts.replaces(key) in removed) machine.drafts.finishReplacement(key)
            machine.drafts.giveBack(key, message.asDraft(), item, previous)
            moveCaret()
        }
        change(
            undoes = false,
            files,
            { on, answer ->
                val result = machine.actions.goingBack.goBack(on, session, item, answer)
                if (
                    result is SessionResult.Success &&
                        result.value.lost == null &&
                        messageIds.firstOrNull() == item
                )
                    previous = load(on)?.keys?.lastOrNull()
                result
            },
            { reconcile(item, null, it, ::take) },
            { take(previous) },
        )
    }

    fun undo() {
        val returned = machine.drafts.returnedMessage(key)
        fun takeBack() {
            if (machine.drafts.returnedMessage(key) === returned) machine.drafts.takeBack(key)
        }
        var matches = false
        change(
            undoes = true,
            null,
            { on, answer ->
                if (returned != null) {
                    val points = load(on)
                    matches = points != null && points.keys.lastOrNull() == returned.previous
                }
                machine.actions.goingBack.undo(on, session, answer)
            },
            { failure ->
                if (matches && returned?.item != null)
                    reconcile(returned.item, returned, failure) { takeBack() }
            },
        ) {
            if (matches) takeBack()
        }
    }

    private fun moveCaret() {
        val box = machine.composer?.takeIf { it.id == session } ?: return
        if (box.replacing == null) box.input.moveCaret(box.draft.text.length)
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
