package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.KeySharing
import io.github.wilsonwan.whaleshark.protocol.MAX_CUSTOM_ADDRESS_LENGTH
import io.github.wilsonwan.whaleshark.protocol.NamedChoice
import io.github.wilsonwan.whaleshark.protocol.READ_ALOUD
import io.github.wilsonwan.whaleshark.protocol.ReadAloudCloud
import io.github.wilsonwan.whaleshark.protocol.ReadAloudService
import io.github.wilsonwan.whaleshark.protocol.ReadAloudState
import io.github.wilsonwan.whaleshark.protocol.isCloudKey
import io.github.wilsonwan.whaleshark.protocol.isCloudModel
import io.github.wilsonwan.whaleshark.protocol.isCloudVoice
import io.github.wilsonwan.whaleshark.protocol.readReadAloudEvent
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** An entry of a list to choose from. */
internal data class PickEntry(val id: String, val name: String, val detail: String? = null)

@Composable
internal fun PickSheet(
    title: String,
    tag: String,
    picks: List<PickEntry>,
    chosen: String?,
    close: () -> Unit,
    choose: (String) -> Unit,
) =
    Sheet(title, close) {
        LazyColumn(
            Modifier.weight(1f, fill = false).selectableGroup().testTag("$tag-list"),
            contentPadding = PaddingValues(vertical = 8.dp),
        ) {
            items(picks) { pick ->
                Option(pick.name, "$tag-${pick.id}", pick.id == chosen, detail = pick.detail) {
                    choose(pick.id)
                    close()
                }
            }
        }
    }

@Composable
private fun PickRow(
    title: String,
    tag: String,
    picks: List<PickEntry>,
    chosen: String?,
    detail: String? = null,
    value: String? = picks.find { it.id == chosen }?.name,
    choose: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    NavRow(title, tag, detail, value, picks.isNotEmpty()) { open = true }
    if (open) PickSheet(title, tag, picks, chosen, { open = false }, choose)
}

internal const val CONNECTING = "Connecting…"

private val ways =
    listOf(
        ReadWith.MODEL to "A model on a computer",
        ReadWith.CLOUD to "A cloud service",
        ReadWith.DEVICE to "This device's voice",
    )

/** One connection to each computer, an open one where there are several. */
private fun oncePerComputer(machines: List<Machine>) =
    machines
        .groupBy { it.computer }
        .values
        .map { same -> same.find { it.connected() != null } ?: same.first() }

@Composable
internal fun ReadAloudPage(machines: List<Machine>, back: (() -> Unit)?) {
    val reader = LocalReadAloud.current ?: return
    val settings = reader.settings
    val choice = settings.choice
    for (machine in machines) machine.state()
    val computers = oncePerComputer(machines)
    val connected = computers.find { it.connected() != null } ?: computers.firstOrNull()
    val chosen = choice.machine(machines, null)
    val machine = if (choice.computer == null) connected else chosen
    val source = if (choice.with == ReadWith.DEVICE) null else machine
    val served = source?.let { key(it.entry.id) { rememberServed(it) } }
    val state = served?.state
    val cloud = state?.cloud
    val service = cloud?.let(choice::shown)
    Page("Read aloud", back, Modifier.testTag("read-aloud-settings")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Group("Read with")
            Column(Modifier.selectableGroup()) {
                for ((with, name) in ways) Option(
                    name,
                    "read-with-${with.word}",
                    choice.with == with,
                ) {
                    settings.choose { copy(with = with) }
                }
            }
            if (choice.with != ReadWith.DEVICE && (computers.size > 1 || choice.computer != null))
                ComputerRow(computers, choice, chosen) { computer ->
                    settings.choose {
                        if (with == ReadWith.CLOUD) copy(cloudComputer = computer)
                        else copy(modelComputer = computer)
                    }
                }
            Caption(
                if (source == null && choice.with != ReadWith.DEVICE && choice.computer != null)
                    NOT_HERE
                else
                    whereTextGoes(
                        choice,
                        if (choice.computer == null && computers.size > 1)
                            "the computer of the session"
                        else machine?.name ?: "this connection",
                        service,
                    ),
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag("where-text-goes"),
            )
            Group("Voice")
            when {
                choice.with == ReadWith.DEVICE -> PhoneVoiceRow(settings)
                state == null -> {
                    Notice(
                        when {
                            loads(source?.state()) -> CONNECTING
                            else -> served?.problem ?: "Not connected"
                        },
                        "voice-unavailable",
                    )
                    if (served?.old == true) NewerServer(source)
                }
                choice.with == ReadWith.MODEL -> ModelRows(served, state, settings)
                service == null -> {
                    Notice(
                        "The server is too old to read with a cloud service.",
                        "voice-unavailable",
                    )
                    NewerServer(source)
                }
                else -> CloudRows(served, cloud, service, settings, source.name)
            }
            Group("Reading")
            var speeds by remember { mutableStateOf(false) }
            NavRow("Speed", "read-speed", value = speedLabel(choice.speed)) { speeds = true }
            if (speeds) SpeedSheet(reader) { speeds = false }
            SwitchRow(
                "Skip code blocks",
                "skip-code",
                choice.skipCode,
                "Code inside a sentence is still read",
                change = settings::skipCode,
            )
            val ready =
                choice.with == ReadWith.DEVICE || state?.let { readyVoice(choice, it) } != null
            val sampling = reader.player.target?.item == sampleTarget.item
            Action(
                if (sampling) "Stop" else "Play a sample",
                "read-sample",
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                enabled = ready || sampling,
            ) {
                if (sampling) reader.player.stop() else reader.sample(machine)
            }
        }
    }
}

