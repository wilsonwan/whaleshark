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
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.TitleWriter
import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val rowRoom = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)

private const val PHONE = "phone"

private fun dictateWays(model: String?, cloud: String?) =
    listOf(
        PickEntry(PHONE, "This phone", "Sound stays on this phone."),
        PickEntry(
            DictateWith.MODEL.word,
            "A model on a computer",
            model?.let { "Sound goes to $it and no further." }
                ?: "The model computer is not connected.",
        ),
        PickEntry(
            DictateWith.CLOUD.word,
            "A cloud service",
            cloud?.let { "Sound goes to $it, and from there to the service." }
                ?: "The service computer is not connected.",
        ),
    )

/** The one thing the provider needs next on [machine], and what happens until it is there. */
private fun CloudProvider.missingWords(name: String, machine: String, fallback: String): String {
    val until = "the model on $fallback is used."
    return when {
        !keySet -> "$name has no key on $machine yet. Until it has one, $until"
        !consented ->
            "You have not allowed sending what you dictate to $name yet. Until you do, $until"
        else ->
            "$name has no model on $machine yet. Set one in the desktop app. Until it has one, $until"
    }
}

/** The [machine] is the one the person looks at. */
@Composable
internal fun DictationPage(machine: Machine?, machines: List<Machine>, back: (() -> Unit)?) {
    val voice = LocalVoice.current
    val sessionId = machine?.let { retain { it.entry.id } }
    val states = machines.associateWith { it.state() }
    val computers = oncePerComputer(machines)
    val able = computers.thatDictate(computers.map(states::get))
    Page("Dictation", back, Modifier.testTag("dictation-settings")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            val phone = LocalPhoneSettings.current
            SwitchRow(
                "Enable dictation",
                "enable-dictation",
                phone.dictationEnabled,
                "Turn off to hide recording controls and disable dictation shortcuts on this device.",
            ) {
                phone.dictationEnabled(it)
            }
            if (!phone.dictationEnabled) return@Column
            val several = able.size > 1
            val session = machines.find { it.entry.id == sessionId }
            fun destination(cloud: Boolean): Machine? {
                val wanted = voice.computer(cloud) ?: return session
                return machines.forSpeech(wanted)
            }
            val model = destination(false)
            val cloud = destination(true)
            val chosen = voice.engine((cloud ?: session)?.computer.orEmpty())
            fun description(cloud: Boolean) =
                if (voice.computer(cloud) == null) "the computer of the session"
                else destination(cloud)?.name
            val wantsCloud = chosen != LOCAL_ENGINE
            DictateWithRows(
                able,
                voice,
                dictateWays(description(false), description(true)),
                voice.computer(wantsCloud) != null && destination(wantsCloud)?.connected() == null,
            )
            if (phone.dictateOnPhone) {
                PhoneStatus(phone.recognition)
                return@Column
            }
            val speeches = able.associateWith { key(it.entry.id) { rememberSpeech(it) } }
            val service = speeches[cloud]
            val useModel =
                chosen == LOCAL_ENGINE ||
                    service?.engines == true &&
                        service.state?.let { dictationEngine(chosen, it, true) == LOCAL_ENGINE } ==
                            true
            val tried = if (useModel) model else cloud
            val trial = speeches[tried]?.takeIf { it.engines || tried == session }
            val source = voice.source(chosen != LOCAL_ENGINE) ?: voice.source(!useModel)
            source?.let { id ->
                val listed by LocalSharers.current.settings.computers.entries.collectAsState()
                val from =
                    machines.find { it.serverId == id }?.name
                        ?: listed.find { it.id == id }?.name
                        ?: "another device"
                val here =
                    when {
                        tried == null || tried !in able -> "Not connected here"
                        trial == null -> "Update the server on ${tried.name}"
                        else -> "Using ${tried.name}"
                    }
                Caption("From $from · $here", rowRoom)
            }
            trial?.let {
                TryDictation(
                    it,
                    if (useModel) LOCAL_ENGINE else chosen,
                    tried?.name?.takeIf { several },
                )
            }
            fun reasons(forCloud: Boolean) = computers.associateWith { one ->
                speeches[one].reason(forCloud, chosen)
            }
            SpeechComputer(
                computers,
                voice.computer(wantsCloud),
                wantsCloud,
                false,
                reasons(wantsCloud),
                engine = chosen,
            )
            if (
                wantsCloud &&
                    useModel &&
                    voice.computer(false) != null &&
                    model?.connected() == null
            ) {
                Group("Fallback model")
                SpeechComputer(
                    computers,
                    voice.computer(false),
                    false,
                    false,
                    reasons(false),
                    tag = "fallback-computer",
                )
            }
            if (able.isEmpty() && voice.computer(wantsCloud) == null) {
                Quiet(
                    LineIcons.mic,
                    if (states.values.any(::loads)) CONNECTING
                    else "Connect to a server that dictates to choose how it does.",
                )
                return@Column
            }
            val perSession = voice.computer(false) == null && voice.computer(true) == null
            for (one in able) key(one.entry.id) {
                if (several) Group("On ${one.name}")
                speeches[one]?.let {
                    val engine =
                        if (voice.computer(true) == null || one == cloud) voice.engine(one.computer)
                        else LOCAL_ENGINE
                    val fallback = if (perSession) one.name else model?.name
                    val showModel = if (perSession) null else useModel && one == model
                    MachineDictation(
                        one,
                        it,
                        engine,
                        fallback,
                        showModel,
                        perSession || one == tried,
                    )
                }
            }
        }
    }
}

