package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardCapitalization
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits

internal abstract class InlineBox(
    final override val machine: MachineSessions,
    limit: Int,
) : Dictated {
    override var failure by mutableStateOf<String?>(null)
    override var cleanUpFailure by mutableStateOf<String?>(null)
    override var conversation: VoiceConversation? = null
    override val reserved = false
    override val input =
        MessageInput(
            machine,
            DraftKey(machine.machineId, null, "inline"),
            { shown && !sending },
            { null },
            { place?.project },
            local = this,
            limit = limit,
        ) {
            null
        }

    fun finish(action: () -> Unit) {
        if (!dictating) return action()
        machine.dictation.finishAndSend(this) {
            if (!shown || sending) false
            else {
                action()
                true
            }
        }
    }

    /** Closes with the last words written, and also when nothing was heard. */
    fun close(action: () -> Unit) {
        if (dictating) machine.dictation.finishAndClose(this, action) else action()
    }

    fun cancel() = machine.dictation.cancel(this)
}

internal class CommentBox(
    machine: MachineSessions,
    text: String,
    private val visible: () -> Boolean,
    private val destination: () -> DictationPlace?,
    private val write: (String) -> Unit,
) : InlineBox(machine, ProtocolLimits.MAX_MESSAGE_LENGTH) {
    override val shown
        get() = visible()

    override val sending = false
    override val place
        get() = destination().takeIf { shown }

    private var current by mutableStateOf(Draft(text))
    override var draft: Draft
        get() = current
        set(value) {
            current = value
            write(value.text)
        }
}

@Composable
internal fun inlineMicrophone(
    box: InlineBox,
    focus: FocusRequester,
    enabled: Boolean,
): (@Composable () -> Unit)? {
    val connection = box.machine.connection ?: return null
    val controller = box.machine.dictation
    if (
        !enabled ||
            !LocalPhoneSettings.current.dictationEnabled ||
            !controller.enabled ||
            !controller.available(connection)
    )
        return null
    return {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (box.dictating) CancelDictation(box)
            Dictate(box, connection, focus = focus)
        }
    }
}

@Composable
internal fun CommentEditor(
    box: CommentBox,
    enabled: Boolean,
    tag: String = "comment",
    label: String = "Comment",
    lines: Int = 5,
    focus: FocusRequester = remember(box) { FocusRequester() },
) {
    val input = box.input
    DisposableEffect(input) { onDispose { input.focus(false) } }
    Column(Modifier.fillMaxWidth()) {
        if (box.dictating) RecordingLevel(box, Modifier.align(Alignment.CenterHorizontally))
        OutlinedTextField(
            input.value,
            { input.change(it) },
            Modifier.fillMaxWidth()
                .dictationKeys(box)
                .focusRequester(focus)
                .onFocusChanged { input.focus(it.isFocused) }
                .testTag(tag),
            enabled,
            label = { Text(label) },
            trailingIcon = inlineMicrophone(box, focus, enabled),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            maxLines = lines,
        )
        box.draft.warning("Comments", input.limit)?.let { MessageLine(it) }
        box.failure?.let { MessageLine(it) }
        DictationNotes(box)
    }
}