private fun whereTextGoes(
    choice: ReadAloudChoice,
    computer: String,
    service: ReadAloudService?,
): String {
    val name = service?.let { readAloudNames.getValue(it.id) }
    return when {
        choice.with == ReadWith.DEVICE -> "Text goes to the voice you choose on this device."
        choice.with == ReadWith.MODEL -> "Text goes to $computer and no further."
        service == null -> "Text goes to $computer, and from there to the service."
        choice.ready(service) ->
            "Text goes to $computer, and from there to $name, which may cost money."
        else ->
            if (service.hasModels)
                "Nothing is read aloud until $name has a key, is allowed and has a model."
            else "Nothing is read aloud until $name has a key and is allowed."
    }
}

@Composable
private fun ComputerRow(
    computers: List<Machine>,
    choice: ReadAloudChoice,
    chosen: Machine?,
    choose: (String?) -> Unit,
) {
    val session = PickEntry("", "The computer of the session")
    val picks =
        listOf(session) +
            computers.map {
                PickEntry(
                    it.computer,
                    it.name,
                    when {
                        it.connected() != null -> null
                        loads(it.sessions?.link?.state?.value) -> CONNECTING
                        else -> "Not connected"
                    },
                )
            }
    PickRow(
        "Computer",
        "read-computer",
        picks,
        choice.computer.orEmpty(),
        if (choice.with == ReadWith.CLOUD) "Holds the key and talks to the service"
        else "Runs the model",
        if (choice.computer == null) session.name else chosen?.name ?: "Not connected here",
    ) {
        choose(it.ifEmpty { null })
    }
}

