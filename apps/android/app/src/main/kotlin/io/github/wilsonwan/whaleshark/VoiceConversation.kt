package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice as InstalledVoice
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.dictation.Microphone
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import java.util.Locale
import kotlin.coroutines.resume
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal enum class TalkPhase(val words: String) {
    LISTENING("Listening"),
    STARTING("Starting the session"),
    WRITING("Writing down what you said"),
    WORKING("The agent is working"),
    SPEAKING("Reading the answer"),
}

/** Speaks text aloud on this phone. */
internal interface Speaker {
    /** Whether it can speak at all, without a network. */
    suspend fun ready(): Boolean

    /** Returns once the text was said, or false when it could not be. */
    suspend fun say(text: String): Boolean

    /** Why the last [say] failed, when it can be told. */
    val problem: String?
        get() = null

    fun stop()

    fun close()
}

internal const val STARTED_LINE = "Working on it. I will read the answer when it is done."
internal const val STOPPED_LINE = "The turn stopped."
internal const val FAILED_LINE = "The turn failed. The reason is on screen."
internal const val NOTHING_TO_READ_LINE = "The answer is on screen."
internal const val REST_ON_SCREEN = "The rest is on screen."
internal const val LEFT_LINE = "The conversation ended when the session left the screen."
internal const val SOUND_TAKEN_LINE =
    "The conversation ended because a call or another app took the sound."
internal const val HEADPHONES_LINE =
    "The conversation ended because the headphones were disconnected."
internal const val REQUEST_LINE = "Something waits for you on the screen."
internal const val LOST_LINE = "The conversation ended because the connection was lost."
internal const val TYPED_LINE = "The conversation ended because the message box has text."
internal const val NO_VOICE_LINE =
    "No voice that works without a network is installed on this phone."

/** About how many characters the first part of an answer holds when only that is read. */
internal const val FIRST_PART_LENGTH = 300

/** How long a turn runs before the conversation says that it started. */
private const val AFTER_SPEAKING_MS = 600L
private const val PRE_ROLL_SAMPLES = 16_000 / 2

/**
 * Holds the microphone's audio on the phone until speech starts, then lets through the half second
 * before it and everything after, so that a quiet room is never sent anywhere.
 */
internal class SpeechGate(pauseMs: Int) {
    private val activity = VoiceActivity(pauseMs)
    private val held = ArrayDeque<ShortArray>()
    private var heldSamples = 0
    private var open = false

    val level
        get() = activity.level

    /** True once what was said has ended. */
    var ended = false
        private set

    /** Feeds audio in order and returns what may be sent, in order. */
    fun feed(samples: ShortArray): List<ShortArray> {
        if (activity.feed(samples)) ended = true
        if (open) return listOf(samples)
        held.addLast(samples)
        heldSamples += samples.size
        while (heldSamples - held.first().size >= PRE_ROLL_SAMPLES) {
            heldSamples -= held.removeFirst().size
        }
        if (!activity.speaking && !ended) return emptyList()
        open = true
        return held.toList().also {
            held.clear()
            heldSamples = 0
        }
    }
}

private const val ENGINE_START_MS = 10_000L
private const val LONG_WORK_MS = 4000L

private const val TIMELINE_MS = 2_000L

/** How long a sent message may take to start a turn. */
private const val TURN_START_MS = 20_000L

private val speechBoundary = Regex("(?<=[.!?])\\s|\n")

private fun firstPartEnd(text: String): Int {
    if (text.length <= FIRST_PART_LENGTH) return text.length
    val limit = FIRST_PART_LENGTH + 100
    val window = text.take(limit + 1)
    speechBoundary.find(window, FIRST_PART_LENGTH)?.let {
        return it.range.first
    }
    if (text.length <= limit) return text.length
    val space = window.indexOf(' ', FIRST_PART_LENGTH)
    if (space >= 0) return space
    return if (text[FIRST_PART_LENGTH].isLowSurrogate()) FIRST_PART_LENGTH - 1
    else FIRST_PART_LENGTH
}

