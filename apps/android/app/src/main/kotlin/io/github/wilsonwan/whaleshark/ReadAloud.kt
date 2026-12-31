package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.connection.MachineConnection
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.READ_ALOUD
import io.github.wilsonwan.whaleshark.protocol.ReadAloudState
import io.github.wilsonwan.whaleshark.protocol.ReadingVoice
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal const val NO_VOICE = "No voice is ready to read aloud. Choose one in the settings."
internal const val CANNOT_READ = "The server is too old to read aloud with its voice."
private const val NOTHING_TO_READ = "There is nothing to read."
private const val DICTATING = "Finish dictating first."
internal const val SAMPLE =
    "Here is how replies will sound. The build passed, and two tests were slow."
internal val sampleTarget = ReadTarget("", "", "sample")

/** After this long without a sound, a reading ends and lets go of the connection. */
private val LONGEST_PAUSE = 30.minutes

/** Finds the text and the voice, and has [player] read. Use it on the main thread. */
internal class ReadAloud(
    val settings: ReadAloudSettings,
    private val machines: StateFlow<List<Machine>?>,
    val player: ReadAloudPlayer,
    private val hold: (MachineConnection?) -> () -> Unit,
    private val phoneVoice: suspend () -> Voice,
    scope: CoroutineScope,
    private val worker: CoroutineDispatcher = Dispatchers.Default,
) {
    init {
        player.dictating = { listens }
        scope.launch {
            snapshotFlow { player.phase }
                .collectLatest { phase ->
                    if (phase == ReadingPhase.PAUSED || phase == ReadingPhase.FAILED) {
                        delay(LONGEST_PAUSE)
                        player.stop()
                    }
                }
        }
        scope.launch {
            machines.collectLatest { snapshotFlow { listens }.collect { if (it) player.pause() } }
        }
    }

    private val all
        get() = machines.value.orEmpty()

    private val listens
        get() = all.any { it.sessions?.dictation?.busy == true }

    fun chooseSpeed(speed: Double) {
        settings.chooseSpeed(speed)
        player.speedChanged()
    }

    var skipCode by mutableStateOf(true)
        private set

    /** [chooseVoice] is called when no voice is ready to read. */
    fun read(
        target: ReadTarget,
        markdown: String,
        start: ReadingStart? = null,
        chooseVoice: () -> Unit,
    ) {
        if (start != null && player.jump(target, start)) return
        val skip = settings.choice.skipCode
        skipCode = skip
        read(target, chooseVoice, start ?: ReadingStart(0, 0)) {
            withContext(worker) { spokenParts(parseMarkdown(markdown, pictures = true), skip) }
        }
    }

    fun sample(machine: Machine?) =
        read(sampleTarget.copy(machine = machine?.entry?.id.orEmpty()), {}) { listOf(SAMPLE) }

    private fun read(
        target: ReadTarget,
        chooseVoice: () -> Unit,
        start: ReadingStart = ReadingStart(0, 0),
        text: suspend () -> List<String>,
    ) {
        player.read(target, start) {
            if (listens) throw ReadingFailed(DICTATING)
            val parts = text()
            if (start.part !in parts.indices || start.offset !in parts[start.part].indices)
                throw ReadingFailed(NOTHING_TO_READ)
            val ready = voice(target.machine)
            if (ready == null) {
                chooseVoice()
                null
            } else Prepared(parts, ready.voice, hold(ready.from))
        }
    }

    /**
     * The voice that the person chose, for a text of the [computer] with this id. Null when that
     * voice is not ready to read. Throws [ReadingFailed].
     */
    suspend fun voice(computer: String): ReadyVoice? {
        val choice = settings.choice
        if (choice.with == ReadWith.DEVICE) return ReadyVoice(phoneVoice(), null)
        val session = all.find { it.entry.id == computer }
        val machine = choice.machine(all, session)
        val sessions = machine?.sessions
        val connected = machine?.connected()
        if (sessions == null || connected == null) {
            val problem = settings.missing(machine)
            throw ReadingFailed(problem.words, problem)
        }
        if (READ_ALOUD !in connected.features) throw ReadingFailed(CANNOT_READ)
        val voice = readyVoice(choice, state(sessions, connected)) ?: return null
        return ReadyVoice(ServerVoice(sessions, voice), machine.connection)
    }

    private suspend fun state(sessions: MachineSessions, on: MachineState.Connected) =
        when (val reply = sessions.actions.readAloud.subscribe(on)) {
            is SessionResult.Success -> reply.value
            is SessionResult.Failure -> throw ReadingFailed(reply.message.dictationMessage())
        }
}

/** A voice to read with, and the connection that it needs. */
internal class ReadyVoice(val voice: Voice, val from: MachineConnection?)

/** The voice chosen, or null while it cannot read. */
internal fun readyVoice(choice: ReadAloudChoice, state: ReadAloudState): ReadingVoice? =
    if (choice.with == ReadWith.CLOUD)
        state.cloud?.let(choice::shown)?.takeIf(choice::ready)?.let(choice::voice)
    else {
        val voice = state.voices.find { it.id == choice.modelVoice } ?: state.voices.firstOrNull()
        voice?.takeIf { state.model.download.state == "ready" }?.let { ReadingVoice.Model(it.id) }
    }