@Composable
private fun Notice(text: String, tag: String) =
    Text(
        text,
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag(tag),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun NewerServer(machine: Machine) =
    UpdateHere(
        { it.entry.id == machine.entry.id },
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
    )

@Composable
private fun Failure(text: String?, tag: String) {
    if (text != null)
        Box(Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag(tag)) {
            Announcement(text)
        }
}

/** Reading aloud on one connection, and the changes the person makes to it. */
@Stable
private class Served(
    private val sessions: MachineSessions,
    val on: MachineState.Connected?,
    private val scope: CoroutineScope,
) {
    val old = on != null && READ_ALOUD !in on.features
    var state by mutableStateOf<ReadAloudState?>(null)
    var problem by
        mutableStateOf(
            when {
                on == null -> "Not connected"
                old -> CANNOT_READ
                else -> "Reading the voice's state…"
            }
        )

    /** The row where the last change failed, and why. */
    var failure by mutableStateOf<Pair<String, String>?>(null)
        private set

    var busy by mutableStateOf(false)
        private set

    val calls
        get() = sessions.actions.readAloud

    suspend fun follow() {
        if (on == null || READ_ALOUD !in on.features) return
        when (val reply = calls.subscribe(on)) {
            is SessionResult.Success -> state = reply.value
            is SessionResult.Failure -> problem = reply.message.dictationMessage()
        }
    }

    suspend fun listen() =
        sessions.link.events.collect { event ->
            readReadAloudEvent(event)?.let { state = it.state }
        }

    fun failure(row: String) = failure?.takeIf { it.first == row }?.second

    /** [then] runs only after it worked. */
    fun change(
        row: String,
        then: () -> Unit = {},
        call: suspend (MachineState.Connected) -> SessionResult<Unit>,
    ) {
        if (on == null || busy) return
        busy = true
        failure = null
        scope.launch {
            val reply = call(on)
            busy = false
            if (reply is SessionResult.Failure) failure = row to reply.message.dictationMessage()
            else then()
        }
    }
}

@Composable
private fun rememberServed(machine: Machine): Served? {
    val sessions = machine.sessions ?: return null
    val on = machine.state() as? MachineState.Connected
    val scope = rememberCoroutineScope()
    val served = remember(sessions, on) { Served(sessions, on, scope) }
    LaunchedEffect(served) { served.listen() }
    LaunchedEffect(served) { served.follow() }
    return served
}

@Composable
private fun ModelRows(served: Served, state: ReadAloudState, settings: ReadAloudSettings) {
    val model = state.model
    val download = model.download
    val line =
        when (download.state) {
            "downloading" ->
                "Downloading, ${if (download.total > 0) download.received * 100 / download.total else 0}%"
            "ready" ->
                state.engineFailure?.let { "Downloaded. The voice failed: $it" } ?: "Downloaded"
            "failed" -> "The download failed: ${download.message}"
            else -> "Not downloaded"
        }
    Changeable(
        "Model",
        "${model.name} · ${fileSize(model.bytes)} · ${model.licence}\n$line".shown(),
        "read-model",
    ) {
        when (download.state) {
            "downloading" ->
                Chip("Cancel", "model-cancel", enabled = !served.busy) {
                    served.change("model") { served.calls.cancelDownload(it) }
                }
            "ready" ->
                Chip("Remove", "model-remove", enabled = !served.busy) {
                    served.change("model") { served.calls.deleteModel(it) }
                }
            else ->
                Chip(
                    if (download.state == "failed") "Try again" else "Download",
                    "model-download",
                    enabled = !served.busy,
                ) {
                    served.change("model") { served.calls.download(it) }
                }
        }
    }
    Failure(served.failure("model"), "model-failure")
    PickRow(
        "Voice",
        "read-voice",
        state.voices.map { PickEntry(it.id, it.name.shown(), it.language.shown()) },
        settings.choice.modelVoice ?: state.voices.firstOrNull()?.id,
        choose = settings::chooseModelVoice,
    )
}

private fun String.shown() = lines().joinToString("\n") { revealHidden(it).text }

/** A line with what it is now, and [end] to change it. */
@Composable
private fun Changeable(
    title: String,
    detail: String,
    tag: String,
    end: @Composable () -> Unit,
) =
    FlowRow(
        Modifier.fillMaxWidth()
            .testTag(tag)
            .heightIn(min = 56.dp)
            .padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        RowText(title, Modifier.padding(end = 12.dp), detail)
        Row { end() }
    }

@Composable
private fun PhoneVoiceRow(settings: ReadAloudSettings) {
    val context = LocalContext.current
    var voices by remember {
        mutableStateOf<Collection<android.speech.tts.Voice>?>(null)
    }
    val speech = remember { PhoneSpeech(context) }
    DisposableEffect(speech) { onDispose { speech.engine.shutdown() } }
    LaunchedEffect(speech) { voices = speech.voices() }
    val all = voices ?: return Notice("Reading the list…", "voice-unavailable")
    val language = LocalConfiguration.current.locales[0]
    val picks = phoneVoices(all, language)
    if (picks.isEmpty()) return Notice(NO_PHONE_VOICE, "voice-unavailable")
    val chosen = phoneVoice(all, language, settings.phoneVoice)
    PickRow(
        "Voice",
        "read-voice",
        picks.map { PickEntry(it.name, it.label, "Online".takeIf { _ -> it.online }) },
        chosen,
        if (chosen == null) "Every voice here needs the internet. Choose one to use it." else null,
        choose = settings::choosePhoneVoice,
    )
}

private enum class Asking {
    KEY,
    REMOVE,
    CONSENT,
}

@Composable
private fun CloudRows(
    served: Served,
    cloud: ReadAloudCloud,
    service: ReadAloudService,
    settings: ReadAloudSettings,
    machine: String,
) {
    val name = readAloudNames.getValue(service.id)
    val custom = service.id == "custom"
    PickRow(
        "Service",
        "read-service",
        cloud.services.map {
            PickEntry(
                it.id,
                if (it.id == "custom") "Custom (OpenAI-compatible)"
                else readAloudNames.getValue(it.id),
            )
        },
        service.id,
    ) {
        settings.choose { copy(service = it) }
    }
    val address = cloud.customAddress.takeIf { custom }
    if (custom) {
        TextSetting(
            "read-address",
            "Address",
            "read-address",
            address.orEmpty(),
            "Without /audio/speech at the end. It starts with https, or with http for a service on the same computer.",
            !served.busy,
        ) { typed ->
            val next = typed.trim()
            served.change("address") {
                if (next.codePointCount(0, next.length) > MAX_CUSTOM_ADDRESS_LENGTH)
                    SessionResult.Failure("Enter an address of up to 2,048 characters.")
                else served.calls.configure(it, next.ifEmpty { null })
            }
        }
        Failure(served.failure("address"), "address-failure")
    }
    var asking by remember(service.id) { mutableStateOf<Asking?>(null) }
    val own = service.keySet && service.sharing != KeySharing.BORROWED
    Changeable(
        "Key",
        when {
            !service.keySet -> "No key yet. Add a key to use $name."
            !own -> "Uses the key from dictation"
            service.sharing == KeySharing.LENT -> "Key saved on $machine. Dictation uses it too."
            else -> "Key saved on $machine"
        },
        "read-key",
    ) {
        Chip(
            if (own) "Replace" else if (service.keySet) "Add separate key" else "Add key",
            "key-add",
            label =
                if (own) "Replace key" else if (service.keySet) "Add separate key" else "Add key",
            enabled = !served.busy,
        ) {
            asking = Asking.KEY
        }
        if (own)
            Chip("Remove", "key-remove", label = "Remove key", enabled = !served.busy) {
                asking = Asking.REMOVE
            }
    }
    Failure(served.failure("key"), "key-failure")
    Changeable("Consent", if (service.consented) "Allowed" else "Not allowed", "read-consent") {
        if (service.consented)
            Chip("Withdraw", "consent-withdraw", enabled = !served.busy) {
                served.change("consent") { served.calls.consent(it, service.id, false, null) }
            }
        else
            Chip(
                "Allow…",
                "consent-allow",
                enabled = !served.busy && (!custom || address != null),
            ) {
                asking = Asking.CONSENT
            }
    }
    Failure(served.failure("consent"), "consent-failure")
    if (service.keySet && service.consented)
        key(service.id, address) { VoiceRows(served, service, settings) }
    val close = { asking = null }
    when (asking) {
        Asking.KEY ->
            KeyDialog(name, own, close) { key ->
                close()
                val asks = !service.consented && (!custom || address != null)
                served.change("key", { if (asks) asking = Asking.CONSENT }) {
                    served.calls.setKey(it, service.id, key)
                }
            }
        Asking.REMOVE ->
            Question(
                "Remove the $name key from $machine?",
                listOfNotNull(
                    when (service.sharing) {
                        KeySharing.LENT ->
                            "Dictation uses this key too. Without it, neither can use $name on $machine."
                        KeySharing.SEPARATE -> "The key from dictation is used from then on."
                        else -> null
                    }
                ),
                "Remove",
                close,
            ) {
                close()
                served.change("key") { served.calls.removeKey(it, service.id) }
            }
        Asking.CONSENT ->
            Question(
                "Send answers to $name?",
                listOfNotNull(
                    "When you have something read aloud with $name, $machine sends the text of the answer to $name, with the key saved on $machine. $name's own terms apply to what it receives, and it may charge you for it. No text is sent until you have something read, play a sample or hold a voice conversation.",
                    address,
                    "The saved Custom key will be sent to this address."
                        .takeIf { address != null && service.keySet },
                ),
                "Allow",
                close,
            ) {
                close()
                served.change("consent") {
                    served.calls.consent(it, service.id, true, address)
                }
            }
        null -> Unit
    }
}

@Composable
private fun Question(
    title: String,
    text: List<String>,
    yes: String,
    dismiss: () -> Unit,
    confirm: () -> Unit,
) =
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(title) },
        text =
            if (text.isEmpty()) null
            else {
                {
                    Column(
                        Modifier.verticalScroll(rememberScrollState()),
                        Arrangement.spacedBy(12.dp),
                    ) {
                        for (part in text) Text(remember(part) { revealHidden(part) })
                    }
                }
            },
        confirmButton = { Action(yes, "ask-confirm", look = Look.FILLED, onClick = confirm) },
        dismissButton = { Action("Cancel", "ask-cancel", onClick = dismiss) },
    )

