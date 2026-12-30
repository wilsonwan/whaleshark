package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** What the person writes or says the agent should do instead of what it asked for. */
internal class InsteadBox(
    private val composer: ComposerState,
    private val request: PendingRequest,
) : Dictated {
    override val machine = composer.machine
    private val key = DraftKey(machine.machineId, composer.id, request.summary.id)
    override var draft: Draft
        get() = machine.drafts[key]
        set(value) {
            machine.drafts[key] = value
        }

    override val reserved = false
    override val sending
        get() = request.busy

    override val canDictate
        get() = !request.closed && request.able && super.canDictate

    override val input =
        MessageInput(
            machine,
            key,
            { request.able && !request.closed },
            { null },
            { place?.project },
            limit = ProtocolLimits.MAX_WRITTEN_LENGTH,
        ) {
            null
        }

    override var failure by mutableStateOf<String?>(null)
    override var cleanUpFailure by mutableStateOf<String?>(null)
    override var conversation: VoiceConversation? = null

    override val shown
        get() =
            (composer.shown || composer.besides) && composer.request === request && !request.closed

    override val place
        get() = composer.place.takeUnless { request.closed }

    val writing
        get() = dictating || draft.text.isNotBlank() || draft.attempted != null

    val problem
        get() =
            draft.warning("Answers", input.limit)
                ?: draft.edit(draft.text, input.limit).warning("Answers", input.limit)

    fun forget() {
        machine.dictation.cancel(this)
        draft = Draft()
    }

    /** Gives the words to [refuse], once what is still spoken is written. */
    fun send(refuse: (String) -> Unit) {
        failure = null
        fun answer(): Boolean {
            val words = draft.text.trim()
            if (words.isEmpty() || problem != null) return false
            refuse(words)
            return true
        }
        if (dictating) machine.dictation.finishAndSend(this, ::answer) else answer()
    }
}

/** How far the yes reaches, on one line that opens the others when there are any. */
@Composable
internal fun ReachLine(
    reaches: List<Reach>,
    picked: Reach,
    enabled: Boolean,
    pick: (Reach) -> Unit,
) {
    val words = remember(picked) { revealHidden(picked.words) }
    if (reaches.size == 1) {
        Text(
            words,
            Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 8.dp).testTag("reach"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            inlineContent = marks,
        )
        return
    }
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth()
                .clickable(enabled, "Choose", Role.DropdownList) { open = true }
                .testTag("reach")
                .semantics(mergeDescendants = true) {
                    contentDescription = "How far this reaches"
                    stateDescription = words.text
                }
                .heightIn(min = touchTarget)
                .padding(horizontal = 18.dp, vertical = 4.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Text(
                words,
                Modifier.weight(1f).clearAndSetSemantics {},
                inlineContent = marks,
            )
            Icon(
                LineIcons.chevronDown,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        RoundMenu(open, { open = false }) {
            for ((index, reach) in reaches.withIndex()) {
                val chosen = reach.choice.id == picked.choice.id
                DropdownMenuItem(
                    text = { Text(revealHidden(reach.words), inlineContent = marks) },
                    onClick = {
                        open = false
                        pick(reach)
                    },
                    modifier =
                        Modifier.heightIn(min = touchTarget).testTag("reach-$index").semantics {
                            selected = chosen
                        },
                    trailingIcon = {
                        if (chosen)
                            Icon(LineIcons.check, contentDescription = null, Modifier.size(20.dp))
                    },
                )
            }
        }
    }
}

private val besideField = Modifier.heightIn(min = 56.dp).widthIn(min = touchTarget)

@Composable
internal fun InsteadField(box: InsteadBox, connection: Connected, enabled: Boolean) =
    DictatedField(
        box,
        connection,
        "instead",
        "What to do instead",
        "Or say what to do instead",
        enabled = enabled,
        problem = box.problem,
    ) {
        Icon(
            LineIcons.cornerDownRight,
            contentDescription = null,
            Modifier.size(20.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }

/** A field for words that the person types or says, with what to know about them under it. */
@Composable
internal fun DictatedField(
    box: Dictated,
    connection: Connected?,
    tag: String,
    label: String,
    hint: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    problem: String? = null,
    leading: @Composable () -> Unit,
) {
    val input = box.input
    val recording = box.dictating
    val focus = remember(input) { FocusRequester() }
    DisposableEffect(input) { onDispose { input.focus(false) } }
    Column {
        if (recording) RecordingLevel(box, Modifier.align(Alignment.CenterHorizontally))
        Row(Modifier.padding(start = 4.dp, end = 6.dp), verticalAlignment = Alignment.Bottom) {
            Box(besideField, Alignment.Center) {
                if (recording && enabled) CancelDictation(box) else leading()
            }
            Column(Modifier.weight(1f)) {
                CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
                    TextField(
                        input.value,
                        input::type,
                        modifier
                            .dictationKeys(box)
                            .focusRequester(focus)
                            .fillMaxWidth()
                            .offset(x = (-14).dp)
                            .testTag(tag)
                            .semantics { contentDescription = label }
                            .onFocusChanged { input.focus(it.isFocused) },
                        enabled,
                        placeholder = { Text(if (recording) box.listening() else hint) },
                        maxLines = 5,
                        colors = clearField(),
                    )
                }
            }
            if (
                connection != null &&
                    box.machine.dictation.available(connection) &&
                    LocalPhoneSettings.current.dictationEnabled &&
                    box.machine.dictation.enabled
            )
                Box(besideField, Alignment.Center) { Dictate(box, connection, focus = focus) }
        }
        val notes = listOfNotNull(problem, box.failure)
        Column(Modifier.padding(horizontal = 18.dp)) {
            notes.forEach { MessageLine(it) }
            DictationNotes(box)
        }
    }
    KeyPasteDialog(input)
}
