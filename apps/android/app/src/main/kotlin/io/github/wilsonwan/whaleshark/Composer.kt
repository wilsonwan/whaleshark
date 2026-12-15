package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult

@Composable
internal fun MessageLine(message: String) {
    Text(
        message,
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
    )
}

@Composable
internal fun DraftField(
    draft: Draft,
    label: String,
    tag: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    placeholder: String? = null,
    onChange: (String) -> Unit,
) {
    CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
        OutlinedTextField(
            value = draft.text,
            onValueChange = onChange,
            enabled = enabled,
            modifier = modifier.testTag(tag),
            label = { Text(label) },
            placeholder = placeholder?.let { { Text(it) } },
            maxLines = 8,
            isError = draft.attempted != null,
        )
    }
}

@Composable
internal fun DraftField(
    input: MessageInput,
    modifier: Modifier,
    enabled: Boolean,
    placeholder: String,
    readOnly: Boolean = false,
) {
    DisposableEffect(input) { onDispose { input.focus(false) } }
    SideEffect { input.validate() }
    CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
        OutlinedTextField(
            value = input.value,
            onValueChange = input::change,
            readOnly = readOnly,
            enabled = enabled,
            modifier =
                modifier
                    .testTag("message")
                    .onFocusChanged { input.focus(it.isFocused) }
                    .onPreviewKeyEvent { event ->
                        val list = input.suggestions ?: return@onPreviewKeyEvent false
                        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                        when (event.key) {
                            Key.DirectionUp -> list.move(-1)
                            Key.DirectionDown -> list.move(1)
                            Key.Tab -> {
                                if (!event.nativeKeyEvent.hasNoModifiers())
                                    return@onPreviewKeyEvent false
                                val row =
                                    list.rows.getOrNull(list.active)
                                        ?: return@onPreviewKeyEvent false
                                input.pick(list, row)
                                true
                            }
                            else -> false
                        }
                    },
            label = { Text("Message") },
            placeholder = { Text(placeholder) },
            maxLines = 8,
            isError = input.draft.attempted != null,
        )
    }
    BackHandler(enabled = input.suggestions != null) { input.dismiss() }
}

