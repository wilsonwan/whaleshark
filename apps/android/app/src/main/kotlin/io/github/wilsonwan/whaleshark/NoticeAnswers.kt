package io.github.wilsonwan.whaleshark

import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.PAUSED_REFUSAL
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.watch.sessionData
import java.security.SecureRandom
import java.util.Base64
import kotlinx.coroutines.*

private const val UNLOCK = "Unlock your phone to answer."
private const val CLOSED = "This request was already answered or has ended."
private const val INPUT = "answer"
private val random = SecureRandom()

private fun String.fitsPoints(limit: Int) =
    length <= 2 * limit && codePointCount(0, length) in 1..limit

internal fun Intent.answerDestination(): NoticeDestination? {
    if (identifier?.length != 22 || NoticeAction.entries.none { it.name == action }) return null
    val machine = getStringExtra("machine") ?: return null
    val session = getStringExtra("session") ?: return null
    if (machine.length !in 1..128 || !session.fitsPoints(ProtocolLimits.MAX_ENTITY_ID_LENGTH))
        return null
    if (getStringExtra("request")?.fitsPoints(ProtocolLimits.MAX_REQUEST_ID_LENGTH) != true)
        return null
    if (
        hasExtra("choice") &&
            getStringExtra("choice")?.fitsPoints(ProtocolLimits.MAX_CHOICE_ID_LENGTH) != true
    )
        return null
    return NoticeDestination(machine, session)
}

