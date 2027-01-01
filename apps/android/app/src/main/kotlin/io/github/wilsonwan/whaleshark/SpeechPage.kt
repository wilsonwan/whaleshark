package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState

internal fun List<Machine>.thatDictate(states: List<MachineState?>) = filterIndexed { index, _ ->
    (states[index] as? MachineState.Connected)?.features?.contains("dictation") == true
}

internal fun List<Machine>.dictationEngines(voice: VoiceSettings) = map {
    voice.engine(it.computer)
}
    .distinct()

@Composable
internal fun SpeechPage(
    machine: Machine?,
    machines: List<Machine>,
    back: (() -> Unit)?,
    open: (String) -> Unit,
) {
    val voice = LocalVoice.current
    val reading = LocalReadAloud.current?.settings?.choice
    val listed by LocalSharers.current.settings.computers.entries.collectAsState()
    val states = machines.map { it.state() }
    val able = machines.thatDictate(states)
    val words = able.find { it.entry.id == machine?.entry?.id } ?: able.firstOrNull()
    fun computer(id: String?) =
        if (id != null)
            machines.forSpeech(id)?.name
                ?: listed.find { it.id == id }?.name
                ?: "a missing computer"
        else machines.singleOrNull()?.name ?: "the session’s computer"
    val cloud = voice.computer(true)?.let { machines.forSpeech(it) }
    val engine = voice.engine((cloud ?: machine)?.computer.orEmpty())
    val summaries =
        mapOf(
            "dictation" to
                if (LocalPhoneSettings.current.dictateOnPhone) "This phone"
                else if (able.dictationEngines(voice).size > 1) "Varies by computer"
                else if (engine == LOCAL_ENGINE) "Model on ${computer(voice.computer(false))}"
                else
                    "${providerNames[engine] ?: "Cloud service"} through ${computer(voice.computer(true))}",
            "word-list" to
                when {
                    words != null -> "Personal words on ${words.name}"
                    states.any(::loads) -> CONNECTING
                    else -> "No computer available"
                },
            "read-aloud" to
                when (reading?.with) {
                    ReadWith.MODEL -> "Model on ${computer(reading.computer)}"
                    ReadWith.CLOUD ->
                        "${readAloudNames[reading.service] ?: "Cloud service"} through ${computer(reading.computer)}"
                    ReadWith.DEVICE -> "This phone’s voice"
                    null -> "Unavailable"
                },
            "conversation" to
                "${voice.pauseMs / 1000.0} s pause · " +
                    if (voice.firstPart) "First part only" else "Full answers",
        )
    Page("Dictation and voice", back, Modifier.testTag("speech")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            for (entry in settingsEntries.filter { it.parent == "speech" }) {
                NavRow(
                    entry.title,
                    "speech-${entry.id}",
                    summaries.getValue(entry.id),
                    detailLines = 1,
                ) {
                    open(entry.id)
                }
            }
        }
    }
}
