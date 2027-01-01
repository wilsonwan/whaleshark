package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DICTATION_OPTIONS
import io.github.wilsonwan.whaleshark.protocol.DictationChange
import io.github.wilsonwan.whaleshark.protocol.DictationState
import io.github.wilsonwan.whaleshark.protocol.unloadDelays
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.util.Locale
import kotlinx.coroutines.launch

private val delays =
    unloadDelays.map {
        PickEntry(
            it.toString(),
            when (it) {
                0 -> "Immediately"
                60 -> "1 hour"
                else -> "$it minutes"
            },
        )
    } + PickEntry("never", "Never")

private val devices =
    listOf(PickEntry("auto", "Auto"), PickEntry("gpu", "GPU"), PickEntry("cpu", "CPU"))

@Composable
internal fun RecognitionRows(speech: SpeechOn, state: DictationState, local: Boolean) {
    val model = state.models.find { it.id == state.model }
    val upgrade =
        if (DICTATION_OPTIONS in speech.connection.features) null
        else "Update the server on this computer to use this setting."
    val scope = rememberCoroutineScope()
    val failures = remember(speech) { mutableStateMapOf<String, String>() }
    val pending = remember(speech) { mutableStateMapOf<String, Boolean>() }
    fun save(field: String, change: DictationChange? = null) {
        if (field in pending) return
        pending[field] = true
        failures.remove(field)
        scope.launch {
            try {
                val reply =
                    if (change == null) speech.calls.unload(speech.connection)
                    else speech.calls.recognition(speech.connection, change)
                if (reply is SessionResult.Failure)
                    failures[field] = reply.message.dictationMessage()
            } finally {
                pending.remove(field)
            }
        }
    }

    @Composable
    fun errorAt(field: String) {
        failures[field]?.let {
            Box(Modifier.padding(horizontal = 20.dp).testTag("recognition-error-$field")) {
                MessageLine(it)
            }
        }
    }

    @Composable
    fun toggle(
        title: String,
        field: String,
        on: Boolean,
        reason: String? = null,
        detail: String? = null,
        change: (Boolean) -> DictationChange,
    ) {
        SwitchRow(
            title,
            field,
            on && reason == null,
            upgrade ?: reason ?: detail,
            enabled = upgrade == null && reason == null && field !in pending,
        ) {
            save(field, change(it))
        }
        errorAt(field)
    }

    if (local) {
        val codes = model?.languageCodes.orEmpty()
        val fixed = codes.isEmpty() && model?.languages == "English"
        val reason =
            upgrade
                ?: when {
                    fixed -> "This model recognises only English."
                    codes.isEmpty() -> "This model detects the language automatically."
                    else -> null
                }
        val languages =
            remember(codes) {
                listOf(PickEntry("auto", "Automatic")) +
                    codes
                        .map {
                            PickEntry(
                                it,
                                Locale.forLanguageTag(it).getDisplayLanguage(Locale.ENGLISH),
                            )
                        }
                        .sortedBy { it.name }
            }
        PickRow(
            "Spoken language",
            "spoken-language",
            if (reason == null && "language" !in pending) languages else emptyList(),
            state.language ?: "auto",
            reason,
            if (fixed) "English"
            else languages.find { it.id == state.language }?.name ?: "Automatic",
        ) {
            save(
                "language",
                if (it == "auto") DictationChange(automaticLanguage = true)
                else DictationChange(language = it),
            )
        }
        errorAt("language")
    }
    var expanded by remember(speech) { mutableStateOf(false) }
    NavRow("Advanced", "dictation-advanced", value = if (expanded) "Hide" else "Show") {
        expanded = !expanded
    }
    if (!expanded) return
    if (local)
        toggle(
            "Translate speech into English",
            "translate",
            state.translateToEnglish,
            if (model?.canTranslateToEnglish == true) null
            else "This model cannot translate speech into English.",
        ) {
            DictationChange(translateToEnglish = it)
        }
    toggle("Filter silence", "filter-silence", state.filterSilence) {
        DictationChange(filterSilence = it)
    }
    toggle(
        "Remove hesitation words",
        "remove-fillers",
        state.removeFillers,
        detail = "Removes “um” and “uh” when the speech is clearly English.",
    ) {
        DictationChange(removeFillers = it)
    }
    if (!local) return
    toggle(
        "Show words while speaking",
        "live-text",
        state.liveText,
        if (model?.liveText == true) null else "This model does not show words while you speak.",
    ) {
        DictationChange(liveText = it)
    }
    PickRow("Run the model on", "model-device", devices, state.device) {
        save("device", DictationChange(device = it))
    }
    errorAt("device")
    val delay = state.unloadAfterMinutes?.toString() ?: "never"
    PickRow(
        "Free model memory after",
        "unload-after",
        if (upgrade == null && "delay" !in pending) delays else emptyList(),
        delay,
        upgrade,
        delays.find { it.id == delay }?.name,
    ) {
        save(
            "delay",
            if (it == "never") DictationChange(neverUnload = true)
            else DictationChange(unloadAfterMinutes = it.toInt()),
        )
    }
    errorAt("delay")
    val status =
        when {
            state.engine == "loading" || state.engine == "starting" -> "Loading the model."
            state.dictating || state.engineBusy -> "Model in use."
            state.engine == "ready" -> "Model loaded."
            else -> "No model loaded."
        }
    NavRow(
        "Unload now",
        "unload-now",
        upgrade ?: status,
        enabled =
            upgrade == null &&
                state.engine == "ready" &&
                !state.dictating &&
                !state.engineBusy &&
                "unload" !in pending,
    ) {
        save("unload")
    }
    errorAt("unload")
}
