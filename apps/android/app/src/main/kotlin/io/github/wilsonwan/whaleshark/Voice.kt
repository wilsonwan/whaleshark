package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationEvent
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.protocol.readDictationEvent
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

internal const val LOCAL_ENGINE = "local"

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
    return chosen.takeIf { id -> state.cloud.any { it.id == id && it.usable() } } ?: LOCAL_ENGINE
}

/** Whether a model on a computer or a cloud service turns speech into text. */
internal enum class DictateWith(val word: String) {
    MODEL("model"),
    CLOUD("cloud"),
}

/** How dictation and voice conversations work, as the person chose it on this phone. */
@Stable
internal class VoiceSettings(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("voice", scope, context, io)

    /** Null until it is chosen for every computer. [engines] then says it for each one. */
    var kind by mutableStateOf<DictateWith?>(null)
        private set

    /** The cloud service, also while a model is used. */
    var service by mutableStateOf<String?>(null)
        private set

    /** The engine each computer used in an earlier version. */
    var engines by mutableStateOf(emptyMap<String, String>())
        private set

    private var changed = false
    private val renamed = mutableMapOf<String, String>()

    /** How long a pause ends what is said in a voice conversation, in milliseconds. */
    var pauseMs by mutableIntStateOf(DEFAULT_PAUSE_MS)
        private set

    /** Whether a voice conversation reads only the first part of an answer. */
    var firstPart by mutableStateOf(false)
        private set

    fun choosePause(ms: Int) {
        if (ms !in CONVERSATION_PAUSES) return
        changed = true
        pauseMs = ms
        store.save { putInt(PAUSE, ms) }
    }

    fun chooseFirstPart(only: Boolean) {
        changed = true
        firstPart = only
        store.save { putBoolean(FIRST_PART, only) }
    }

    suspend fun load() {
        val conversation = store.read {
            it.getInt(PAUSE, DEFAULT_PAUSE_MS) to it.getBoolean(FIRST_PART, false)
        }
        val stored =
            store.read {
                it.all.mapNotNull { (key, value) ->
                    val id = key.removePrefix(ENGINE)
                    (id to value as? String).takeIf { key.startsWith(ENGINE) && value is String }
                }
            } ?: return
        val shared = store.read { it.getString(KIND, null) to it.getString(SERVICE, null) }
        if (changed) return
        shared?.let { (word, provider) ->
            kind = DictateWith.entries.find { it.word == word }
            service = provider?.takeIf { it in cloudProviders }
        }
        conversation?.let { (pause, first) ->
            pauseMs = pause.takeIf { it in CONVERSATION_PAUSES } ?: DEFAULT_PAUSE_MS
            firstPart = first
        }
        engines =
            stored
                .sortedBy { (id, _) -> id in renamed }
                .mapNotNull { (id, engine) -> engine?.let { (renamed[id] ?: id) to it } }
                .filter { (_, engine) -> engine == LOCAL_ENGINE || engine in cloudProviders }
                .toMap()
    }

    fun engine(computer: String) =
        when (kind) {
            null -> engines[computer]
            DictateWith.MODEL -> null
            DictateWith.CLOUD -> service
        } ?: LOCAL_ENGINE

    fun chooseModel() {
        changed = true
        kind = DictateWith.MODEL
        store.save { putString(KIND, DictateWith.MODEL.word) }
    }

    fun chooseCloud(provider: String) {
        changed = true
        kind = DictateWith.CLOUD
        service = provider
        store.save {
            putString(KIND, DictateWith.CLOUD.word)
            putString(SERVICE, provider)
        }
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
    }
}

internal val CONVERSATION_PAUSES = listOf(600, 900, 1200, 1800)
internal const val DEFAULT_PAUSE_MS = 900

internal val LocalVoice = staticCompositionLocalOf { VoiceSettings() }

@Composable
internal fun DictationPage(machines: List<Machine>, back: (() -> Unit)?) {
    val voice = LocalVoice.current
    val able = machines.filter {
        (it.state() as? MachineState.Connected)?.features?.contains("dictation") == true
    }
    Page("Dictation", back, Modifier.testTag("dictation-settings")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            if (able.isEmpty()) {
                Quiet(LineIcons.mic, "Connect to a server that dictates to choose how it does.")
                return@Column
            }
            DictateWithSection(able, voice)
            for (machine in able) key(machine.entry.id) { MachineDictation(machine, voice) }
            if (VOICE_CONVERSATION_OFFERED) ConversationSection(voice)
        }
    }
}

/** The choice that holds for every computer. */
@Composable
private fun DictateWithSection(machines: List<Machine>, voice: VoiceSettings) {
    val used = machines.map { voice.engine(it.computer) }.distinct()
    val engine = used.singleOrNull()
    val service = voice.service ?: used.find { it != LOCAL_ENGINE } ?: cloudProviders.first()
    Group(
        "Dictate with",
        if (engine == null) "Until you choose, each computer keeps what was chosen for it before."
        else null,
    )
    Choice(
        "A model on a computer",
        "The sound goes to the computer of the session and no further.",
        engine == LOCAL_ENGINE,
        "dictate-with-model",
    ) {
        voice.chooseModel()
    }
    val cloud = engine != null && engine != LOCAL_ENGINE
    Choice(
        "A cloud service",
        "The sound goes to the computer of the session, and from there to the service.",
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
        "A conversation listens in a session, sends what you say when you pause, and reads the answer with this phone's voice. Code blocks and tables are never read.",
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
    SwitchRow(
        "Read only the first part",
        "conversation-first-part",
        voice.firstPart,
        "The rest of a long answer stays on screen.",
    ) {
        voice.chooseFirstPart(it)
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
    val provider = current.cloud.find { it.id == chosen }
    val name = providerNames[chosen] ?: chosen
    Caption(
        when {
            !engines -> "Update the server on ${machine.name} to choose here how it dictates."
            chosen == LOCAL_ENGINE -> model?.let { "Uses ${it.name}." } ?: "Has no model."
            provider == null -> "This server has no $name. Its model is used."
            provider.usable() -> "Uses ${provider.model ?: "the standard model"} of $name."
            !provider.keySet -> "$name needs a key here. Until then the model is used."
            else -> "$name needs your consent here. Until then the model is used."
        },
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
            .testTag("dictates-${machine.entry.id}"),
    )
    if (engines && provider != null && !provider.usable())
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
                Text("Clean up the text", style = MaterialTheme.typography.bodyLarge)
                Text(
                    "The session's agent corrects words from the word list on ${machine.name}.",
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
        if (!provider.keySet)
            OutlinedSecureTextField(
                state = key,
                label = { Text("$name key") },
                modifier = Modifier.fillMaxWidth().testTag("cloud-key"),
                keyboardOptions =
                    KeyboardOptions(
                        keyboardType = KeyboardType.Password,
                        autoCorrectEnabled = false,
                    ),
            )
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