/** The words of an answer to read aloud: no code blocks, tables, links or Markdown marks. */
internal suspend fun spokenAnswer(markdown: String, firstPart: Boolean): String {
    val words =
        spokenParts(parseMarkdown(markdown, pictures = true), skipCode = true, conversation = true)
            .filter { it.isNotEmpty() }
            .joinToString("\n")
    val end = if (firstPart) firstPartEnd(words) else words.length
    val spoken = words.take(end).replace('\n', ' ')
    return if (end < words.length) "$spoken $REST_ON_SCREEN" else spoken
}

/**
 * Finds where speech starts and ends in 16 kHz audio, in frames of 20 milliseconds. Time is counted
 * in samples, so the result depends only on the audio.
 */
internal class VoiceActivity(private val pauseMs: Int) {
    private var noise = FIRST_NOISE
    private var frames = 0
    private var voicedMs = 0
    private var silentMs = 0
    private var pending = ShortArray(0)

    var speaking = false
        private set

    /** The level of the last frame, from 0 for silence to 1 for full scale. */
    var level = 0f
        private set

    /** Feeds audio in order. Returns true when what was said ended in it. */
    fun feed(samples: ShortArray): Boolean {
        val all = pending + samples
        var at = 0
        var ended = false
        while (at + FRAME_SAMPLES <= all.size) {
            if (frame(all, at)) ended = true
            at += FRAME_SAMPLES
        }
        pending = all.copyOfRange(at, all.size)
        return ended
    }

    private fun frame(samples: ShortArray, from: Int): Boolean {
        var sum = 0.0
        for (i in from until from + FRAME_SAMPLES) sum += samples[i].toDouble() * samples[i]
        val value = (Math.sqrt(sum / FRAME_SAMPLES) / 32768).toFloat()
        level = value
        if (frames < WARM_UP_FRAMES) {
            noise = if (frames == 0) value else maxOf(noise, value)
            frames++
            return false
        }
        val voiced = value > maxOf(QUIETEST_SPEECH, noise * ABOVE_NOISE)
        noise = if (value < noise) value else noise + (value - noise) * NOISE_RISE
        if (!speaking) {
            voicedMs = if (voiced) voicedMs + FRAME_MS else maxOf(0, voicedMs - FRAME_MS)
            if (voicedMs >= START_MS) {
                speaking = true
                silentMs = 0
                voicedMs = 0
            }
            return false
        }
        silentMs = if (voiced) 0 else silentMs + FRAME_MS
        if (silentMs < pauseMs) return false
        speaking = false
        silentMs = 0
        return true
    }

    private companion object {
        const val FRAME_MS = 20
        const val FRAME_SAMPLES = 16_000 * FRAME_MS / 1000
        const val START_MS = 160
        const val QUIETEST_SPEECH = 0.012f
        const val ABOVE_NOISE = 3
        const val FIRST_NOISE = 0.003f
        const val NOISE_RISE = 0.002f
        const val WARM_UP_FRAMES = 15
    }
}

/**
 * A voice conversation in one session: it listens, has what is said written down when the person
 * pauses, sends it, reads the answer and listens again.
 *
 * One that begins in the form for a new session calls [begin] with the first message in the draft,
 * and goes on in the session that it starts. [begin] returns false when nothing was started.
 * [inSight] says whether the person still has the app before them.
 */
