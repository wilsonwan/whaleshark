package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.connection.serverText
import io.github.wilsonwan.whaleshark.dictation.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import kotlin.math.sqrt
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeSource
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

internal fun String.dictationMessage() = cutMessage(serverText(this).oneLine())

internal data class DictationPlace(val project: String, val agent: String?, val base: Base? = null)

private const val LEVELS_PER_CHUNK = 4
private const val MAX_LEVELS = 64

/** Many keyboards leave the last word composing until a space, so a pause has to end it. */
private val COMPOSING_PAUSE = 1.seconds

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
    val canDictate: Boolean
        get() = !reserved && !sending && draft.attempted == null

    /** The voice conversation running in this message box, or null. */
    var conversation: VoiceConversation?

    /** Null once the box takes no more text. */
    val place: DictationPlace?
}

internal val Dictated.dictating
    get() = machine.dictation.locked(this)

/** Whether the message goes out once the words are written. */
internal val Dictated.sendsWhenWritten
    get() = machine.dictation.current(this)?.send != null

private fun unsent(problem: String) =
    (if (problem.last() in ".!?") problem else "$problem.") + " Nothing was sent."

private const val NOTHING_UNDERSTOOD = "Nothing was understood, so nothing was sent."

private fun Dictated.live(connection: Connected) = place?.takeIf {
    shown && machine.connection === connection
}

private val WISH_HOLDS = 30.seconds

internal class ComposerDictation(private val machine: MachineSessions) {
    var missing by mutableStateOf<SpeechProblem?>(null)
        private set

    var phoneFailure by mutableStateOf<String?>(null)
        private set

    private var target = machine
    private var home: Connected? = null
    private var chosen = LOCAL_ENGINE
    private var source: Connected? = null
    private var events: Job? = null
    private var subscription: Deferred<String?>? = null
    private var press = 0L
    private var settings by mutableStateOf<DictationState?>(null)
    private var waiting by mutableStateOf<Dictated?>(null)
    private var preparingConversation = false
    private var reader by mutableStateOf<ReadAloudState?>(null)

    private var sheet by mutableStateOf<FirstTalk?>(null)

    /** What the last press still needs, or null. */
    var firstTalk: FirstTalk?
        get() = sheet
        private set(value) {
            sheet?.close()
            sheet = value
        }

    private var talkReady by mutableStateOf<FirstTalk?>(null)
    private var phoneSpeaks = false
    private var unready: Dictated? = null
    private var cancelled: Pair<String, Dictated>? = null
    private var active by mutableStateOf<Attempt?>(null)
    val busy
        get() = waiting != null || active != null

    fun locked(owner: Dictated) = waiting === owner || current(owner) != null

    fun owns(input: MessageInput) = waiting?.input === input || active?.owner?.input === input

    fun current(owner: Dictated) = active?.takeIf { it.owner === owner }

    var enabled by mutableStateOf(true)
        private set

    fun enable(value: Boolean) {
        enabled = value
        if (value) return
        dropWish()
        if (firstTalk?.conversation == false) firstTalk = null
        if (talkReady?.conversation == false) talkReady = null
        if (!preparingConversation) endWait()
        active?.takeUnless { it.talking }?.let { cancel(it.owner) }
    }

    private val added = { key: DraftKey, before: Draft ->
        active?.takeIf { it.owner.input.writes(key) }?.edited(before, null) ?: Unit
    }

    init {
        machine.drafts.onAdded[machine.machineId] = added
    }

    fun edited(input: MessageInput, before: Draft, cursor: Int?) {
        active?.takeIf { it.owner.input === input }?.edited(before, cursor)
    }

    fun committed(input: MessageInput) =
        active?.takeIf { it.owner.input === input }?.committed() == true

    private var onEnd: (() -> Unit)? = null

    fun deferUntilDone(owner: Dictated, action: () -> Unit): Boolean {
        if (!locked(owner)) return false
        current(owner)?.send = null
        onEnd = action
        return true
    }

    private fun finishDeferred() {
        val action = onEnd
        onEnd = null
        action?.invoke()
    }

    private fun endWait() {
        if (waiting == null) return
        waiting = null
        finishDeferred()
    }

    private val busyMessage
        get() = "Another dictation is running on ${target.name}.".dictationMessage()

