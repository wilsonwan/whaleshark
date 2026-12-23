package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.connection.serverText
import io.github.wilsonwan.whaleshark.dictation.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import kotlin.math.sqrt
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal fun String.dictationMessage() = cutMessage(serverText(this).oneLine())

internal data class DictationPlace(val project: String, val agent: String?)

private const val LEVELS_PER_CHUNK = 4
private const val MAX_LEVELS = 64

private const val LOUD = 6000f

internal fun ShortArray.levels(): List<Float> =
    asList().chunked((size / LEVELS_PER_CHUNK).coerceAtLeast(1)).map { part ->
        val power = part.sumOf { it.toDouble() * it } / part.size
        sqrt(sqrt(power).toFloat() / LOUD).coerceIn(0f, 1f)
    }

/** A message box that takes dictated text. */
internal interface Dictated {
    val machine: MachineSessions
    val input: MessageInput
    var draft: Draft
    var failure: String?
    var cleanUpFailure: String?
    val reserved: Boolean
    val sending: Boolean
    val shown: Boolean

    /** Null once the box takes no more text. */
    val place: DictationPlace?
}

internal val Dictated.dictating
    get() = machine.dictation.locked(this)

private fun Dictated.live(connection: Connected) = place?.takeIf {
    shown && machine.connection === connection
}

internal class ComposerDictation(private val machine: MachineSessions) {
    private val calls = machine.actions.dictation
    private var source: Connected? = null
    private var events: Job? = null
    private var subscription: Deferred<String?>? = null
    private var press = 0L
    private var settings by mutableStateOf<DictationState?>(null)
    private var waiting by mutableStateOf<Dictated?>(null)
    private var offered by mutableStateOf<Dictated?>(null)

    private class Download(val id: String) {
        var pending = true
    }

    private var downloading by mutableStateOf<Download?>(null)
    private var cancelled: Pair<String, Dictated>? = null
    private var active by mutableStateOf<Attempt?>(null)
    val busy
        get() = waiting != null || active != null

    fun locked(owner: Dictated) = waiting === owner || current(owner) != null

    fun current(owner: Dictated) = active?.takeIf { it.owner === owner }

    private val busyMessage
        get() = "Another dictation is running on ${machine.name}.".dictationMessage()

    private val lost
        get() = "Lost the connection to ${machine.name}. Dictation stopped.".dictationMessage()

    fun observe() {
        if (source !== machine.connection) {
            events?.cancel()
            events = null
            subscription = null
            source = null
            settings = null
            offered = null
            downloading = null
            cancelled = null
            waiting?.failure = lost
            waiting = null
            active?.recording?.cancel(lost)
        }
        waiting?.let {
            if (!it.shown || it.place == null) waiting = null
        }
        active?.let {
            if (!it.valid()) it.recording.cancel() else if (!it.owner.shown) leave(it.owner)
        }
    }

    fun stop(owner: Dictated) {
        if (waiting === owner) waiting = null
        current(owner)?.recording?.stop()
    }

    fun leave(owner: Dictated) {
        (owner as? ComposerState)?.conversation?.let {
            return it.left()
        }
        if (waiting === owner) waiting = null
        current(owner)?.recording?.stop()
    }

    fun shutdown() {
        waiting = null
        active?.recording?.cancel()
    }

    fun cancel(owner: Dictated) {
        if (waiting === owner) waiting = null
        current(owner)?.recording?.cancel()
    }

    private fun update(state: DictationState) {
        settings = state
        downloading?.let { request ->
            val status = state.models.find { it.id == request.id }?.download?.state
            if (status == "downloading") request.pending = false
            else if (!request.pending || status == null || status == "ready") downloading = null
        }
        if (selected()?.download?.state == "ready") offered = null
    }

    private fun selected() = settings?.let { s -> s.models.find { it.id == s.model } }

    fun offer(owner: Dictated) = selected()?.takeIf { offered === owner }

    fun ours(model: DictationModel) = downloading?.id == model.id

