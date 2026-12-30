package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.CloudProvider
import io.github.wilsonwan.whaleshark.protocol.DictationModel
import io.github.wilsonwan.whaleshark.protocol.isCloudKey

private const val BAD_KEY = "Use up to 1,024 plain characters without spaces."

/** What a first press on the microphone or on voice opens while something for it is missing. */
@Composable
internal fun FirstTalkSheet(talk: FirstTalk, close: () -> Unit) {
    val settings = LocalVoice.current
    val open = LocalOpenSettings.current
    val key = remember(talk) { TextFieldState() }
    var badKey by remember(talk) { mutableStateOf(false) }
    val name = talk.name.oneLine()
    fun get() {
        val typed = key.text.toString().trim()
        val asksKey = talk.way == DictateWith.CLOUD && talk.service?.keySet == false
        badKey = asksKey && !isCloudKey(typed)
        if (badKey) return
        talk.get(settings, typed.takeIf { asksKey })
        key.clearText()
    }
    Sheet(if (talk.conversation) "Talk with the agent" else "Talk instead of typing", close) {
        Column(
            Modifier.testTag("first-talk")
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(top = 8.dp, bottom = 16.dp),
            Arrangement.spacedBy(14.dp),
        ) {
            Text(
                (if (talk.conversation) "You talk, and the answers are read aloud."
                else "What you say becomes text in the message box.") +
                    if (talk.way == DictateWith.MODEL) " It happens on $name." else "",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val arriving = talk.downloading
            if (arriving != null) Downloading(arriving) else Offers(talk, name, key, badKey)
            talk.failure?.let { MessageLine(it) }
            if (arriving != null)
                Action("Cancel", "cancel-download", Modifier.fillMaxWidth()) { talk.cancel() }
            else {
                if (talk.needs.model)
                    Action(
                        "Choose another local speech model",
                        "choose-speech-model",
                        Modifier.align(Alignment.CenterHorizontally),
                    ) {
                        close()
                        open("dictation")
                    }
                Action(
                    when {
                        talk.way == DictateWith.CLOUD && talk.service?.usable() != true ->
                            "Allow and start"
                        talk.downloads -> "Download and start"
                        else -> "Start"
                    },
                    "download",
                    Modifier.fillMaxWidth(),
                    enabled = !talk.waiting,
                    look = Look.FILLED,
                ) {
                    get()
                }
            }
        }
    }
}

private fun facts(model: DictationModel, recommended: Boolean) =
    listOfNotNull(
            "Recommended".takeIf { recommended },
            modelSize(model.bytes),
            model.languages.oneLine(),
        )
        .joinToString(" · ")

@Composable
private fun Offers(talk: FirstTalk, name: String, key: TextFieldState, badKey: Boolean) {
    val voice = talk.voice
    if (talk.needs.model) {
        val model = talk.model
        val offers = buildList {
            add(DictateWith.MODEL)
            if (talk.services.isNotEmpty()) add(if (talk.cloudFirst) 0 else 1, DictateWith.CLOUD)
        }
        SheetGroup(Modifier.selectableGroup()) {
            for (way in offers) key(way) {
                val chosen = talk.way == way
                val touch = chooses(chosen) { talk.choose(way) }
                if (way == DictateWith.MODEL)
                    SheetRow(
                        model?.name?.oneLine() ?: "A speech model",
                        "first-talk-model",
                        touch,
                        selected = chosen,
                        detail =
                            model?.let { facts(it, talk.recommended) }
                                ?: "Looking for the one that suits you…",
                    )
                else
                    SheetRow(
                        "A cloud service",
                        "first-talk-cloud",
                        touch,
                        selected = chosen,
                        detail =
                            "No speech model to download" +
                                if (talk.services.any { it.keySet }) "" else ". Needs a key.",
                    )
            }
        }
        val service = talk.service
        if (talk.way == DictateWith.CLOUD && service != null)
            Service(talk, service, name, key, badKey)
    }
    if (voice != null)
        if (talk.needs.model)
            Text(
                "The voice that reads the answers comes too: ${modelSize(voice.bytes)}.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        else
            Column(Modifier.semantics(mergeDescendants = true) {}) {
                Text(
                    "A voice that reads the answers",
                    style = MaterialTheme.typography.bodyLarge,
                )
                Text(
                    "${voice.name.oneLine()} · ${modelSize(voice.bytes)}",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
}

@Composable
private fun Service(
    talk: FirstTalk,
    service: CloudProvider,
    machine: String,
    key: TextFieldState,
    badKey: Boolean,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val name = providerNames.getValue(service.id)
    FlowRow(
        Modifier.selectableGroup().semantics { contentDescription = "Service" },
        Arrangement.spacedBy(8.dp),
    ) {
        for (offered in talk.services) Chip(
            providerNames.getValue(offered.id),
            "first-talk-${offered.id}",
            selected = offered.id == service.id,
        ) {
            if (offered.id != service.id) key.clearText()
            talk.choose(offered.id)
        }
    }
    if (!service.keySet) {
        PasswordField(key, "$name key", Modifier.testTag("first-talk-key"), isError = badKey)
        if (badKey) MessageLine(BAD_KEY)
    }
    if (service.consented) return
    Text(
        "When you dictate with $name, $machine sends your recorded audio and the words of your " +
            "word list to $name to be transcribed, with the key saved on $machine. $name's own " +
            "terms apply to what it receives. Silence is removed first. No audio or word list " +
            "is sent until you dictate.",
        color = muted,
        style = MaterialTheme.typography.bodyMedium,
    )
    talk.address?.let {
        Text(
            it,
            color = muted,
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.bodyMedium,
        )
        if (service.keySet)
            Text(
                "The saved Custom key will be sent to this address when dictating.",
                color = muted,
                style = MaterialTheme.typography.bodyMedium,
            )
    }
}

@Composable
private fun Downloading(arriving: Arriving) {
    val part =
        if (arriving.total <= 0) 0f else (arriving.done.toFloat() / arriving.total).coerceIn(0f, 1f)
    Text(
        "It starts by itself when the download is done.",
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.bodyLarge,
    )
    LinearProgressIndicator({ part }, Modifier.fillMaxWidth().testTag("download-progress"))
    Text(
        "${(part * 100).toInt()}% of ${modelSize(arriving.total)}",
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/**
 * Calls [start] once everything for the first dictation or, with [conversation], for the first
 * voice conversation of [owner] is there and nothing lies over the message box any more.
 */
@Composable
internal fun WhenReady(owner: Dictated, conversation: Boolean, start: () -> Unit) {
    val activity = androidx.activity.compose.LocalActivity.current as? MainActivity
    val controller = owner.machine.dictation
    val newest by rememberUpdatedState(start)
    val ready = controller.ready(owner, conversation)
    val depth = LocalSheetDepth.current
    LaunchedEffect(owner, ready, depth) {
        if (!ready) return@LaunchedEffect
        snapshotFlow { activity?.covers ?: 0 }
            .collect {
                if (it <= depth && controller.takeReady(owner, conversation)) newest()
            }
    }
}