    private val lost
        get() =
            "Lost the connection to ${if (home !== machine.connection) machine.name else target.name}. Dictation stopped."
                .dictationMessage()

    fun observe() {
        if (home !== machine.connection || source !== target.connection) {
            events?.cancel()
            events = null
            subscription = null
            source = null
            settings = null
            reader = null
            firstTalk?.owner?.failure = lost
            firstTalk = null
            talkReady = null
            cancelled = null
            waiting?.failure = lost
            endWait()
            active?.recording?.cancel(lost)
            target = machine
            home = machine.connection
        }
        waiting?.let {
            if (!it.shown || it.place == null) endWait()
        }
        active?.let {
            if (!it.valid()) it.invalidate() else if (!it.owner.shown) leave(it.owner)
        }
    }

    fun stop(owner: Dictated) {
        if (waiting === owner) endWait()
        current(owner)?.stop()
    }

    /** Ends with the words in the draft, even if sending was already requested. */
    fun keepWords(owner: Dictated) {
        if (wished?.owner === owner) wished = null
        closeFirstTalk(owner)
        current(owner)?.send = null
        stop(owner)
    }

    /**
     * Ends the dictation and calls [send] once the words are written. It is not called when nothing
     * was understood, when writing them failed or after [cancel]. It returns false when it could
     * not send.
     */
    fun finishAndSend(owner: Dictated, send: () -> Boolean) {
        if (waiting === owner) {
            endWait()
            owner.failure = NOTHING_UNDERSTOOD
        }
        val attempt = current(owner) ?: return
        if (onEnd == null && attempt.send == null) attempt.sendTo(owner.place, send)
        attempt.stop()
    }

    /** Ends the dictation and calls [close] then, also when nothing was heard. */
    fun finishAndClose(owner: Dictated, close: () -> Unit) {
        if (waiting === owner) endWait()
        val attempt = current(owner) ?: return close()
        if (onEnd == null && attempt.send == null) attempt.close = close
        attempt.stop()
    }

    /** Dictation asked for before the message box could start it. */
    private class Wish(val owner: Dictated, val text: String) {
        val since = TimeSource.Monotonic.markNow()
    }

    private var wished by mutableStateOf<Wish?>(null)

    fun wish(owner: Dictated) {
        if (enabled) wished = Wish(owner, owner.draft.text)
    }

    /** False too once the person typed instead or a long time passed. */
    fun wishes(owner: Dictated) =
        wished?.let {
            it.owner === owner && it.text == owner.draft.text && it.since.elapsedNow() < WISH_HOLDS
        } == true

    fun dropWish() {
        wished = null
    }

    fun leave(owner: Dictated) {
        if (wished?.owner === owner) wished = null
        owner.conversation?.let {
            return it.left()
        }
        if (waiting === owner) endWait()
        current(owner)?.let { if (it.onPhone) it.cancel() else it.stop() }
    }

    fun shutdown() {
        endWait()
        active?.let { cancel(it.owner) }
        machine.drafts.onAdded.remove(machine.machineId, added)
    }

    fun cancel(owner: Dictated) {
        if (waiting === owner) endWait()
        current(owner)?.cancel()
    }

    private fun update(state: DictationState) {
        settings = state
        firstTalk?.look()
    }

    private fun selected() = settings?.let { s -> s.models.find { it.id == s.model } }

    /** Whether the last dictation of [owner] needs the cloud service set up first. */
    fun needsSetUp(owner: Dictated) = unready === owner

    /** Takes away what was asked for the first dictation. A download that runs goes on. */
    fun closeFirstTalk(owner: Dictated) {
        if (firstTalk?.owner === owner) firstTalk = null
        if (talkReady?.owner === owner) talkReady = null
    }

    fun ready(owner: Dictated, conversation: Boolean) =
        talkReady?.let { it.owner === owner && it.conversation == conversation } == true

    /** Whether to start now. It is true once. */
    fun takeReady(owner: Dictated, conversation: Boolean) =
        ready(owner, conversation).also { if (it) talkReady = null }

