package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationEvent
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.protocol.readDictationEvent
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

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

/** The one thing the provider needs next on [machine], and what happens until it is there. */
private fun CloudProvider.missingWords(name: String, machine: String): String {
    val until = "the model on $machine is used."
    return when {
        !keySet -> "$name has no key on $machine yet. Until it has one, $until"
        !consented ->
            "You have not allowed sending what you dictate to $name yet. Until you do, $until"
        else ->
            "$name has no model on $machine yet. Set one in the desktop app. Until it has one, $until"
    }
}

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

private fun DictationState.provider(chosen: String) =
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

    private fun earlierOnDesktop(computer: String) =
        if (shared.of(Settings.dictationCloud, computer) != true) LOCAL_ENGINE
        else shared.of(Settings.dictationProvider, computer) ?: FIRST_PROVIDER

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
        val moved =
            shared.seenBeside.let { last ->
                if (last == null) engine != LOCAL_ENGINE else last != engine
            } && shared.changedElsewhere(speechPlace)
        shared.markSeen(speechPlace, engine)
        if (!moved) return null
        val to =
            if (engine == LOCAL_ENGINE) name else "${providerNames[engine] ?: engine} through $name"
        return "Speech now goes to $to, as chosen on another device."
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

@Composable
internal fun DictationPage(machines: List<Machine>, back: (() -> Unit)?) {
    val voice = LocalVoice.current
    val states = machines.map { it to it.state() }
    val able =
        states
            .filter { (_, state) ->
                (state as? MachineState.Connected)?.features?.contains("dictation") == true
            }
            .map { it.first }
    Page("Dictation", back, Modifier.testTag("dictation-settings")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            if (able.isEmpty()) {
                Quiet(
                    LineIcons.mic,
                    if (states.any { loads(it.second) }) CONNECTING
                    else "Connect to a server that dictates to choose how it does.",
                )
                return@Column
            }
            DictateWithSection(able, voice)
            for (machine in able) key(machine.entry.id) { MachineDictation(machine, voice) }
            ConversationSection(voice)
        }
    }
}

/** The choice that holds for every computer. */
@Composable
private fun DictateWithSection(machines: List<Machine>, voice: VoiceSettings) {
    val used = machines.map { voice.engine(it.computer) }.distinct()
    val engine = used.singleOrNull()
    val service = voice.service ?: used.find { it in cloudProviders } ?: cloudProviders.first()
    Group(
        "Dictate with",
        if (engine == null) "Until you choose, each computer keeps what was chosen for it before."
        else null,
    )
    Choice(
        "A model on a computer",
        "Sound goes to the computer of the session and no further.",
        engine == LOCAL_ENGINE,
        "dictate-with-model",
    ) {
        voice.chooseModel()
    }
    val cloud = engine != null && engine != LOCAL_ENGINE
    Choice(
        "A cloud service",
        "Sound goes to the computer of the session, and from there to the service.",
        cloud,
        "dictate-with-cloud",
    ) {
        voice.chooseCloud(service)
    }
    if (!cloud) return
    Group("Service")
    Column(Modifier.selectableGroup()) {
        for (id in cloudProviders) Option(
            providerNames.getValue(id),
            "service-$id",
            engine == id,
        ) {
            voice.chooseCloud(id)
        }
    }
}

