package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

internal const val LOCAL_ENGINE = "local"

/** The first cloud provider that a computer has a key for, until the person chooses one. */
internal const val FIRST_PROVIDER = "first"

internal val providerNames =
    mapOf(
        "openai" to "OpenAI",
        "xai" to "xAI",
        "groq" to "Groq",
        "openrouter" to "OpenRouter",
        "custom" to "Custom",
    )

/** A cloud provider takes speech only with a key and consent on that server. */
internal fun CloudProvider.usable() = keySet && consented && (id != "custom" || model != null)

/**
 * Where a dictation on a connection turns speech into text: the chosen cloud provider once it is
 * usable there, else the local model. Null leaves it to the server, which has no
 * `dictation-engines`.
 */
internal fun dictationEngine(
    chosen: String?,
    state: DictationState,
    engines: Boolean,
): String? {
    if (!engines) return null
    if (chosen == null || chosen == LOCAL_ENGINE) return LOCAL_ENGINE
    return state.provider(chosen)?.takeIf { it.usable() }?.id ?: LOCAL_ENGINE
}

internal fun DictationState.provider(chosen: String) =
    if (chosen == FIRST_PROVIDER) cloud.find { it.keySet } else cloud.find { it.id == chosen }

/** Whether a model on a computer or a cloud service turns speech into text. */
internal enum class DictateWith(val word: String) {
    MODEL("model"),
    CLOUD("cloud"),
}

/** Settings that say where dictated speech goes, on this phone or on a desktop app. */
private val speechPlace =
    listOf(
        Settings.dictationWith,
        Settings.dictationService,
        Settings.dictationCloud,
        Settings.dictationProvider,
        Settings.dictationComputer,
        Settings.dictationModelComputer,
        Settings.dictationCloudComputer,
    )

