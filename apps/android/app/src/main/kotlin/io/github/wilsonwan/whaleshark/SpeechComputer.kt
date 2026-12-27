package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.READ_ALOUD
import io.github.wilsonwan.whaleshark.protocol.ReadAloudState

internal val LocalConnectSpeech = staticCompositionLocalOf<(String) -> Unit> { {} }

internal data class SpeechProblem(
    val computer: String?,
    val name: String?,
    val cloud: Boolean,
    val reading: Boolean,
) {
    val words: String
        get() {
            val who = name ?: "The chosen computer"
            return if (cloud) "$who is not connected. It holds the key for the speech service."
            else "$who is not connected. It runs the speech model."
        }
}

internal fun SpeechOn?.reason(cloud: Boolean, engine: String): String? {
    if (this == null) return "Update the server for dictation"
    if (!engines) return "Update the server to choose this computer"
    val state = state ?: return failure ?: "Checking…"
    if (state.dictating) return "Already dictating"
    if (!cloud) {
        val model = state.models.find { it.id == state.model } ?: return "No speech model"
        return model.missing() ?: state.engineFailure
    }
    val service =
        state.provider(engine)
            ?: return if (engine == FIRST_PROVIDER) "No service key" else "Service unavailable"
    return when {
        service.usable() -> null
        !service.keySet -> "No service key"
        !service.consented -> "Service not allowed"
        else -> "No service model"
    }
}

internal fun ReadAloudState.readingReason(choice: ReadAloudChoice): String? {
    if (choice.with == ReadWith.MODEL) {
        if (model.download.state != "ready") return "Download ${model.name}"
        if (engineFailure != null) return engineFailure
        if (voices.isEmpty()) return "No voices"
        return null
    }
    val service = cloud?.let(choice::shown) ?: return "Service unavailable"
    return when {
        choice.service != null && service.id != choice.service -> "Service unavailable"
        choice.ready(service) -> null
        !service.keySet -> "No service key"
        !service.consented -> "Service not allowed"
        else -> "No service model"
    }
}

@Composable
internal fun SpeechComputer(
    computers: List<Machine>,
    wanted: String?,
    cloud: Boolean,
    reading: Boolean,
    reasons: Map<Machine, String?>,
    dismiss: (() -> Unit)? = null,
    engine: String = LOCAL_ENGINE,
    tag: String = if (reading) "read-computer" else "dictation-computer",
) {
    val listed by LocalSharers.current.settings.computers.entries.collectAsState()
    val voice = LocalVoice.current
    val reader = LocalReadAloud.current
    val connect = LocalConnectSpeech.current
    val chosen = wanted?.let { computers.forSpeech(it) }
    val selected = chosen?.computer ?: wanted ?: SESSION_COMPUTER
    val session = PickEntry(SESSION_COMPUTER, "The computer of the session")
    val picks =
        buildList<PickEntry> {
            add(session)
            for (one in computers) {
                val away = offline(one.name, one.state())
                val reason =
                    when (away?.away) {
                        Away.ON_ITS_WAY -> CONNECTING
                        Away.OFF,
                        Away.FAILED -> "Not connected"
                        null -> reasons[one]
                    }
                val setup = reading && READ_ALOUD in one.connected()?.features.orEmpty()
                add(PickEntry(one.computer, one.name, reason, reason == null || setup))
            }
            for (other in listed) if (none { it.id == other.id })
                add(PickEntry(other.id, other.name, other.closed ?: "Not connected", false))
            if (none { it.id == selected })
                add(PickEntry(selected, "Unknown computer", "Not saved here", false))
        }
    fun choose(id: String) {
        if (reading)
            reader?.settings?.choose {
                if (cloud) copy(cloudComputer = id) else copy(modelComputer = id)
            }
        else voice.chooseComputer(cloud, id, engine)
        dismiss?.invoke()
    }
    val missing = wanted != null && chosen?.connected() == null
    val room = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)
    if (dismiss == null) {
        PickRow(
            "Computer",
            tag,
            picks,
            selected,
            if (missing) null
            else if (cloud) "Holds the key and talks to the service" else "Runs the model",
            choose = ::choose,
        )
    } else if (!missing) {
        LaunchedEffect(Unit) { dismiss() }
        return
    }
    if (!missing) return
    val name = chosen?.name ?: listed.find { it.id == wanted }?.name
    val loading = offline(name.orEmpty(), chosen?.state())?.away == Away.ON_ITS_WAY
    if (dismiss == null)
        Caption(
            if (loading) "Connecting to $name…"
            else SpeechProblem(wanted, name, cloud, reading).words,
            room.testTag("$tag-warning"),
        )
    val only = picks.singleOrNull { it.id != SESSION_COMPUTER && it.detail == null }
    FlowRow(room, Arrangement.spacedBy(8.dp)) {
        if (!loading)
            Action(if (name == null) "Open Connections" else "Connect", "$tag-connect") {
                dismiss?.invoke()
                connect(wanted)
            }
        if (only != null) Action("Use ${only.name}", "$tag-use") { choose(only.id) }
        if (dismiss != null) {
            val open = LocalOpenSettings.current
            Action("Choose another", "$tag-change") {
                dismiss()
                open(if (reading) "read-aloud" else "dictation")
            }
        }
    }
    if (dismiss == null) {
        var expanded by remember { mutableStateOf(false) }
        Action("How this works", "$tag-help", room) { expanded = !expanded }
        if (expanded)
            Caption(
                "Each computer has its own models and keys. Choose the computer of the session " +
                    "to use whichever one you’re working on.",
                room.testTag("$tag-explanation"),
            )
    }
}

@Composable
internal fun SpeechRecovery(
    problem: SpeechProblem,
    engine: String = LOCAL_ENGINE,
    dismiss: () -> Unit,
) {
    val all = LocalServers.current
    for (machine in all) machine.state()
    val computers = oncePerComputer(all)
    val voice = LocalVoice.current
    val choice = LocalReadAloud.current?.settings?.choice
    val wanted = if (problem.reading) choice?.computer else voice.computer(problem.cloud)
    if (wanted != problem.computer) {
        LaunchedEffect(Unit) { dismiss() }
        return
    }
    if (wanted == null) return
    val reasons = computers.associateWith { one ->
        key(one.entry.id) {
            val features = one.connected()?.features.orEmpty()
            if (problem.reading && choice != null) {
                if (READ_ALOUD in features) rememberServed(one)?.reason(choice) else CANNOT_READ
            } else {
                val speech = if ("dictation" in features) rememberSpeech(one) else null
                speech.reason(problem.cloud, engine)
            }
        }
    }
    SpeechComputer(computers, wanted, problem.cloud, problem.reading, reasons, dismiss, engine)
}