@Composable
private fun KeyDialog(name: String, own: Boolean, dismiss: () -> Unit, save: (String) -> Unit) {
    val typed = remember { TextFieldState() }
    var wrong by remember { mutableStateOf(false) }
    DisposableEffect(typed) { onDispose { typed.clearText() } }
    AlertDialog(
        onDismissRequest = dismiss,
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn),
        title = { Text("${if (own) "Replace" else "Add"} the $name key") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                PasswordField(typed, "API key", Modifier.testTag("read-key-field"), isError = wrong)
                if (wrong) MessageLine("Use up to 1,024 plain characters without spaces.")
            }
        },
        confirmButton = {
            Action("Save", "ask-confirm", look = Look.FILLED) {
                val key = typed.text.toString().trim()
                typed.clearText()
                if (isCloudKey(key)) save(key) else wrong = true
            }
        },
        dismissButton = { Action("Cancel", "ask-cancel", onClick = dismiss) },
    )
}

/** What a service offers. [choices] is null until it is read, or when [problem] says why not. */
private class CloudList(val choices: List<NamedChoice>?, val problem: String? = null)

private fun SessionResult<List<NamedChoice>>.offered() =
    when (this) {
        is SessionResult.Success -> CloudList(value)
        is SessionResult.Failure -> CloudList(null, message.dictationMessage())
    }

