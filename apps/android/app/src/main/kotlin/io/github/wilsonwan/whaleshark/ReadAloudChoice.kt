package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.ReadAloudCloud
import io.github.wilsonwan.whaleshark.protocol.ReadAloudService
import io.github.wilsonwan.whaleshark.protocol.ReadingVoice
import io.github.wilsonwan.whaleshark.saved.Setting
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

internal val readingSpeeds = listOf(0.75, 1.0, 1.25, 1.5, 1.75, 2.0)

internal fun speedLabel(speed: Double) = "${speed.toString().removeSuffix(".0")}×"

internal val readAloudNames =
    mapOf(
        "xai" to "xAI",
        "groq" to "Groq",
        "openrouter" to "OpenRouter",
        "elevenlabs" to "ElevenLabs",
        "custom" to "Custom",
    )

internal enum class ReadWith(val word: String) {
    MODEL("model"),
    CLOUD("cloud"),
    DEVICE("device"),
}

internal const val SESSION_COMPUTER = "session"

/** What a desktop app writes for the computer of the session, and for the one it runs on. */
internal val noComputer = setOf(SESSION_COMPUTER, "local")

internal data class ReadAloudChoice(
    val with: ReadWith = ReadWith.MODEL,
    /** Null until one is chosen. */
    val service: String? = null,
    /** A computer id, [SESSION_COMPUTER], or null until chosen. */
    val modelComputer: String? = null,
    val cloudComputer: String? = null,
    /** Null for the first voice of the model. */
    val modelVoice: String? = null,
    /** The model and the voice chosen for a cloud service, by the name of the service. */
    val models: Map<String, String> = emptyMap(),
    val voices: Map<String, String> = emptyMap(),
    val speed: Double = 1.0,
    val skipCode: Boolean = true,
) {
    val computer
        get() =
            (if (with == ReadWith.CLOUD) cloudComputer else modelComputer)?.takeUnless {
                it in noComputer
            }

    /** The service shown: the one chosen, else the first with a key. */
    fun shown(cloud: ReadAloudCloud): ReadAloudService? =
        cloud.services.find { it.id == service }
            ?: cloud.services.find { it.keySet }
            ?: cloud.services.firstOrNull()

    /** The model and voice to use with [entry]: those chosen, else those it begins with. */
    fun voice(entry: ReadAloudService): ReadingVoice.Cloud {
        val model = models[entry.id] ?: entry.model
        val voice = voices[entry.id] ?: entry.voice.takeIf { model == entry.model }
        return ReadingVoice.Cloud(entry.id, model, voice)
    }

    /** Whether [entry] can read: a key, consent, and a model where it needs one. */
    fun ready(entry: ReadAloudService) =
        entry.keySet && entry.consented && (!entry.hasModels || voice(entry).model != null)

    /**
     * The connection to the chosen computer, one that is open first. [session] is the one of the
     * session. Null when this phone has none to the chosen computer.
     */
    fun machine(machines: List<Machine>, session: Machine?): Machine? {
        val wanted = computer ?: return session
        return machines.forSpeech(wanted)
    }
}

internal fun List<Machine>.forSpeech(wanted: String): Machine? {
    val same = filter { it.computer == wanted || it.entry.id == wanted }
    return same.find { it.connected() != null } ?: same.firstOrNull()
}

internal fun Machine.connected() = sessions?.link?.state?.value as? MachineState.Connected

/** What reads aloud, which the person's other devices share, but for this phone's own voice. */
@Stable
internal class ReadAloudSettings(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val shared: SharedSettings = sharedSettings(scope, context, io),
) {
    private val store = OrderedPreferences("read-aloud", scope, context, io)

    fun missing(machine: Machine?): SpeechProblem {
        val computer = choice.computer
        val listed = shared.computers.entries.value.find { it.id == computer }
        return SpeechProblem(
            computer,
            machine?.name ?: listed?.name,
            choice.with == ReadWith.CLOUD,
            true,
        )
    }

    val hasChoice
        get() =
            shared[Settings.readAloudWith] != null ||
                shared[Settings.readAloudFrom] != null ||
                choice.modelVoice != null

    var choice by mutableStateOf(ReadAloudChoice())
        private set

    /** The name Android has for a voice, or null for the first one that needs no network. */
    var phoneVoice by mutableStateOf<String?>(null)
        private set

    init {
        shared.onChange { name -> if (name.startsWith("readAloud.")) choice = read() }
    }

    suspend fun load() {
        shared.load()
        choice = read()
        phoneVoice = store.read { it.getString(PHONE_VOICE, null) }
    }

    private fun read(): ReadAloudChoice {
        fun chosen(of: (io.github.wilsonwan.whaleshark.saved.ServiceVoice) -> Setting<String?>?) =
            buildMap {
                for ((service, settings) in Settings.readAloudVoices) of(settings)
                    ?.let { shared[it] }
                    ?.let { put(service, it) }
            }
        val with = ReadWith.entries.find { it.word == shared[Settings.readAloudWith] }
        val from = shared[Settings.readAloudFrom]
        val earlier = from?.takeUnless { it == ReadWith.DEVICE.word || it == "local" }
        fun computer(setting: Setting<String?>) = if (with == null) earlier else shared[setting]
        return ReadAloudChoice(
            with ?: if (from == ReadWith.DEVICE.word) ReadWith.DEVICE else ReadWith.MODEL,
            shared[Settings.readAloudService].takeIf { with != null },
            computer(Settings.readAloudModelComputer),
            computer(Settings.readAloudCloudComputer),
            shared[Settings.readAloudModelVoice],
            chosen { it.model },
            chosen { it.voice },
            shared[Settings.readAloudSpeed],
            shared[Settings.readAloudSkipCode],
        )
    }

    /** Keeps a choice, with what the person did not change as it is now. */
    fun choose(change: ReadAloudChoice.() -> ReadAloudChoice) {
        val next = choice.change()
        shared[Settings.readAloudService] = next.service
        if (shared[Settings.readAloudModelComputer] != next.modelComputer)
            shared[Settings.readAloudModelComputer] = next.modelComputer
        if (shared[Settings.readAloudCloudComputer] != next.cloudComputer)
            shared[Settings.readAloudCloudComputer] = next.cloudComputer
        shared[Settings.readAloudWith] = next.with.word
    }

    fun chooseModelVoice(voice: String) {
        shared[Settings.readAloudModelVoice] = voice
    }

    fun chooseModel(service: String, model: String) {
        val settings = Settings.readAloudVoices.getValue(service)
        shared[settings.model ?: return] = model
        shared[settings.voice] = null
    }

    fun chooseVoice(service: String, voice: String) {
        shared[Settings.readAloudVoices.getValue(service).voice] = voice
    }

    fun chooseSpeed(speed: Double) {
        shared[Settings.readAloudSpeed] = speed
    }

    fun skipCode(skip: Boolean) {
        shared[Settings.readAloudSkipCode] = skip
    }

    fun choosePhoneVoice(name: String) {
        phoneVoice = name
        store.save { putString(PHONE_VOICE, name) }
    }

    private companion object {
        const val PHONE_VOICE = "voice"
    }
}

internal val LocalReadAloud = staticCompositionLocalOf<ReadAloud?> { null }