/** How dictation and voice conversations work, which the person's other devices share. */
@Stable
internal class VoiceSettings(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
    private val shared: SharedSettings = sharedSettings(scope, context, io),
) {
    private val store = OrderedPreferences("voice", scope, context, io)

    /** Null until it is chosen for every computer. [engines] then says it for each one. */
    var kind by mutableStateOf<DictateWith?>(null)
        private set

    /** The cloud service, also while a model is used. Null until one is chosen. */
    var service by mutableStateOf<String?>(null)
        private set

    /** The engine each computer used in an earlier version of this app. */
    var engines by mutableStateOf(emptyMap<String, String>())
        private set

    private var modelComputer by mutableStateOf(shared[Settings.dictationModelComputer])
    private var cloudComputer by mutableStateOf(shared[Settings.dictationCloudComputer])
    private var earlierComputer by mutableStateOf(shared[Settings.dictationComputer])

    private val renamed = mutableMapOf<String, String>()

    /** How long a pause ends what is said in a voice conversation, in milliseconds. */
    var pauseMs by mutableIntStateOf(DEFAULT_PAUSE_MS)
        private set

    /** Whether a voice conversation reads only the first part of an answer. */
    var firstPart by mutableStateOf(false)
        private set

    init {
        shared.onChange { name ->
            when (name) {
                Settings.dictationWith.name ->
                    kind = DictateWith.entries.find { it.word == shared[Settings.dictationWith] }
                Settings.dictationService.name -> service = shared[Settings.dictationService]
                Settings.dictationModelComputer.name ->
                    modelComputer = shared[Settings.dictationModelComputer]
                Settings.dictationCloudComputer.name ->
                    cloudComputer = shared[Settings.dictationCloudComputer]
                Settings.dictationComputer.name ->
                    earlierComputer = shared[Settings.dictationComputer]
                Settings.conversationPause.name -> pauseMs = shared[Settings.conversationPause]
                Settings.conversationRead.name ->
                    firstPart = shared[Settings.conversationRead] == FIRST
            }
        }
    }

    fun choosePause(ms: Int) {
        if (ms in CONVERSATION_PAUSES) shared[Settings.conversationPause] = ms
    }

    fun chooseFirstPart(only: Boolean) {
        shared[Settings.conversationRead] = if (only) FIRST else FULL
    }

    suspend fun load() {
        shared.load()
        val stored = store.read { it.all } ?: return
        fun text(key: String) = stored[key] as? String
        shared.moveEarlier("voice") {
            this[Settings.dictationWith] = DictateWith.entries.find { it.word == text(KIND) }?.word
            this[Settings.dictationService] = text(SERVICE)?.takeIf { it in cloudProviders }
            this[Settings.conversationPause] =
                (stored[PAUSE] as? Int)?.takeIf { it in CONVERSATION_PAUSES }
            this[Settings.conversationRead] =
                (stored[FIRST_PART] as? Boolean)?.let { if (it) FIRST else FULL }
        }
        engines =
            stored.keys
                .filter { it.startsWith(ENGINE) }
                .map { it.removePrefix(ENGINE) }
                .sortedBy { it in renamed }
                .mapNotNull { id -> text(ENGINE + id)?.let { (renamed[id] ?: id) to it } }
                .filter { (_, engine) -> engine == LOCAL_ENGINE || engine in cloudProviders }
                .toMap()
    }

    /** [LOCAL_ENGINE], a cloud provider, or [FIRST_PROVIDER]. */
    fun engine(computer: String) =
        when (kind) {
            null -> engines[computer] ?: earlierOnDesktop(computer)
            DictateWith.MODEL -> LOCAL_ENGINE
            DictateWith.CLOUD -> service ?: FIRST_PROVIDER
        }

    fun computer(cloud: Boolean): String? =
        when {
            kind == null -> earlierComputer
            cloud -> cloudComputer
            else -> modelComputer
        }?.takeUnless { it in noComputer }

    fun source(cloud: Boolean): String? =
        shared.source(
            when {
                kind == null -> Settings.dictationComputer
                cloud -> Settings.dictationCloudComputer
                else -> Settings.dictationModelComputer
            }
        )

    private fun earlierOnDesktop(computer: String) =
        if (shared.of(Settings.dictationCloud, computer) != true) LOCAL_ENGINE
        else shared.of(Settings.dictationProvider, computer) ?: FIRST_PROVIDER

    fun chooseComputer(cloud: Boolean, computer: String, engine: String = FIRST_PROVIDER) {
        if (kind == null) {
            if (cloud && engine in cloudProviders) chooseCloud(engine)
            else choose(if (cloud) DictateWith.CLOUD else DictateWith.MODEL)
        }
        shared[if (cloud) Settings.dictationCloudComputer else Settings.dictationModelComputer] =
            computer
    }

    fun chooseModel() = choose(DictateWith.MODEL)

    fun chooseCloud(provider: String) {
        shared[Settings.dictationService] = provider
        choose(DictateWith.CLOUD)
    }

    private fun choose(kind: DictateWith) {
        shared.copyWhereMissing(
            "dictation.computer",
            listOf("dictation.modelComputer", "dictation.cloudComputer"),
        )
        shared[Settings.dictationWith] = kind.word
    }

    /**
     * Says where speech goes as a dictation on the computer [name] starts with [engine], when
     * another device moved it since the last one here. Null otherwise.
     */
    fun movedSpeech(engine: String, name: String): String? {
        val chosen = computer(engine != LOCAL_ENGINE)
        val destination = if (chosen == null) engine else "$engine/$chosen"
        val moved =
            shared.seenBeside.let { last ->
                if (last == null) destination != LOCAL_ENGINE else last != destination
            } && shared.changedElsewhere(speechPlace)
        shared.markSeen(speechPlace, destination)
        if (!moved) return null
        val to =
            if (engine == LOCAL_ENGINE) name else "${providerNames[engine] ?: engine} through $name"
        val from = source(engine != LOCAL_ENGINE)
        val device = shared.computers.entries.value.find { it.id == from }?.name ?: "another device"
        return "Speech now goes to $to, as chosen on $device."
    }

    /**
     * Gives the engine saved for one name of a computer to another. It replaces the one the new
     * name has: the old name is only written to before the new one is known.
     */
    fun rename(from: String, to: String) {
        renamed[from] = to
        engines[from]?.let { engines = engines - from + (to to it) }
        store.move(ENGINE + from, ENGINE + to)
    }

    private companion object {
        const val KIND = "dictation.with"
        const val SERVICE = "dictation.service"
        const val ENGINE = "engine."
        const val PAUSE = "conversation.pause"
        const val FIRST_PART = "conversation.first"
        const val FIRST = "first"
        const val FULL = "full"
    }
}

internal val CONVERSATION_PAUSES = listOf(600, 900, 1200, 1800)
internal const val DEFAULT_PAUSE_MS = 900

internal val LocalVoice = staticCompositionLocalOf { VoiceSettings() }