/** The choice that holds for every computer. */
@Composable
private fun DictateWithRows(
    machines: List<Machine>,
    voice: VoiceSettings,
    dictateWays: List<PickEntry>,
    missing: Boolean,
) {
    val used = machines.dictationEngines(voice)
    val engine = if (used.isEmpty()) voice.engine("") else used.singleOrNull()
    val service = voice.service ?: used.find { it in cloudProviders } ?: cloudProviders.first()
    val phone = LocalPhoneSettings.current
    val way =
        if (phone.dictateOnPhone) PHONE
        else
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
        if (missing || way == PHONE) null
        else
            dictateWays.find { it.id == way }?.detail
                ?: "Until you choose, each computer keeps what was chosen for it before.",
    ) {
        phone.dictateOnPhone(it == PHONE)
        when (it) {
            DictateWith.MODEL.word -> voice.chooseModel()
            DictateWith.CLOUD.word ->
                if (voice.kind != DictateWith.CLOUD) voice.chooseCloud(service)
        }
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
private fun PhoneStatus(recognition: PhoneRecognition) {
    val access = rememberMicrophoneAccess()
    val state by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    var status by remember(recognition) { mutableStateOf("Checking offline speech…") }
    var allowed by remember { mutableStateOf(access.allowed()) }
    LaunchedEffect(recognition, state, access.asking) {
        if (state != Lifecycle.State.RESUMED || access.asking) return@LaunchedEffect
        allowed = access.allowed()
        status =
            if (!recognition.available()) NO_RECOGNITION
            else if (!allowed) "Microphone access is needed to dictate." else recognition.status()
    }
    Caption(
        "Sound stays on this phone. The words go to the session’s computer when you press Send, or when it reconnects after you send.",
        rowRoom,
    )
    Caption(status, rowRoom.testTag("phone-recognition"))
    if (!allowed && status != NO_RECOGNITION)
        Box(rowRoom) {
            Action("Allow microphone access", "allow-microphone", enabled = !access.asking) {
                access.given()
            }
        }
}

@Composable
private fun MachineDictation(
    machine: Machine,
    speech: SpeechOn,
    chosen: String,
    fallback: String?,
    showModel: Boolean?,
    showOptions: Boolean,
) {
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
    val provider = state.provider(chosen)
    val name = (provider?.id ?: chosen).let { providerNames[it] ?: it }
    val modelUsed = if (fallback == machine.name) "Its model" else "The model on $fallback"
    val note =
        when {
            !engines -> "The server on ${machine.name} is too old to choose here how it dictates."
            chosen == LOCAL_ENGINE -> null
            provider?.usable() == true -> null
            fallback == null -> null
            provider == null && chosen == FIRST_PROVIDER ->
                "This server has no key for a service. $modelUsed is used."
            provider == null -> "This server has no $name. $modelUsed is used."
            else -> provider.missingWords(name, machine.name, fallback)
        }
    if (note != null) Caption(note, rowRoom.testTag("dictates-${machine.entry.id}"))
    if (!engines) UpdateHere({ it.entry.id == machine.entry.id }, rowRoom)
    if (engines && provider != null) key(provider.id) { ServiceSetup(speech, provider, name) }
    val local =
        showModel ?: ((dictationEngine(chosen, state, engines) ?: state.provider) == LOCAL_ENGINE)
    if (local) {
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
    if (showOptions) RecognitionRows(speech, state, local)
    state.cleanUp?.let { on ->
        val settings = machine.settings()
        val choice =
            settings?.dictationWriter?.takeIf { "short-text-writers" in speech.connection.features }
        val writer =
            when (val selected = choice?.writer ?: settings?.titleWriter) {
                TitleWriter.Api -> choice?.model ?: settings?.titleApi?.model ?: "Model API"
                is TitleWriter.Chosen ->
                    listOfNotNull(selected.agent, selected.model).joinToString(" · ")
                TitleWriter.Unknown -> "Selected writer"
                else -> "Session agent"
            }.oneLine()
        val text =
            if ("dictation-corrections" in speech.connection.features)
                "dictated text and nearby draft text"
            else "dictated text"
        val source = if (choice == null) "Follows Written by · $writer" else writer
        SwitchRow(
            "Clean-up by model",
            "clean-up-${machine.entry.id}",
            on,
            "$source. This writer receives $text, never audio, and may charge for usage.",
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
