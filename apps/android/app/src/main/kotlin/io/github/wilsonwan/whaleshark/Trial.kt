package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.dictation.Microphone
import io.github.wilsonwan.whaleshark.dictation.Recording
import io.github.wilsonwan.whaleshark.protocol.DictationEvent
import io.github.wilsonwan.whaleshark.protocol.readDictationEvent
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.TreeMap
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val TRIAL_LEVELS = 64

/** Puts the pieces of a dictation in one line, with a space where the next is a new word. */
internal fun joinPieces(pieces: Iterable<String>): String =
    pieces
        .map { it.oneLine().trim() }
        .filter { it.isNotEmpty() }
        .fold("") { text, piece ->
            val joined = text.isEmpty() || Regex("^\\p{P}").containsMatchIn(piece)
            if (joined) text + piece else "$text $piece"
        }

/** Turns speech into text as the settings say, and shows it here instead of in a message. */
@Stable
internal class Trial(private val speech: SpeechOn) {
    enum class Phase {
        IDLE,
        LISTENING,
        WRITING,
    }

    var phase by mutableStateOf(Phase.IDLE)
        private set

    var words by mutableStateOf("")
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    /** What the person has to do before it can be tried. Nothing failed then. */
    var first by mutableStateOf<String?>(null)
        private set

    private val pieces = TreeMap<Long, String>()
    private val loudness = MutableStateFlow(emptyList<Float>())
    val levels = loudness.asStateFlow()
    private var recording: Recording? = null
    private var events: Job? = null

    /** The [engine] is null to leave it to the server. */
    fun press(engine: String?, microphone: () -> Microphone) {
        when (phase) {
            Phase.LISTENING -> recording?.stop()
            Phase.WRITING -> Unit
            Phase.IDLE -> start(engine, microphone)
        }
    }

    /** Turns the microphone off and forgets what was not written yet. */
    fun leave() {
        recording?.cancel()
    }

    private fun obstacle(engine: String?): String? {
        val state = speech.state ?: return speech.failure ?: "Checking…"
        if ((engine ?: state.provider) == LOCAL_ENGINE) {
            val model =
                state.models.find { it.id == state.model }
                    ?: return "No dictation model is available."
            if (model.download.state != "ready")
                return "Download ${model.name.oneLine()} to try it."
        }
        return if (state.dictating || speech.sessions.dictation.busy)
            "Another dictation is running on ${speech.sessions.name}.".dictationMessage()
        else null
    }

    private fun start(engine: String?, microphone: () -> Microphone) {
        words = ""
        problem = null
        pieces.clear()
        loudness.value = emptyList()
        first = obstacle(engine)
        if (first != null || speech.sessions.closing()) return
        val machine = speech.sessions
        val attempt =
            Recording(
                machine.scope,
                speech.calls,
                speech.connection,
                listening = {},
                finishing = {
                    phase = Phase.WRITING
                    problem = it
                },
                event = ::receive,
                closed = ::ended,
                engine = engine,
            )
        recording = attempt
        events =
            machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                machine.link.events.collect { raw ->
                    (readDictationEvent(raw) as? DictationEvent.Recording)?.let(attempt::receive)
                }
            }
        phase = Phase.LISTENING
        val heard = microphone()
        attempt.start(
            { chunk, failed ->
                heard.start(
                    { samples ->
                        loudness.update { (it + samples.levels()).takeLast(TRIAL_LEVELS) }
                        chunk(samples)
                    },
                    failed,
                )
            },
            null,
            null,
        )
    }

    private fun receive(event: DictationEvent.Recording) {
        when (event) {
            is DictationEvent.Text -> pieces[event.piece] = event.text
            is DictationEvent.Cleaning -> Unit
            is DictationEvent.Revised -> pieces[event.piece] = event.text
            is DictationEvent.Preview -> {
                words = joinPieces(pieces.values + (event.committed + event.tentative))
                return
            }
            else -> return
        }
        words = joinPieces(pieces.values)
    }

    private fun ended(message: String?, code: String?, end: DictationEvent.Ended?) {
        phase = Phase.IDLE
        recording = null
        events?.cancel()
        val failure = message ?: end?.message ?: end?.cleanUp?.failure ?: problem
        problem =
            when {
                failure != null -> failure.dictationMessage()
                end?.reason == "finished" && words.isEmpty() -> "Nothing was heard."
                else -> null
            }
    }
}

/** Lets a person see what the settings below make of their speech, before they rely on it. */
@Composable
internal fun TryDictation(speech: SpeechOn, chosen: String?, where: String?) {
    val context = LocalContext.current
    val trial = remember(speech) { Trial(speech) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(trial, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) trial.leave()
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            trial.leave()
        }
    }
    val access = rememberMicrophoneAccess()
    fun press() {
        if (access.asking || trial.phase == Trial.Phase.IDLE && !access.given()) return
        val engine = speech.state?.let { dictationEngine(chosen, it, speech.engines) }
        trial.press(engine) {
            speech.sessions.microphone ?: AndroidMicrophone(context.applicationContext)
        }
    }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val listening = trial.phase == Trial.Phase.LISTENING
    val writing = trial.phase == Trial.Phase.WRITING
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 16.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Box(
            Modifier.clip(CircleShape)
                .clickable(!writing, role = Role.Button, onClick = ::press)
                .testTag("try-dictation")
                .semantics { contentDescription = if (listening) "Stop" else "Try dictation" }
        ) {
            Disc(enabled = true, size = 56.dp) {
                if (writing)
                    CircularProgressIndicator(
                        Modifier.size(24.dp),
                        color = LocalContentColor.current,
                        strokeWidth = 2.dp,
                    )
                else
                    Icon(
                        if (listening) LineIcons.check else LineIcons.mic,
                        contentDescription = null,
                        Modifier.size(24.dp),
                    )
            }
        }
        Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
            if (listening)
                LevelBars(
                    trial.levels.collectAsState().value,
                    Modifier.fillMaxWidth().height(20.dp),
                )
            val hint =
                when {
                    listening -> "Listening…"
                    writing -> null
                    trial.problem != null -> null
                    else ->
                        trial.first
                            ?: ("Tap and say something to try it" +
                                where?.let { " on $it" }.orEmpty())
                }
            (trial.words.ifEmpty { null } ?: hint)?.let {
                Text(
                    it,
                    Modifier.testTag("trial-words").semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    color =
                        if (trial.words.isEmpty()) muted else MaterialTheme.colorScheme.onSurface,
                    style = MaterialTheme.typography.bodyLarge,
                )
            }
            trial.problem?.let { MessageLine(it) }
        }
    }
}