@Composable
private fun ConversationSection(voice: VoiceSettings) {
    Group(
        "Voice conversation",
        "Talk with a session. It sends what you say when you pause, and reads the answer aloud.",
    )
    Caption("Pause that ends a message", Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
    Column(Modifier.selectableGroup()) {
        for (ms in CONVERSATION_PAUSES) Option(
            "%.1f seconds".format(java.util.Locale.ROOT, ms / 1000f),
            "conversation-pause-$ms",
            voice.pauseMs == ms,
        ) {
            voice.choosePause(ms)
        }
    }
    Caption(
        "Read answers, never code blocks, tables, steps or tool calls",
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
    )
    Column(Modifier.selectableGroup()) {
        for ((only, name) in listOf(false to "In full", true to "Only the first part")) Option(
            name,
            if (only) "conversation-first-part" else "conversation-in-full",
            voice.firstPart == only,
        ) {
            voice.chooseFirstPart(only)
        }
    }
}

@Composable
private fun MachineDictation(machine: Machine, voice: VoiceSettings) {
    val sessions = machine.sessions ?: return
    val connected = machine.state() as? MachineState.Connected ?: return
    val scope = rememberCoroutineScope()
    var state by remember { mutableStateOf<DictationState?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(connected) {
        when (val result = sessions.actions.dictation.subscribe(connected)) {
            is SessionResult.Success -> state = result.value
            is SessionResult.Failure -> failure = result.message.dictationMessage()
        }
    }
    LaunchedEffect(connected) {
        sessions.link.events.collect { raw ->
            val event = readDictationEvent(raw)
            if (event is DictationEvent.Changed) state = event.state
        }
    }
    val engines = "dictation-engines" in connected.features
    Group("On ${machine.name}")
    val current =
        state
            ?: run {
                Text(
                    failure ?: "Checking…",
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                return
            }
    val chosen = voice.engine(machine.computer)
    val model = current.models.find { it.id == current.model }
    val provider = current.provider(chosen)
    val name = (provider?.id ?: chosen).let { providerNames[it] ?: it }
    Caption(
        when {
            !engines -> "The server on ${machine.name} is too old to choose here how it dictates."
            chosen == LOCAL_ENGINE -> model?.let { "Uses ${it.name}." } ?: "Has no model."
            provider == null && chosen == FIRST_PROVIDER ->
                "This server has no key for a service. Its model is used."
            provider == null -> "This server has no $name. Its model is used."
            provider.usable() -> "Uses ${provider.model ?: "the standard model"} of $name."
            else -> provider.missingWords(name, machine.name)
        },
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
            .testTag("dictates-${machine.entry.id}"),
    )
    if (!engines)
        UpdateHere(
            { it.entry.id == machine.entry.id },
            Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        )
    if (engines && provider != null && provider.keyBorrowed)
        key(provider.id) {
            BorrowedKey(name) { key ->
                scope.launch {
                    failure =
                        (sessions.actions.dictation.setKey(connected, provider.id, key)
                                as? SessionResult.Failure)
                            ?.message
                            ?.dictationMessage()
                }
            }
        }
    if (engines && provider != null && !(provider.keySet && provider.consented))
        key(provider.id) {
            CloudSetup(provider, name, machine.name) { key ->
                scope.launch {
                    val calls = sessions.actions.dictation
                    val saved =
                        if (key != null) calls.setKey(connected, provider.id, key)
                        else SessionResult.Success(Unit)
                    failure =
                        when (saved) {
                            is SessionResult.Failure -> saved.message.dictationMessage()
                            is SessionResult.Success ->
                                (calls.consent(connected, provider.id, true)
                                        as? SessionResult.Failure)
                                    ?.message
                                    ?.dictationMessage()
                        }
                }
            }
        }
    failure?.let {
        Text(
            it,
            Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag("dictation-failure"),
            color = MaterialTheme.colorScheme.error,
        )
    }
    current.cleanUp?.let { on ->
        Row(
            Modifier.fillMaxWidth()
                .toggleable(on, role = Role.Switch) {
                    scope.launch {
                        (sessions.actions.dictation.cleanUp(connected, it)
                                as? SessionResult.Failure)
                            ?.let { failed -> failure = failed.message.dictationMessage() }
                    }
                }
                .testTag("clean-up-${machine.entry.id}")
                .heightIn(min = 56.dp)
                .padding(horizontal = 20.dp, vertical = 8.dp),
            Arrangement.spacedBy(16.dp),
            Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text("Clean-up by model", style = MaterialTheme.typography.bodyLarge)
                Text(
                    "The model that writes titles puts words from your word list right. It gets the text you dictate, and costs a little usage.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            Switch(on, null)
        }
    }
}

@Composable
private fun Choice(
    title: String,
    detail: String,
    selected: Boolean,
    tag: String,
    choose: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .selectable(selected, role = Role.RadioButton, onClick = choose)
            .testTag(tag)
            .heightIn(min = 56.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        RadioButton(selected, null)
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(
                detail,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

/** Says that the key is the one from reading aloud, and takes a separate one. */
@Composable
private fun BorrowedKey(name: String, save: (String) -> Unit) {
    val key = remember { TextFieldState() }
    var adding by remember { mutableStateOf(false) }
    Column(
        Modifier.padding(horizontal = 20.dp).padding(bottom = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        Text(
            "Uses the key from read aloud.",
            Modifier.testTag("borrowed-key"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
        if (adding) {
            PasswordField(key, "$name key", Modifier.testTag("separate-key"))
            Action("Save key", "separate-key-save", enabled = key.text.isNotBlank()) {
                save(key.text.toString().trim())
                key.clearText()
            }
        } else Action("Add separate key", "separate-key-add") { adding = true }
    }
}

@Composable
private fun CloudSetup(
    provider: CloudProvider,
    name: String,
    machine: String,
    save: (String?) -> Unit,
) {
    val key = remember { TextFieldState() }
    var agreed by remember { mutableStateOf(false) }
    Column(
        Modifier.padding(horizontal = 20.dp).padding(bottom = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        if (!provider.keySet) PasswordField(key, "$name key", Modifier.testTag("cloud-key"))
        Row(
            Modifier.fillMaxWidth()
                .toggleable(agreed, role = Role.Checkbox) { agreed = it }
                .testTag("cloud-consent"),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            androidx.compose.material3.Checkbox(agreed, null)
            Text(
                "Send what I dictate and the word list from $machine to $name.",
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Action(
            if (provider.keySet) "Use $name" else "Save key and use $name",
            "cloud-save",
            enabled = agreed && (provider.keySet || key.text.isNotBlank()),
            look = Look.FILLED,
        ) {
            save(key.text.toString().trim().takeIf { !provider.keySet })
            key.clearText()
        }
    }
}