internal class NoticeAnswers(
    private val context: Context,
    private val key: NoticeDestination,
    private val machine: MachineSessions,
    private val epoch: String,
    val summary: SessionRequest,
    private val saved: () -> Boolean,
    private val posted: () -> Boolean,
    private val render: (String?, NoticePreview?, List<NotificationCompat.Action>) -> Unit,
    private val remove: () -> Unit,
    private val answered: () -> Unit,
    private val recheck: () -> Unit,
) {
    private val keyguard = context.getSystemService(KeyguardManager::class.java)
    private val directory = machine.link.directory
    private val composer = machine.composerFor(key.id, epoch)
    private val request =
        composer.request?.takeIf { it.summary == summary }
            ?: PendingRequest(composer, summary).also { composer.request = it }
    private val tokens = mutableMapOf<String, NoticeButton>()
    private var asked: RequestDetails? = null
    private var details: RequestDetails? = null
    private var filesShown: String? = null
    private var read: Job? = null
    private var lost = false

    /** Whether an answer is on its way, so that the request may be gone before its reply. */
    var sent = false
        private set

    private var expiry: Job? = null
    @Volatile private var source: Connected? = null
    @Volatile private var cancelled = false

    fun cancel() {
        cancelled = true
        request.onClosed = null
        read?.cancel()
        expiry?.cancel()
        tokens.clear()
        asked = null
        details = null
    }

    /** What the session asks when its card is about several files. */
    private fun filesAsked() =
        directory.snapshot.value.sessionData(key.id)?.line?.takeIf { it.files != null }?.text

    private fun current(connection: Connected) =
        source === connection &&
            machine.connection === connection &&
            directory.activity.value.current &&
            !request.uncertainOn(connection) &&
            waiting()

    private fun waiting(): Boolean {
        val snapshot = directory.snapshot.value
        val row = snapshot.sessionData(key.id)
        return !cancelled &&
            saved() &&
            snapshot.cursor?.epoch == epoch &&
            row?.state == SessionState.NEEDS_YOU &&
            row.unread &&
            row.archivedAt == null &&
            row.request == summary &&
            composer.request === request &&
            !request.closed &&
            !request.timelineClosed()
    }

    fun follow() {
        if (cancelled || expiry != null) return
        request.onClosed = { if (!sent) remove() }
        request.checkTimeline()
        if (request.closed) {
            if (!sent) remove()
            return
        }
        val next = machine.connection?.takeIf { directory.activity.value.current && saved() }
        if (source === next) {
            val held = asked ?: return
            if (next != null && !request.busy && filesAsked() != filesShown) show(held)
            return
        }
        read?.cancel()
        if (next == null && details is RequestDetails.Questions) render(null, null, emptyList())
        else if (!lost && (source != null || details != null)) show()
        source = next
        if (next == null || !current(next)) return
        asked = null
        read = machine.scope.launch { readDetails(next) }
    }

    private suspend fun readDetails(connection: Connected, retry: Boolean = false) {
        var pause = if (retry) 1000L else 0L
        while (current(connection)) {
            delay(pause)
            if (!current(connection)) return
            val result = machine.actions.requestDetails(key.id, summary)
            if (result is SessionResult.Success) {
                if (current(connection)) show(result.value)
                return
            }
            pause = (pause * 2).coerceIn(1000L, 30_000L)
        }
    }

    private fun show(value: RequestDetails? = null, status: String? = null) {
        tokens.clear()
        lost = status == LOST_ANSWER
        if (value != null) asked = value
        filesShown = filesAsked()
        val preview =
            filesShown?.takeIf { value != null }?.let { NoticePreview(it, it, emptyList()) }
                ?: value?.noticePreview()
        details = value?.takeIf { !preview?.buttons.isNullOrEmpty() }
        render(status, preview, preview?.buttons.orEmpty().map(::action))
    }

    private fun action(button: NoticeButton): NotificationCompat.Action {
        val token =
            Base64.getUrlEncoder()
                .withoutPadding()
                .encodeToString(ByteArray(16).also(random::nextBytes))
        tokens[token] = button
        val intent =
            Intent(context, WatchService::class.java)
                .setIdentifier(token)
                .setAction(button.action.name)
                .putExtra("machine", key.machine)
                .putExtra("session", key.id)
                .putExtra("request", summary.id)
        button.choice?.let { intent.putExtra("choice", it) }
        val reply = button.action == NoticeAction.REPLY
        val flags = if (reply) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
        val pending =
            PendingIntent.getForegroundService(
                context,
                0,
                intent,
                PendingIntent.FLAG_ONE_SHOT or flags,
            )
        val builder =
            NotificationCompat.Action.Builder(0, button.label, pending)
                .setAuthenticationRequired(true)
                .setAllowGeneratedReplies(false)
        if (reply)
            builder.addRemoteInput(RemoteInput.Builder(INPUT).setLabel("Your answer").build())
        return builder.build()
    }

    fun accept(intent: Intent) {
        val button = tokens[intent.identifier] ?: return
        if (
            intent.action != button.action.name ||
                intent.getStringExtra("choice") != button.choice ||
                intent.getStringExtra("request") != summary.id
        )
            return
        val connection = source?.takeIf(::current)
        val held = details ?: return
        if (!posted() || (connection == null && !waiting())) return show()
        if (request.busy) return show(held.takeIf { connection != null })
        tokens.clear()
        fun reject(message: String) = if (connection != null) show(held, message) else show()
        if (keyguard.isDeviceLocked) return reject(UNLOCK)
        val paused = request.pause?.holds == true
        val answer =
            if (button.choice != null) Answer.Approval(button.choice)
            else {
                val input = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(INPUT) ?: ""
                if (
                    input.length > 2 * ProtocolLimits.MAX_WRITTEN_LENGTH ||
                        Character.codePointCount(input, 0, input.length) >
                            ProtocolLimits.MAX_WRITTEN_LENGTH
                )
                    return reject("Answers are limited to 10,000 characters.")
                val text = input.toString()
                if (text.isBlank()) return reject("Write an answer to send it.")
                if ((connection == null || paused) && held is RequestDetails.Questions)
                    request.keepReply(held, text)
                Answer.Questions(listOf(QuestionAnswer(emptyList(), text)))
            }
        if (paused) return reject(PAUSED_REFUSAL)
        if (connection == null) return show()
        if (!request.reserve(connection)) return
        read =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                var result: SessionResult<Unit>? = null
                var locked = false
                try {
                    show(status = "Sending…")
                    if (cancelled) return@launch
                    val fresh = machine.actions.requestDetails(key.id, summary)
                    if (fresh is SessionResult.Success && current(connection)) {
                        read = null
                        result =
                            machine.actions.write(connection) {
                                if (fresh.value != held) return@write null
                                request.pauseFailure()?.let {
                                    return@write it
                                }
                                answerNotice(key.id, summary, fresh.value, button, answer) {
                                    if (!current(connection) || !posted()) false
                                    else {
                                        locked = keyguard.isDeviceLocked
                                        sent = !locked
                                        sent
                                    }
                                }
                            }
                    }
                } finally {
                    if (
                        !locked &&
                            (sent || !keyguard.isDeviceLocked) &&
                            result !is SessionResult.Success &&
                            held is RequestDetails.Questions
                    ) {
                        val text = (answer as? Answer.Questions)?.answers?.singleOrNull()?.written
                        if (text != null) request.keepReply(held, text)
                    }
                    request.finish(connection, result, notify = false, choice = button.choice)
                }
                if (cancelled) return@launch
                if (result is SessionResult.Success) return@launch answered()
                if (sent) {
                    sent = false
                    recheck()
                    if (cancelled) return@launch
                }
                if (
                    result is SessionResult.Failure &&
                        result.replyLost &&
                        machine.connection == null
                ) {
                    show(status = LOST_ANSWER)
                    return@launch
                }
                if (source !== connection) return@launch
                when {
                    result is SessionResult.Failure &&
                        (result.code == ErrorCodes.REQUEST_CLOSED ||
                            result.code == ErrorCodes.NOT_FOUND) -> {
                        show(status = CLOSED)
                        if (cancelled) return@launch
                        expiry =
                            machine.scope.launch {
                                delay(10_000)
                                remove()
                            }
                    }
                    result is SessionResult.Failure && result.replyLost ->
                        show(status = LOST_ANSWER)
                    !current(connection) -> show()
                    locked -> show(held, UNLOCK)
                    result is SessionResult.Failure ->
                        show(
                            held,
                            cutMessage(result.message).ifBlank { "The answer could not be sent." },
                        )
                    else -> {
                        asked = null
                        show()
                        readDetails(connection, retry = true)
                    }
                }
            }
    }
}

internal suspend fun SessionActions.Writes.answerNotice(
    session: String,
    summary: SessionRequest,
    details: RequestDetails,
    button: NoticeButton,
    answer: Answer,
    canSend: () -> Boolean,
): SessionResult<Unit>? {
    if (button !in details.noticePreview().buttons || !answer.matches(details)) return null
    if ((answer as? Answer.Approval)?.choice != button.choice || !canSend()) return null
    return answer(session, summary, answer)
}