@Composable
private fun VoiceRows(served: Served, service: ReadAloudService, settings: ReadAloudSettings) {
    val on = served.on ?: return
    val scope = rememberCoroutineScope()
    val now = settings.choice.voice(service)
    var attempt by remember { mutableIntStateOf(0) }
    val again: () -> Unit = { attempt++ }
    suspend fun voices(model: String?) =
        if (service.hasModels && model == null) CloudList(emptyList())
        else served.calls.voices(on, service.id, model).offered()
    if (service.hasModels) {
        val models by
            produceState(CloudList(null), on, attempt) {
                value = CloudList(null)
                value = served.calls.models(on, service.id).offered()
            }
        OfferedRow(
            "Model",
            "cloud-model",
            models,
            now.model,
            "Use up to 200 letters, digits or . _ / : -",
            ::isCloudModel,
            again,
        ) { model ->
            if (model != now.model) {
                settings.chooseModel(service.id, model)
                if (model != service.model)
                    scope.launch {
                        val first = voices(model).choices?.firstOrNull() ?: return@launch
                        val choice = settings.choice
                        val same = choice.models[service.id] == model
                        if (same && service.id !in choice.voices)
                            settings.chooseVoice(service.id, first.id)
                    }
            }
        }
    }
    val offered by
        produceState(CloudList(null), on, now.model, attempt) {
            value = CloudList(null)
            value = voices(now.model)
        }
    OfferedRow(
        "Voice",
        "cloud-voice",
        offered,
        now.voice,
        "Use 1 to 200 characters.",
        ::isCloudVoice,
        again,
    ) {
        settings.chooseVoice(service.id, it)
    }
}

/** Chooses from a list of the service, or takes a name typed where it has none. */
@Composable
private fun OfferedRow(
    title: String,
    tag: String,
    offered: CloudList,
    value: String?,
    rule: String,
    fits: (String) -> Boolean,
    again: () -> Unit,
    choose: (String) -> Unit,
) {
    val choices = offered.choices
    if (offered.problem == null && choices?.isEmpty() != true) {
        val picks = choices.orEmpty().map { PickEntry(it.id, it.name.shown(), it.note?.shown()) }
        val missing = value != null && choices != null && picks.none { it.id == value }
        PickRow(
            title,
            tag,
            if (missing) picks + PickEntry(value, value.shown()) else picks,
            value,
            value =
                when {
                    choices == null -> "Reading the list…"
                    value == null -> "Choose…"
                    else -> picks.find { it.id == value }?.name ?: value.shown()
                },
            choose = choose,
        )
        return
    }
    var wrong by remember { mutableStateOf(false) }
    TextSetting(
        tag,
        title,
        tag,
        value.orEmpty(),
        if (offered.problem == null) rule else "The list could not be read. You can type the name.",
        true,
    ) {
        val name = it.trim()
        wrong = !fits(name)
        if (!wrong) choose(name)
    }
    Failure(if (wrong) rule else offered.problem, "$tag-failure")
    if (offered.problem != null)
        Chip("Try again", "$tag-again", Modifier.padding(horizontal = 20.dp), onClick = again)
}