    private fun ask(
        owner: Dictated,
        connection: Connected,
        needs: TalkNeeds,
        conversation: Boolean = false,
        joins: Boolean = true,
    ) {
        talkReady = null
        firstTalk =
            FirstTalk(
                owner,
                target,
                connection,
                conversation,
                needs,
                { settings },
                { reader?.model },
                joins,
            ) {
                if (firstTalk === it) {
                    firstTalk = null
                    talkReady = it
                }
            }
    }

    private fun modelMissing(owner: Dictated, connection: Connected, joins: Boolean) {
        if (owner.conversation == null) ask(owner, connection, TalkNeeds.MODEL, joins = joins)
        else owner.failure = "The speech model is missing on ${target.name}.".dictationMessage()
    }

    /** Where speech becomes text, or null to leave it to the server. */
    private fun engine(connection: Connected, state: DictationState) =
        dictationEngine(
            chosen,
            state,
            "dictation-engines" in connection.features,
        )

    private fun lacksModel(connection: Connected, state: DictationState) =
        (engine(connection, state) ?: state.provider) == LOCAL_ENGINE &&
            selected()?.let { it.download.state != "ready" } == true

    /** The newest state of dictation on [connection], or why there is none. */
    private suspend fun subscribed(connection: Connected): String? {
        val calls = target.actions.dictation
        val asked =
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
        return asked.await().also { if (it != null && subscription === asked) subscription = null }
    }

    fun available(connection: Connected): Boolean {
        if ("dictation" in connection.features) return true
        val selected = machine.dictationMachine(machine.dictationEngine() != LOCAL_ENGINE)
        return selected?.connection?.features?.contains("dictation") == true
    }

    private suspend fun listenOn(
        owner: Dictated,
        token: Long,
        fallback: Boolean = false,
    ): Connected? {
        val cloud = !fallback && machine.dictationEngine() != LOCAL_ENGINE
        val next = machine.dictationMachine(cloud)
        val on = next?.connection
        val problem =
            when {
                next == null || on == null ->
                    machine.missingSpeech(cloud, next?.name).also { missing = it }.words
                "dictation" !in on.features ->
                    "The server on ${next.name} is too old for dictation."
                next !== machine && "dictation-engines" !in on.features ->
                    "The server on ${next.name} is too old to dictate there for other connections."
                else -> {
                    if (next !== target || source !== on) {
                        target = next
                        observeConnection(on)
                    }
                    chosen = if (fallback) LOCAL_ENGINE else next.dictationEngine()
                    subscribed(on)
                }
            }
        if (waiting !== owner || token != press) return null
        if (problem != null || on == null) {
            owner.failure = problem
            endWait()
            return null
        }
        if (cloud && settings?.let { engine(on, it) } == LOCAL_ENGINE)
            return listenOn(owner, token, fallback = true)
        return on
    }

    private fun takePress(owner: Dictated, conversation: Boolean = false): Long {
        missing = null
        phoneFailure = null
        owner.failure = null
        firstTalk = null
        talkReady = null
        unready = null
        preparingConversation = conversation
        waiting = owner
        owner.input.dismiss()
        owner.input.invalidatePicker()
        return ++press
    }