internal class VoiceConversation(
    private var owner: Dictated,
    private val connection: Connected,
    private val microphone: Microphone,
    private val speaker: Speaker,
    private val pauseMs: () -> Int,
    private val firstPart: () -> Boolean,
    private val setUp: () -> Unit = {},
    private val inSight: () -> Boolean = { true },
    private val begin: () -> Boolean = { false },
) {
    private val machine = owner.machine
    private val dictation = machine.dictation

    var phase by mutableStateOf(TalkPhase.LISTENING)
        private set

    /** What went wrong last, or null. */
    var note by mutableStateOf<String?>(null)
        private set

    /** From 0 to 1, while listening. */
    var level by mutableFloatStateOf(0f)
        private set

    private var job: Job? = null

    /** Whether it is on its way from the form to the session it started. */
    private var moving = false

    fun start() {
        job =
            machine.scope.launch {
                try {
                    talk()
                } finally {
                    finish()
                }
            }
    }

    fun end() {
        job?.cancel()
        finish()
    }

    /** Ends and sends nothing. What was heard so far is written into the message box. */
    fun endWithWords() {
        keepsWords = true
        end()
    }

    /** Ends because its message box left the screen or the connection went. */
    fun left() =
        when {
            machine.connection !== connection -> interrupt(LOST_LINE)
            owner is ComposerState -> interrupt(LEFT_LINE)
            moving && inSight() -> Unit
            else -> end()
        }

    /** Ends without sending what was being recorded, with [reason] on screen. */
    fun interrupt(reason: String) {
        if (finished) return
        note = reason
        end()
    }

    private var finished = false
    private var keepsWords = false

    private fun finish() {
        if (finished) return
        finished = true
        note?.let { owner.failure = it }
        if (keepsWords) dictation.keepWords(owner) else dictation.cancel(owner)
        speaker.stop()
        speaker.close()
        if (owner.conversation === this) owner.conversation = null
    }

    private suspend fun talk() {
        val composer =
            when (val place = owner) {
                is ComposerState -> place
                is NewSessionState -> open(place)?.also { hearAnswer(it, -1) }
                else -> null
            }
        if (composer != null) talk(composer)
    }

    /** Starts a session with the first thing said, and returns it once it is on the screen. */
    private suspend fun open(form: NewSessionState): ComposerState? {
        do if (!hear()) return null while (form.draft.text.isBlank())
        phase = TalkPhase.STARTING
        moving = true
        if (!begin()) {
            note = form.failure ?: "The session could not start."
            return null
        }
        snapshotFlow { form.pending }.first { it == null }
        form.failure?.let {
            note = it
            return null
        }
        val id = form.destination ?: return null
        val composer =
            withTimeoutOrNull(TURN_START_MS) {
                snapshotFlow { machine.composer?.takeIf { it.id == id && it.shown } }
                    .filterNotNull()
                    .first()
            }
        if (composer == null || !composer.draft.empty || !inSight()) return null
        form.conversation = null
        owner = composer
        composer.conversation = this
        moving = false
        return composer
    }

    private suspend fun hearAnswer(
        composer: ComposerState,
        before: Long,
        message: String? = null,
    ) {
        composer.spokenSent++
        phase = TalkPhase.WORKING
        withTimeoutOrNull(TURN_START_MS) {
            val timeline = machine.timeline.value?.takeIf { it.session == composer.id }
            combine(sessions(composer), timeline?.snapshot ?: flowOf(null)) { session, page ->
                    when {
                        session == null -> false
                        session.running -> true
                        session.state == SessionState.IDLE -> false
                        message == null -> true
                        else -> page?.items.orEmpty().hasReply(before, message, session.state)
                    }
                }
                .first { it }
        } ?: return
        answer(composer, before)
    }

    private fun List<TimelineItem>.hasReply(
        before: Long,
        message: String,
        state: SessionState,
    ): Boolean {
        val sent = lastOrNull { it.content.beginsTurn } ?: return false
        if (sent.seq <= before || (sent.content as? ItemContent.User)?.text != message) return false
        return any {
            it.seq > sent.seq &&
                when (state) {
                    SessionState.DONE -> it.content is ItemContent.Agent
                    SessionState.ERROR,
                    SessionState.STOPPED -> it.content is ItemContent.TurnEnd
                    else -> false
                }
        }
    }

    private suspend fun hear(): Boolean {
        phase = TalkPhase.LISTENING
        return listen().also { if (!it && dictation.needsSetUp(owner)) setUp() }
    }

    private suspend fun talk(composer: ComposerState) {
        while (true) {
            if (machine.connection !== connection) {
                note = LOST_LINE
                return
            }
            val session = composer.session() ?: return
            if (session.running) {
                phase = TalkPhase.WORKING
                answer(composer, lastAgentSeq(composer))
                continue
            }
            if (!composer.draft.text.isBlank() || composer.draft.attachments.isNotEmpty()) {
                note = TYPED_LINE
                return
            }
            if (!hear()) return
            val draft = composer.draft
            if (draft.text.isBlank()) continue
            val before = timelineItems(composer).lastOrNull()?.seq ?: -1
            composer.send(connection, draft, session.agent, SendAction.SEND)
            merge(
                    snapshotFlow { !machine.unsent.sends(composer.id) },
                    machine.link.state.map { it !== connection },
                )
                .first { it }
            composer.failure?.let {
                note = it
                return
            }
            hearAnswer(composer, before, draft.message)
        }
    }

    /** Waits for the running turn to end and reads its answer. */
    private suspend fun answer(
        composer: ComposerState,
        before: Long,
    ) {
        coroutineScope {
            val announce = launch {
                delay(LONG_WORK_MS)
                speaker.say(STARTED_LINE)
            }
            val requests = launch {
                sessions(composer)
                    .map { it?.request?.id }
                    .filterNotNull()
                    .distinctUntilChanged()
                    .collect {
                        announce.cancel()
                        speaker.say(REQUEST_LINE)
                    }
            }
            try {
                merge(
                        sessions(composer).map { it?.running != true },
                        machine.link.state.map { it !== connection },
                    )
                    .first { it }
            } finally {
                requests.cancel()
                announce.cancel()
                speaker.stop()
            }
        }
        if (machine.connection !== connection) return
        val state = composer.session()?.state
        phase = TalkPhase.SPEAKING
        awaitTimeline(composer, before)
        val text =
            when (state) {
                SessionState.ERROR -> FAILED_LINE
                SessionState.STOPPED -> STOPPED_LINE
                else ->
                    agentText(composer, before)?.let { answer ->
                        val shorten = firstPart()
                        withContext(machine.worker) { spokenAnswer(answer, shorten) }
                            .ifBlank { NOTHING_TO_READ_LINE }
                    }
            }
        if (!text.isNullOrBlank() && !speaker.say(text)) {
            note = speaker.problem ?: "This phone could not read aloud."
            return
        }
        if (!text.isNullOrBlank()) delay(AFTER_SPEAKING_MS)
    }

    private fun sessions(composer: ComposerState) =
        machine.link.directory.snapshot.map { composer.session() }

    private fun timelineItems(composer: ComposerState) =
        machine.timeline.value
            ?.takeIf { it.session == composer.id }
            ?.snapshot
            ?.value
            ?.items
            .orEmpty()

    private fun agentItems(composer: ComposerState) =
        timelineItems(composer).filter { it.content is ItemContent.Agent }

    /**
     * The end of a turn may arrive before the last words of its answer, or before the timeline of a
     * session that was just started.
     */
    private suspend fun awaitTimeline(composer: ComposerState, before: Long) {
        withTimeoutOrNull(TIMELINE_MS) {
            machine.timeline
                .filterNotNull()
                .first { it.session == composer.id }
                .snapshot
                .first {
                    val written = agentItems(composer).filter { it.seq > before }
                    written.isNotEmpty() &&
                        written.none { (it.content as ItemContent.Agent).streaming }
                }
        }
    }

    private fun lastAgentSeq(composer: ComposerState) =
        agentItems(composer).maxOfOrNull { it.seq } ?: -1

    /** The last thing the agent wrote after [after]: its answer, not its notes on the way. */
    private fun agentText(composer: ComposerState, after: Long) =
        agentItems(composer)
            .filter { it.seq > after }
            .map { (it.content as ItemContent.Agent).text }
            .lastOrNull { it.isNotBlank() }

    /** Has what is said written into the draft. False when the conversation cannot go on. */
    private suspend fun listen(): Boolean {
        val gate = SpeechGate(pauseMs())
        val heard = CompletableDeferred<Unit>()
        var asked = false
        val listening = Microphone { chunk, failed ->
            microphone.start(
                { samples ->
                    val passed = gate.feed(samples)
                    level = gate.level
                    if (gate.ended) heard.complete(Unit)
                    passed.all { chunk(it) }
                },
                failed,
            )
        }
        owner.failure = null
        dictation.toggle(owner, connection, listening) { owner.shown }
        val started =
            withTimeoutOrNull(TURN_START_MS) {
                snapshotFlow {
                    dictation.current(owner) != null || !dictation.locked(owner)
                }
                    .first { it }
            }
        if (started == null || dictation.current(owner) == null) {
            note = owner.failure ?: "Dictation could not start."
            return false
        }
        coroutineScope {
            val stopping = launch {
                heard.await()
                phase = TalkPhase.WRITING
                asked = true
                dictation.stop(owner)
            }
            try {
                snapshotFlow { dictation.current(owner) }.first { it == null }
            } finally {
                stopping.cancel()
            }
        }
        level = 0f
        owner.failure?.let {
            note = it
            return false
        }
        return asked
    }
}