    fun download(owner: Dictated, model: DictationModel, cancel: Boolean) {
        val connection = source ?: return
        if (
            connection !== machine.connection ||
                owner.live(connection) == null ||
                offer(owner) !== model
        )
            return
        if (cancel) {
            if (!ours(model)) return
        } else {
            if (ours(model) || model.download.state == "downloading") return
            downloading = Download(model.id)
        }
        val request = downloading ?: return
        machine.scope.launch {
            val result =
                if (cancel) calls.cancelDownload(connection, model.id)
                else calls.download(connection, model.id)
            if (source !== connection || downloading !== request) return@launch
            if (!cancel) request.pending = false
            if (result is Failure) {
                if (!cancel) downloading = null
                owner.failure = result.message.dictationMessage()
            } else if (cancel) downloading = null
        }
    }

    fun toggle(
        owner: Dictated,
        connection: Connected,
        microphone: Microphone,
        visible: () -> Boolean,
    ) {
        if (connection !== machine.connection || "dictation" !in connection.features) return
        if (locked(owner)) return stop(owner)
        if (busy || !eligible(owner, connection) || !visible()) return
        owner.failure = null
        offered = null
        if (machine.closing()) {
            owner.failure = CLOSING
            return
        }
        val token = ++press
        waiting = owner
        owner.input.dismiss()
        owner.input.invalidatePicker()
        if (source !== connection) {
            observeConnection(connection)
        }
        val subscribed =
            subscription
                ?: machine.scope
                    .async {
                        when (val result = calls.subscribe(connection)) {
                            is Success -> {
                                if (source === connection && settings == null) update(result.value)
                                null
                            }
                            is Failure -> result.message.dictationMessage()
                        }
                    }
                    .also { subscription = it }
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val failure = subscribed.await()
            if (waiting !== owner || source !== connection || token != press) return@launch
            waiting = null
            if (failure != null) {
                subscription = null
                owner.failure = failure
                return@launch
            }
            if (!eligible(owner, connection) || !visible()) return@launch
            val state = settings ?: return@launch
            val place = owner.live(connection) ?: return@launch
            val engine =
                dictationEngine(
                    machine.dictationEngine(),
                    state,
                    "dictation-engines" in connection.features,
                )
            val local = (engine ?: state.provider) == LOCAL_ENGINE
            when {
                state.dictating -> owner.failure = busyMessage
                local && selected() == null -> owner.failure = "No dictation model is available."
                local && selected()?.download?.state != "ready" -> offered = owner
                local && state.engineFailure != null ->
                    owner.failure =
                        state.engineFailure.orEmpty().dictationMessage().ifBlank {
                            "Dictation failed."
                        }
                else -> {
                    val attempt =
                        Attempt(owner, connection, place.agent, engine ?: state.provider, engine)
                    active = attempt
                    if (engine != null && (owner as? ComposerState)?.conversation == null)
                        attempt.moved = machine.movedSpeech(engine)
                    attempt.start(microphone, place.project, state.cleanUp != null)
                }
            }
        }
    }

    private fun eligible(owner: Dictated, connection: Connected): Boolean {
        return owner.live(connection) != null &&
            !owner.reserved &&
            !owner.sending &&
            owner.draft.attempted == null
    }

    private fun observeConnection(connection: Connected) {
        events?.cancel()
        subscription = null
        settings = null
        source = connection
        events =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.events.collect { raw ->
                    if (machine.connection !== connection || source !== connection) return@collect
                    when (val value = readDictationEvent(raw)) {
                        is DictationEvent.Changed -> update(value.state)
                        is DictationEvent.Recording -> {
                            val previous = cancelled
                            if (previous != null && previous.first == value.dictation) {
                                if (value is DictationEvent.Ended) {
                                    cancelled = null
                                    value.cleanUp?.failure?.let {
                                        previous.second.cleanUpFailure = it.dictationMessage()
                                    }
                                }
                            } else active?.recording?.receive(value)
                        }
                        null -> Unit
                    }
                }
            }
    }

    @Stable
    inner class Attempt(
        val owner: Dictated,
        private val connection: Connected,
        private val agent: String?,
        provider: String,
        engine: String?,
    ) {
        private var expected = owner.draft
        private val insertion =
            owner.input.value.selection.let { Insertion(expected.text, it.start, it.end) }
        val since = machine.clock.markNow()
        var finishing by mutableStateOf(false)
        var model by mutableStateOf(if (provider == "local") "" else "cloud.$provider")
        var notice by mutableStateOf<String?>(null)
        var moved by mutableStateOf<String?>(null)
        var preview by mutableStateOf<DictationEvent.Preview?>(null)
        private var liveText = false
        private val loudness = MutableStateFlow(emptyList<Float>())

        /** How loud the last moments were, from 0 to 1, with the newest last. */
        val levels = loudness.asStateFlow()

        fun start(microphone: Microphone, project: String, cleanUp: Boolean) =
            recording.start(
                { chunk, failed ->
                    microphone.start(
                        { samples ->
                            loudness.update { (it + samples.levels()).takeLast(MAX_LEVELS) }
                            chunk(samples)
                        },
                        failed,
                    )
                },
                project,
                agent.takeIf { cleanUp },
            )

        val recording =
            Recording(
                machine.scope,
                calls,
                connection,
                listening = {
                    if (cancelled?.first == it.dictation) cancelled = null
                    model = it.model
                    liveText = it.liveText
                },
                finishing = {
                    finishing = true
                    if (it != null) owner.failure = it
                },
                event = ::receive,
                closed = ::ended,
                cancelling = { if (source === connection) cancelled = it to owner },
                engine = engine,
            )

        fun valid() = owner.place != null && owner.draft === expected && !owner.reserved

        private fun receive(value: DictationEvent.Recording) {
            if (!valid()) return recording.cancel()
            when (value) {
                is DictationEvent.Notice -> {
                    model = "local"
                    notice = value.text.dictationMessage()
                }
                is DictationEvent.Preview ->
                    if (liveText && value.piece == insertion.next)
                        preview = value.takeUnless {
                            it.committed.isEmpty() && it.tentative.isEmpty()
                        }
                is DictationEvent.Text -> {
                    if (value.piece < insertion.next) return
                    if (value.piece > insertion.next)
                        return recording.cancel("A piece of dictation is missing.")
                    preview = null
                    apply(insertion.insert(value.text))
                }
                is DictationEvent.Revised -> insertion.revise(value.piece, value.text)?.let(::apply)
                is DictationEvent.Ended -> Unit
            }
        }

        private fun apply(edit: Insertion.Edit) {
            val next = expected.edit(edit.text, ProtocolLimits.MAX_MESSAGE_LENGTH)
            next.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)?.let {
                return recording.cancel(it)
            }
            owner.draft = next
            if (owner.draft !== next)
                return recording.cancel("All draft slots are busy. Try again.")
            expected = next
            owner.input.moveCaret(edit.caret)
        }

        private fun ended(message: String?, code: String?, end: DictationEvent.Ended?) {
            active = null
            preview = null
            end?.cleanUp?.failure?.let { owner.cleanUpFailure = it.dictationMessage() }
            when {
                connection !== machine.connection -> owner.failure = lost
                code == "dictation_busy" -> owner.failure = busyMessage
                code == "cloud_consent_needed" || code == "cloud_key_missing" ->
                    owner.failure = "Finish cloud dictation setup in Settings, Dictation."
                code == "model_missing" && settings?.provider == "local" && selected() != null ->
                    offered = owner
                message != null -> owner.failure = message.dictationMessage()
                end?.reason == "limit" -> owner.failure = "Dictation stops after 10 minutes."
                end?.reason == "failed" || end?.reason == "too_slow" ->
                    owner.failure = end.message?.dictationMessage() ?: "Dictation failed."
            }
        }
    }
}