    /**
     * Calls [begin] once a voice conversation has what it needs, and asks the person for it
     * otherwise. With no reading choice, [own] is tried first.
     */
    fun prepareConversation(
        owner: Dictated,
        connection: Connected,
        own: Speaker,
        reading: ReadAloud?,
        visible: () -> Boolean,
        begin: (Speaker) -> Unit,
    ) {
        if (connection !== machine.connection || busy || !eligible(owner, connection))
            return own.close()
        val token = takePress(owner, conversation = true)
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var speaks: Speaker? = null
            var begun = false
            try {
                val on = listenOn(owner, token) ?: return@launch
                speaks = voice(on, own, reading)
                if (waiting !== owner || source !== on || token != press) return@launch
                endWait()
                if (!eligible(owner, connection) || !visible()) return@launch
                val model = settings?.let { lacksModel(on, it) } == true
                when {
                    model && speaks == null -> ask(owner, on, TalkNeeds.BOTH, true)
                    model -> ask(owner, on, TalkNeeds.MODEL, true)
                    speaks == null -> ask(owner, on, TalkNeeds.VOICE, true)
                    else -> {
                        begun = true
                        begin(speaks)
                    }
                }
            } catch (failure: ReadingFailed) {
                if (waiting === owner && token == press) {
                    endWait()
                    missing = failure.missing
                    owner.failure = failure.message
                }
            } finally {
                if (speaks !== own) own.close()
                if (!begun) speaks?.close()
            }
        }
    }

    /** What reads the answers, or null while its voice is still to be downloaded. */
    private suspend fun voice(
        connection: Connected,
        own: Speaker,
        reading: ReadAloud?,
    ): Speaker? {
        if (reading != null && reading.settings.hasChoice) {
            val selected = reading.voice(machine.machineId) ?: throw ReadingFailed(NO_VOICE)
            return ComputerSpeaker(selected.voice, machine.speakers())
        }
        if (phoneSpeaks || own.ready()) {
            phoneSpeaks = true
            return own
        }
        if (READ_ALOUD !in connection.features) return own
        val state =
            (target.actions.readAloud.subscribe(connection) as? Success)?.value ?: return own
        if (source === connection) reader = state
        val voice = readyVoice(ReadAloudChoice(), state)
        return voice?.let { ComputerSpeaker(ServerVoice(target, it), machine.speakers()) }
    }

    fun togglePhone(owner: Dictated, recognition: PhoneRecognition, visible: () -> Boolean) {
        if (!enabled || owner.conversation != null) return
        if (locked(owner)) return stop(owner)
        if (busy || !owner.canDictate || !owner.shown || owner.place == null || !visible()) return
        if (machine.closing()) {
            owner.failure = CLOSING
            return
        }
        takePress(owner)
        val attempt = Attempt(owner)
        waiting = null
        active = attempt
        attempt.start(recognition)
    }

    fun toggle(
        owner: Dictated,
        connection: Connected,
        microphone: Microphone,
        visible: () -> Boolean,
    ) {
        val talking = owner.conversation != null
        if (!enabled && !talking) return
        if (connection !== machine.connection || !available(connection)) return
        if (locked(owner)) return stop(owner)
        if (busy || !eligible(owner, connection) || !visible()) return
        if (machine.closing()) {
            owner.failure = CLOSING
            return
        }
        val token = takePress(owner, talking)
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val on = listenOn(owner, token) ?: return@launch
            if (!eligible(owner, connection) || !visible()) return@launch endWait()
            val state = settings ?: return@launch endWait()
            val place = owner.live(connection) ?: return@launch endWait()
            val engine = engine(on, state)
            val local = (engine ?: state.provider) == LOCAL_ENGINE
            when {
                state.dictating -> owner.failure = busyMessage
                local && selected() == null -> owner.failure = "No dictation model is available."
                lacksModel(on, state) -> modelMissing(owner, on, true)
                local && state.engineFailure != null ->
                    owner.failure =
                        state.engineFailure.orEmpty().dictationMessage().ifBlank {
                            "Dictation failed."
                        }
                else -> {
                    val attempt =
                        Attempt(
                            owner,
                            on,
                            place.agent,
                            engine ?: state.provider,
                            engine,
                            state.cleanUp == true && "dictation-corrections" in on.features,
                        )
                    waiting = null
                    active = attempt
                    if (owner.conversation == null)
                        attempt.moved = target.movedSpeech(engine ?: state.provider)
                    attempt.start(
                        microphone,
                        connection,
                        place.project,
                        state.cleanUp != null,
                    )
                    return@launch
                }
            }
            endWait()
        }
    }

    private fun eligible(owner: Dictated, connection: Connected) =
        owner.live(connection) != null && owner.canDictate

    private fun observeConnection(connection: Connected) {
        events?.cancel()
        subscription = null
        settings = null
        home = machine.connection
        source = connection
        cancelled = null
        reader = null
        val listening = target
        events =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                if (listening !== machine)
                    launch {
                        listening.link.state.collect {
                            if (source === connection && it !== connection) observe()
                        }
                    }
                listening.link.events.collect { raw ->
                    if (target.connection !== connection || source !== connection) return@collect
                    readReadAloudEvent(raw)?.let {
                        reader = it.state
                        firstTalk?.look()
                        return@collect
                    }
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
        private val connection: Connected? = null,
        private val agent: String? = null,
        provider: String = LOCAL_ENGINE,
        engine: String? = null,
        private val finalCleanUp: Boolean = false,
    ) {
        val onPhone = connection == null
        private var expected = owner.draft
        val talking = owner.conversation != null
        private var destination: DictationPlace? = null
        private val insertion =
            owner.input.value.selection.let { Insertion(expected.text, it.start, it.end) }
        private val pending = mutableListOf<DictationEvent.Recording>()
        private var complete: (() -> Unit)? = null
        private var pause: Job? = null
        private var writingFailure: String? = null
        private var withdrawn = false
        private var original: Pair<Draft, TextRange>? = null
        private var lastSelection: TextRange? = null
        private var movedSelection = false
        val since = machine.clock.markNow()
        var send by mutableStateOf<(() -> Boolean)?>(null)

        /** Closes what the words are written in, once they are. */
        var close: (() -> Unit)? = null
        private var understood = false
        var cleaning by mutableStateOf(false)
            private set

        fun skipCleanUp() {
            if (cleaning) recording?.skipCleanUp()
        }

        var finishing by mutableStateOf(false)
        var model by mutableStateOf(if (provider == "local") "" else "cloud.$provider")
        var notice by mutableStateOf<String?>(null)
        var moved by mutableStateOf<String?>(null)
        var preview by mutableStateOf<DictationEvent.Preview?>(null)
        private var liveText = false
        private val loudness = MutableStateFlow(emptyList<Float>())

        /** How loud the last moments were, from 0 to 1, with the newest last. */
        val levels = loudness.asStateFlow()

        fun start(microphone: Microphone, session: Connected, project: String, cleanUp: Boolean) =
            checkNotNull(recording).start(
                { chunk, failed ->
                    microphone.start(
                        { samples ->
                            loudness.update { (it + samples.levels()).takeLast(MAX_LEVELS) }
                            chunk(samples)
                        },
                        failed,
                    )
                },
                project.takeIf { session === connection },
                agent.takeIf { cleanUp },
            ) {
                if (session === connection) null
                else
                    (machine.actions.dictation.wordList(session, project) as? Success)
                        ?.value
                        ?.terms
                        ?.map { DictationTerm(it.term, it.heardAs) }
                        ?.ifEmpty { null }
            }

        val recording =
            if (connection == null) null
            else
                Recording(
                    machine.scope,
                    target.actions.dictation,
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
                    context =
                        if (finalCleanUp)
                            owner.input.value.let {
                                val left = it.text.substring(0, it.selection.min)
                                val right = it.text.substring(it.selection.max)
                                DictationContext(
                                    left.substring(
                                        Character.offsetByCodePoints(
                                            left,
                                            left.length,
                                            -minOf(250, left.codePointCount(0, left.length)),
                                        )
                                    ),
                                    right.substring(
                                        0,
                                        Character.offsetByCodePoints(
                                            right,
                                            0,
                                            minOf(250, right.codePointCount(0, right.length)),
                                        ),
                                    ),
                                )
                            }
                        else null,
                )

        private var listener: PhoneListener? = null
        private var deadline: Job? = null
        private var heard = ""

        fun start(recognition: PhoneRecognition) {
            model = "This phone"
            if (!recognition.available()) return phoneEnded(NO_RECOGNITION)
            val opened =
                try {
                    recognition.open()
                } catch (_: RuntimeException) {
                    return phoneEnded(NO_RECOGNITION)
                }
            listener = opened
            fun show(text: String) {
                val next = if (heard.isEmpty() || text.isBlank()) text else " $text"
                preview =
                    if (heard.isEmpty() && next.isBlank()) null
                    else DictationEvent.Preview("phone", 0, heard, next)
            }
            show("")
            try {
                opened.start(
                    object : PhoneWords {
                        override fun preview(text: String) {
                            if (listener === opened) show(text)
                        }

                        override fun level(value: Float) {
                            if (listener === opened)
                                loudness.update { (it + value).takeLast(MAX_LEVELS) }
                        }

                        override fun finishing() {
                            if (listener === opened) waitForWords()
                        }

                        override fun result(text: String) {
                            if (listener !== opened) return
                            if (!valid() || !owner.shown) return cancel()
                            heard = "$heard $text".trim()
                            if (
                                finishing ||
                                    heard.codePointCount(0, heard.length) > owner.input.limit
                            )
                                return phoneEnded()
                            releasePhone()
                            start(recognition)
                        }

                        override fun failed(message: String) {
                            if (listener !== opened) return
                            if (message == NO_SPEECH) result("") else phoneEnded(message)
                        }
                    }
                )
            } catch (_: RuntimeException) {
                if (listener === opened) phoneEnded(NO_RECOGNITION)
            }
        }

        private fun waitForWords() {
            if (deadline != null) return
            deadline =
                machine.scope.launch {
                    delay(15.seconds)
                    if (listener != null) phoneEnded("The phone took too long to finish dictation.")
                }
        }

        fun stop() {
            if (recording != null) return recording.stop()
            val opened = listener ?: return
            if (finishing) return
            finishing = true
            if (deadline != null) return
            waitForWords()
            try {
                opened.stop()
            } catch (_: RuntimeException) {
                if (listener === opened) phoneEnded("The phone could not finish dictation.")
            }
        }

        private fun releasePhone() {
            val opened = listener
            listener = null
            deadline?.cancel()
            deadline = null
            preview = null
            opened?.close()
        }

        private fun phoneEnded(failure: String? = null) {
            releasePhone()
            finishing = true
            if (!valid() || !owner.shown) return cancel()
            if (heard.isNotEmpty()) {
                if (owner.input.value.composition != null) {
                    complete = { phoneEnded(failure) }
                    return awaitCommit()
                }
                write(heard)
            }
            unlock()
            if (heard.isEmpty()) deliver(failure ?: NO_SPEECH.takeIf { close == null }, false)
            else deliver(writingFailure ?: failure ?: warning(expected), failure == null)
            if (failure != null && writingFailure == null) phoneFailure = owner.failure
        }

        fun invalidate() {
            if (recording != null) recording.cancel() else cancel()
        }

        fun valid() = owner.place != null && owner.draft === expected && !owner.reserved

        fun edited(before: Draft, cursor: Int?) {
            val next = owner.draft
            if (before !== expected || (talking && next.text != before.text)) return
            expected = next
            if (next.text == before.text)
                original = original?.let { (draft, range) ->
                    draft.withChips(next.chips).withExcerpts(next.excerpts, joined = false) to range
                }
            else {
                original = null
                lastSelection = null
                movedSelection = false
                insertion.edit(expected.text, cursor)
            }
        }

        fun cancel() {
            send = null
            close = null
            preview = null
            if (recording == null) {
                releasePhone()
                complete = null
                pause?.cancel()
                return unlock()
            }
            withdrawn = !talking && connection === target.connection && home === machine.connection
            pending.clear()
            recording.cancel()
        }

        fun sendTo(place: DictationPlace?, action: () -> Boolean) {
            destination = place
            send = action
        }

        private fun awaitCommit() {
            if (pause?.isActive == true) return
            pause =
                machine.scope.launch {
                    do {
                        val seen = owner.input.value
                        delay(COMPOSING_PAUSE)
                    } while (owner.input.value != seen)
                    if (active === this@Attempt) owner.input.finishComposing()
                }
        }

        fun committed(): Boolean {
            pause?.cancel()
            pause = null
            if (pending.isEmpty() && complete == null) return false
            val events = pending.toList()
            pending.clear()
            for (event in events) if (active === this) receive(event)
            val done = complete
            complete = null
            done?.invoke()
            return true
        }

        private fun select() {
            val range = owner.input.value.selection
            if (lastSelection != null && lastSelection != range) movedSelection = true
            insertion.select(range.start, range.end)
            if (original == null) original = expected to range
        }

        private fun receive(value: DictationEvent.Recording) {
            if (withdrawn || writingFailure != null) return
            if (!valid()) return invalidate()
            if (
                (value is DictationEvent.Text || value is DictationEvent.Revised) &&
                    owner.input.value.composition != null
            ) {
                pending.add(value)
                return awaitCommit()
            }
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
                        return fail("A piece of dictation is missing.")
                    preview = null
                    write(value.text)
                }
                is DictationEvent.Cleaning -> {
                    if (finalCleanUp) {
                        cleaning = true
                        finishing = true
                        preview = null
                    }
                }
                is DictationEvent.Revised -> {
                    if (finalCleanUp) return
                    select()
                    insertion.revise(value.piece, value.text)?.let { apply(it) }
                }
                is DictationEvent.Ended -> Unit
            }
        }

        private fun write(text: String) {
            select()
            val edit = insertion.insert(text)
            if (insertion.wroteWords) {
                understood = true
                apply(edit)
            }
        }

        private fun fail(message: String) {
            writingFailure = message
            recording?.cancel(message)
        }

        private fun warning(draft: Draft) =
            draft.warning(
                if (owner.input.limit == ProtocolLimits.MAX_WRITTEN_LENGTH) "Answers"
                else "Messages",
                owner.input.limit,
            )

        private fun apply(edit: Insertion.Edit, restoring: Boolean = false) {
            val replaced = TextRange(insertion.left, insertion.right)
            val saved = original?.takeIf { restoring && it.first.text == edit.text }
            val limit = owner.input.limit
            val next =
                saved?.first
                    ?: expected.edit(edit.text, limit, puttingBack = restoring, replaced = replaced)
            if (!restoring && next.overfull)
                return fail("This is too long with the words you added. Remove some of them.")
            if (!restoring)
                (warning(expected) ?: warning(next))?.let {
                    return fail(it)
                }
            val selection =
                saved?.second?.takeUnless { movedSelection } ?: TextRange(edit.caret, edit.end)
            owner.input.applyDictation(next, replaced, selection, undoable = !restoring)
            lastSelection = selection
            if (owner.draft !== next && !(owner.draft.empty && next.empty))
                return fail("All draft slots are busy. Try again.")
            expected = owner.draft
        }

        private fun ended(message: String?, code: String?, end: DictationEvent.Ended?) {
            if (owner.input.value.composition != null && valid()) {
                complete = { ended(message, code, end) }
                return awaitCommit()
            }
            val last = preview
            preview = null
            if (withdrawn && valid()) {
                select()
                val edit = insertion.cancel()
                if (expected.text != edit.text) apply(edit, restoring = true)
            }
            if (
                !withdrawn &&
                    finalCleanUp &&
                    valid() &&
                    writingFailure == null &&
                    end != null &&
                    (end.reason == "finished" || end.reason == "limit")
            ) {
                end.replacement?.let {
                    select()
                    insertion.reviseAll(it)?.let { edit -> apply(edit) }
                }
            }
            unlock()
            if (withdrawn) return
            end?.cleanUp?.failure?.let { owner.cleanUpFailure = it.dictationMessage() }
            val problem = writingFailure ?: problem(message, code, end) ?: warning(expected)
            if (problem != null && writingFailure == null && last != null && valid()) {
                val words = (last.committed + last.tentative).trim()
                if (words.isNotEmpty()) {
                    select()
                    apply(insertion.insert(words))
                }
            }
            deliver(problem, end?.reason == "finished")
        }

        private fun unlock() {
            active = null
            finishDeferred()
        }

        private fun deliver(problem: String?, finished: Boolean) {
            val send = send
            when {
                problem != null -> owner.failure = if (send == null) problem else unsent(problem)
                close != null && firstTalk?.owner !== owner -> close?.invoke()
                send == null && !understood && !talking && finished -> owner.failure = NO_SPEECH
                send == null || firstTalk?.owner === owner -> Unit
                !finished || !valid() || owner.place != destination ->
                    owner.failure = "The message changed, so nothing was sent."
                !understood -> owner.failure = NOTHING_UNDERSTOOD
                !send() -> owner.failure = owner.failure ?: "The message could not be sent."
            }
        }

        private fun problem(message: String?, code: String?, end: DictationEvent.Ended?): String? =
            when {
                connection == null || connection !== target.connection -> lost
                code == "dictation_busy" -> busyMessage
                code == "cloud_consent_needed" || code == "cloud_key_missing" -> {
                    unready = owner
                    "Finish cloud dictation setup in Settings, Dictation."
                }
                code == "model_missing" && settings?.provider == "local" && selected() != null -> {
                    modelMissing(owner, connection, false)
                    owner.failure
                }
                message != null -> message.dictationMessage()
                end?.reason == "limit" -> "Dictation stops after 10 minutes."
                end?.reason == "failed" || end?.reason == "too_slow" ->
                    end.message?.dictationMessage() ?: "Dictation failed."
                else -> null
            }
    }
}
