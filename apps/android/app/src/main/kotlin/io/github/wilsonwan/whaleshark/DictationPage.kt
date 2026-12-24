package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val rowRoom = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)

private val dictateWays =
    listOf(
        PickEntry(
            DictateWith.MODEL.word,
            "A model on a computer",
            "Sound goes to the computer of the session and no further.",
        ),
        PickEntry(
            DictateWith.CLOUD.word,
            "A cloud service",
            "Sound goes to the computer of the session, and from there to the service.",
        ),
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

/** The [machine] is the one the person looks at. Dictation is tried there when it can dictate. */
@Composable
internal fun DictationPage(machine: Machine?, machines: List<Machine>, back: (() -> Unit)?) {
    val voice = LocalVoice.current
    val states = machines.map { it.state() }
    val able = machines.filterIndexed { index, _ ->
        (states[index] as? Connected)?.features?.contains("dictation") == true
    }
    Page("Dictation", back, Modifier.testTag("dictation-settings")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            if (able.isEmpty()) {
                Quiet(
                    LineIcons.mic,
                    if (states.any(::loads)) CONNECTING
                    else "Connect to a server that dictates to choose how it does.",
                )
                return@Column
            }
            val several = able.size > 1
            val tried = able.find { it.entry.id == machine?.entry?.id } ?: able.first()
            val speeches = able.map { key(it.entry.id) { rememberSpeech(it) } }
            speeches[able.indexOf(tried)]?.let {
                TryDictation(it, voice.engine(tried.computer), tried.name.takeIf { several })
            }
            DictateWithRows(able, voice)
            for ((index, one) in able.withIndex()) key(one.entry.id) {
                if (several) Group("On ${one.name}")
                speeches[index]?.let { MachineDictation(one, it, voice) }
            }
        }
    }
}

/** The choice that holds for every computer. */
@Composable
private fun DictateWithRows(machines: List<Machine>, voice: VoiceSettings) {
    val used = machines.map { voice.engine(it.computer) }.distinct()
    val engine = used.singleOrNull()
    val service = voice.service ?: used.find { it in cloudProviders } ?: cloudProviders.first()
    val way =
        when (engine) {
            null -> null
            LOCAL_ENGINE -> DictateWith.MODEL.word
            else -> DictateWith.CLOUD.word
        }
    PickRow(
        "Dictate with",
        "dictate-with",
        dictateWays,
        way,
        dictateWays.find { it.id == way }?.detail
            ?: "Until you choose, each computer keeps what was chosen for it before.",
    ) {
        if (it == DictateWith.MODEL.word) voice.chooseModel() else voice.chooseCloud(service)
    }
    if (way == DictateWith.CLOUD.word)
        PickRow(
            "Service",
            "service",
            cloudProviders.map { PickEntry(it, providerNames.getValue(it)) },
            engine,
            choose = voice::chooseCloud,
        )
}

@Composable
private fun MachineDictation(machine: Machine, speech: SpeechOn, voice: VoiceSettings) {
    val state = speech.state
    val failure = speech.failure
    if (state == null) {
        Text(
            failure ?: "Checking…",
            Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        return
    }
    val engines = speech.engines
    val chosen = voice.engine(machine.computer)
    val provider = state.provider(chosen)
    val name = (provider?.id ?: chosen).let { providerNames[it] ?: it }
    val note =
        when {
            !engines -> "The server on ${machine.name} is too old to choose here how it dictates."
            chosen == LOCAL_ENGINE -> null
            provider == null && chosen == FIRST_PROVIDER ->
                "This server has no key for a service. Its model is used."
            provider == null -> "This server has no $name. Its model is used."
            provider.usable() -> null
            else -> provider.missingWords(name, machine.name)
        }
    if (note != null) Caption(note, rowRoom.testTag("dictates-${machine.entry.id}"))
    if (!engines) UpdateHere({ it.entry.id == machine.entry.id }, rowRoom)
    if (engines && provider != null) key(provider.id) { ServiceSetup(speech, provider, name) }
    if ((dictationEngine(chosen, state, engines) ?: state.provider) == LOCAL_ENGINE) {
        var choosing by remember { mutableStateOf(false) }
        val model = state.models.find { it.id == state.model }
        NavRow(
            "Speech model",
            "speech-model",
            model?.missing(),
            model?.name?.oneLine() ?: "None",
        ) {
            choosing = true
        }
        if (choosing) SpeechModelSheet(speech) { choosing = false }
    }
    state.cleanUp?.let { on ->
        SwitchRow(
            "Clean-up by model",
            "clean-up-${machine.entry.id}",
            on,
            "The model that writes titles puts words from your word list right. It gets the text you dictate, and costs a little usage.",
        ) { next ->
            speech.change { cleanUp(it, next) }
        }
    }
    if (failure != null) Box(rowRoom.testTag("dictation-failure")) { MessageLine(failure) }
}

/** What a service still needs on this computer. */
@Composable
private fun ServiceSetup(speech: SpeechOn, provider: CloudProvider, name: String) {
    if (provider.keyBorrowed)
        BorrowedKey(name) { key -> speech.change { setKey(it, provider.id, key) } }
    if (!(provider.keySet && provider.consented))
        CloudSetup(provider, name, speech.sessions.name) { key ->
            speech.change {
                val saved =
                    if (key == null) SessionResult.Success(Unit) else setKey(it, provider.id, key)
                if (saved is SessionResult.Failure) saved else consent(it, provider.id, true)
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
            Checkbox(agreed, null)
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