@Composable
internal fun PermissionControl(
    mode: String,
    offers: List<OfferedMode>,
    busy: Boolean,
    choose: (PermissionMode) -> Unit,
) {
    if (offers.isEmpty()) return
    var open by rememberSaveable(offers, busy) { mutableStateOf(false) }
    Box {
        TextButton(
            onClick = { open = true },
            enabled = !busy,
            modifier =
                Modifier.heightIn(min = 48.dp).testTag("permission-mode").semantics {
                    contentDescription = "Permission mode"
                    stateDescription = mode.modeName()
                },
        ) {
            Text("Permission mode · ${mode.modeName()}")
            if (busy) CircularProgressIndicator(Modifier.size(18.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            CoverConversation()
            for (offer in offers) {
                DropdownMenuItem(
                    text = {
                        Column {
                            Text(offer.mode.wire.modeName())
                            if (offer.enforcedBy == ModeEnforcer.AGENT)
                                Text(
                                    "The agent enforces this mode.",
                                    style = MaterialTheme.typography.bodySmall,
                                )
                        }
                    },
                    onClick = {
                        open = false
                        choose(offer.mode)
                    },
                    modifier = Modifier.heightIn(min = 48.dp).testTag("mode-${offer.mode.wire}"),
                )
            }
        }
    }
}

@Composable
internal fun Composer(
    controls: ComposerState,
    session: EntityData.Session,
    name: String,
    connection: Connected?,
    modifier: Modifier,
) {
    val draft = controls.draft
    val attempt = controls.machine.dictation.current(controls)
    val hold = session.hold
    val agent = connection?.let { controls.machine.agents.agent(it, session.agent) }
    val problem = draft.attachmentProblem(agent)
    val reserved = controls.reserved
    var confirm by remember(controls, hold, connection, session.running) { mutableStateOf(false) }
    val offline = if (connection == null) "Not connected to $name." else null
    val warning = draft.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)
    val sending = controls.busy(Operation.SEND)
    val stopping = controls.busy(Operation.STOP)
    Column(
        modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 12.dp)
    ) {
        DictationBar(controls)
        Row(verticalAlignment = Alignment.CenterVertically) {
            DraftField(
                controls.input,
                Modifier.weight(1f),
                enabled = !reserved,
                readOnly = controls.dictating,
                placeholder = "Message the agent",
            )
            if (session.running) {
                Action("Stop", "stop", connection != null && !stopping) {
                    if (connection != null) {
                        if (hold != null) confirm = true else controls.stop(connection, null)
                    }
                }
            }
            if (
                connection != null &&
                    "dictation" in connection.features &&
                    session.archivedAt == null
            )
                Dictate(controls, connection)
            val action = session.sendAction(agent)
            if (action != null) {
                val disabled =
                    when {
                        offline != null -> offline
                        reserved -> "Updating the queued message."
                        sending -> "Sending the message."
                        warning != null -> warning
                        problem != null -> problem
                        attempt?.delivery != null -> "Finishing…"
                        attempt != null -> null
                        controls.dictating -> "Starting…"
                        !draft.sendable -> "Enter a message."
                        else -> null
                    }
                key(connection, session.agent, action) {
                    SendButton(action, draft, disabled) { chosen ->
                        if (attempt != null) attempt.send(chosen)
                        else if (connection != null)
                            controls.send(connection, draft, session.agent, chosen)
                    }
                }
            }
        }
        SuggestionList(controls.input)
        if (sending || stopping || controls.busy(Operation.UNQUEUE))
            LinearProgressIndicator(Modifier.fillMaxWidth())
        warning?.let { MessageLine(it) }
        offline?.let { MessageLine(it) }
        controls.failure?.let { MessageLine(it) }
        DraftAttachments(controls.input, draft, sending || reserved || controls.dictating)
        problem?.let { MessageLine(it) }
        if (connection != null) {
            QueuedMessages(controls, session, connection, agent)
            val agents = controls.machine.agents
            when (val result = agents.current(connection)) {
                is SessionResult.Failure ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) { MessageLine(result.message) }
                        Action("Try again", "retry-agents") { agents.refresh(connection) }
                    }
                is SessionResult.Success -> {
                    if (agent != null) {
                        ModelControls(
                            controls.machine.models,
                            connection,
                            agent,
                            session.choice,
                            controls.busy(Operation.MODEL),
                            starting = false,
                        ) {
                            controls.changeModel(connection, session, it)
                        }
                        ContextControl(controls, connection, agent, session)
                    }
                    val mode = session.mode
                    if (agent != null && mode != null)
                        key(connection, agent.id) {
                            PermissionControl(mode, agent.offers(), controls.busy(Operation.MODE)) {
                                controls.switch(connection, it)
                            }
                        }
                }
                null -> Unit
            }
            if (confirm && hold != null)
                Confirm(
                    "Stop the background work? The hold ends, and when no turn is running the agent's process ends, and with it what the agent started in the background.",
                    "Stop",
                    { confirm = false },
                ) {
                    confirm = false
                    controls.stop(connection, hold)
                }
        }
    }
}

@Composable
private fun SendButton(
    action: SendAction,
    draft: Draft,
    disabled: String?,
    send: (SendAction) -> Unit,
) {
    val enabled = disabled == null
    val button =
        Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).testTag("send").semantics {
            if (disabled != null) stateDescription = disabled
        }
    if (action != SendAction.STEER) {
        Button(onClick = { send(action) }, enabled = enabled, modifier = button) {
            Text(action.label)
        }
        return
    }

    var open by remember(draft, enabled) { mutableStateOf(false) }
    val alternative = SendAction.INSTEAD
    Box {
        Surface(
            shape = MaterialTheme.shapes.large,
            color =
                if (enabled) MaterialTheme.colorScheme.primary
                else MaterialTheme.colorScheme.surfaceVariant,
        ) {
            Box(
                button
                    .semantics {
                        if (enabled)
                            customActions =
                                listOf(
                                    CustomAccessibilityAction(alternative.label) {
                                        send(alternative)
                                        true
                                    }
                                )
                    }
                    .combinedClickable(
                        enabled = enabled,
                        role = Role.Button,
                        onLongClickLabel = alternative.label,
                        onLongClick = { open = true },
                        onClick = { send(action) },
                    )
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(action.label)
            }
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            CoverConversation()
            DropdownMenuItem(
                text = { Text(alternative.label) },
                onClick = {
                    open = false
                    send(alternative)
                },
            )
        }
    }
}