/** This phone's own voice, kept to voices that need no network. */
internal class PhoneSpeaker(private val context: Context) : Speaker {
    private val ready = CompletableDeferred<Boolean>()
    override var problem: String? = null
        private set

    private val waiting = mutableMapOf<String, (Boolean) -> Unit>()
    private var count = 0
    private val engine =
        TextToSpeech(context.applicationContext) { status ->
            ready.complete(status == TextToSpeech.SUCCESS)
        }

    init {
        engine.setOnUtteranceProgressListener(
            object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String) = Unit

                override fun onDone(utteranceId: String) = settle(utteranceId, true)

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String) = settle(utteranceId, false)

                override fun onError(utteranceId: String, errorCode: Int) =
                    settle(utteranceId, false)

                override fun onStop(utteranceId: String, interrupted: Boolean) =
                    settle(utteranceId, true)
            }
        )
    }

    private fun settle(id: String, said: Boolean) {
        synchronized(waiting) { waiting.remove(id) }?.invoke(said)
    }

    private fun localVoice(): InstalledVoice? {
        val locale = Locale.getDefault()
        val voices = engine.voices.orEmpty().filter { !it.isNetworkConnectionRequired }
        return voices.firstOrNull { it.locale == locale }
            ?: voices.firstOrNull { it.locale.language == locale.language }
    }

    private fun chooseLocalVoice(): Boolean {
        engine.voice = localVoice() ?: return false
        return true
    }

    private fun offerVoices() {
        try {
            context.startActivity(
                Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        } catch (_: ActivityNotFoundException) {}
    }

    override suspend fun ready() =
        withTimeoutOrNull(ENGINE_START_MS) { ready.await() } == true &&
            withContext(Dispatchers.IO) { localVoice() != null }

    override suspend fun say(text: String): Boolean {
        problem = null
        if (!ready.await()) return false
        if (!chooseLocalVoice()) {
            problem = NO_VOICE_LINE
            offerVoices()
            return false
        }
        return speechParts(text, TextToSpeech.getMaxSpeechInputLength()).all { sayPart(it) }
    }

    private suspend fun sayPart(text: String): Boolean {
        val id = "say-${++count}"
        return suspendCancellableCoroutine { continuation ->
            synchronized(waiting) { waiting[id] = { continuation.resume(it) } }
            continuation.invokeOnCancellation { engine.stop() }
            if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS)
                settle(id, false)
        }
    }

    override fun stop() {
        engine.stop()
    }

    override fun close() {
        engine.shutdown()
    }
}

/**
 * Splits [text] into parts of at most [limit] characters, at a sentence end or a space if it can.
 */
internal fun speechParts(
    text: String,
    limit: Int,
    cutWord: (String) -> Int = { it.length },
): List<String> {
    val parts = mutableListOf<String>()
    var rest = text.trim()
    while (rest.length > limit) {
        val window = rest.substring(0, limit)
        val sentence = window.lastIndexOfAny(charArrayOf('.', '!', '?', '\n'))
        val cut =
            when {
                sentence >= limit / 2 -> sentence + 1
                window.lastIndexOf(' ') > 0 -> window.lastIndexOf(' ')
                else -> cutWord(window)
            }
        parts += rest.substring(0, cut).trim()
        rest = rest.substring(cut).trim()
    }
    if (rest.isNotEmpty()) parts += rest
    return parts
}
