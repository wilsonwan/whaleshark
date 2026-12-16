package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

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
internal fun Composer(
    controls: ComposerState,
    session: EntityData.Session,
    name: String,
    connection: Connected?,
    room: Dp,
) {
    val draft = controls.draft
    val hold = session.hold
    val agents = controls.machine.agents
    val agent = connection?.let { agents.agent(it, session.agent) }
    val known = agents.cached.find { it.id == session.agent }
    val problem = draft.attachmentProblem(agent)
    val reserved = controls.reserved
    var confirm by remember(controls, hold, connection, session.running) { mutableStateOf(false) }
    val offline = if (connection == null) "Not connected to $name." else null
    val warning = draft.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)
    val sending = controls.busy(Operation.SEND)
    val stopping = controls.busy(Operation.STOP)
    val action = session.sendAction(agent)
    val unwritten = draft.text.isBlank() && !draft.sendable
    val choosing = rememberSaveable { mutableStateOf(false) }
    val prediction =
        controls
            .prediction(session)
            ?.takeIf { connection != null }
            ?.let {
                Prediction(
                    it,
                    { controls.acceptPrediction(it) },
                    { controls.dismissPrediction(session) },
                )
            }
    val stop = {
        if (connection != null) {
            if (hold != null) confirm = true else controls.stop(connection, null)
        }
    }
    Column(Modifier.fillMaxWidth()) {
        Notices(room) {
            DictationNotes(controls)
            if (connection != null) QueuedMessages(controls, session, connection, agent)
            if (sending || stopping || controls.busy(Operation.UNQUEUE))
                LinearProgressIndicator(Modifier.fillMaxWidth())
            warning?.let { MessageLine(it) }
            offline?.let { MessageLine(it) }
            controls.failure?.let { MessageLine(it) }
            for (error in controls.input.attachmentErrors) MessageLine(revealHidden(error).text)
            problem?.let { MessageLine(it) }
            if (connection != null) AgentFailures(controls.machine, connection, agent)
        }
        SuggestionList(controls.input)
        controls.conversation?.let { ConversationBar(it) }
        MessageBox(
            controls,
            when (action) {
                SendAction.STEER -> "Steer the agent"
                SendAction.QUEUE -> "Queue a message"
                else -> "Message the agent"
            },
            room,
            enabled = !reserved,
            attachable = known?.files == true || known?.images == true,
            open = controls.input.focused || choosing.value || controls.contextFor != null,
            dictate =
                connection?.takeIf {
                    "dictation" in it.features &&
                        session.archivedAt == null &&
                        (controls.dictating || !session.running || unwritten)
                },
            busy = sending || reserved,
            prediction = prediction,
            middle = {
                ModelButton(
                    AgentChoices(
                        controls.machine.models,
                        connection,
                        agent ?: known.takeIf { connection == null },
                        session.agent,
                        session.choice,
                        session.mode,
                        busy = controls.busy(Operation.MODEL),
                        modeBusy = controls.busy(Operation.MODE),
                        failure = controls.failure,
                        chooseModel = {
                            if (connection != null) controls.changeModel(connection, session, it)
                        },
                        chooseMode = {
                            if (connection != null) controls.switch(connection, it)
                        },
                        agents = controls.machine.agents.cached,
                        preferences = controls.machine.agentPreferences.current,
                        stars = controls.machine.stars.on(connection),
                        switching =
                            AgentSwitching(
                                when {
                                    connection == null ->
                                        "${controls.machine.name.oneLine()} is not connected."
                                    else ->
                                        session.switchBlock()
                                            ?: when (controls.machine.agents.current(connection)) {
                                                null -> "Loading agents…"
                                                is SessionResult.Failure ->
                                                    "Could not list the agents."
                                                else -> null
                                            }
                                },
                                { session.switchMode(it.offers()) },
                                controls.busy(Operation.AGENT),
                            ) {
                                if (connection != null)
                                    controls.switchAgent(connection, session.agent, it.id)
                            },
                    ),
                    Modifier.weight(1f, fill = false),
                    choosing,
                )
                if (connection != null && agent != null)
                    ContextControl(controls, connection, agent, session)
            },
        ) {
            if (
                VOICE_CONVERSATION_OFFERED &&
                    unwritten &&
                    connection != null &&
                    controls.conversation == null &&
                    "dictation" in connection.features &&
                    session.archivedAt == null
            )
                TalkButton(controls, connection)
            val sendable = action != null && !(session.running && unwritten)
            if (session.running) StopButton(connection != null && !stopping, sendable, stop)
            if (action != null && sendable) {
                val disabled =
                    when {
                        offline != null -> offline
                        reserved -> "Updating the queued message."
                        sending -> "Sending the message."
                        warning != null -> warning
                        problem != null -> problem
                        !draft.sendable -> "Enter a message."
                        else -> null
                    }
                fun send(chosen: SendAction) {
                    if (connection != null) controls.send(connection, draft, session.agent, chosen)
                }
                key(connection, session.agent, action) {
                    SendButton(
                        action.label,
                        "send",
                        disabled,
                        if (action == SendAction.STEER)
                            listOf(
                                Alternative(
                                    SendAction.STEER.label,
                                    "The agent reads it while it works",
                                    LineIcons.arrowUp,
                                ) {
                                    send(SendAction.STEER)
                                },
                                Alternative(
                                    SendAction.INSTEAD.label,
                                    "Waits for the answer to finish",
                                    LineIcons.clock,
                                ) {
                                    send(SendAction.INSTEAD)
                                },
                            )
                        else emptyList(),
                    ) {
                        send(action)
                    }
                }
            }
        }
    }
    if (confirm && hold != null && connection != null)
        Confirm(
            "Stop the background work? The hold ends, and when no turn is running the agent's process ends, and with it what the agent started in the background.",
            "Stop",
            { confirm = false },
        ) {
            confirm = false
            controls.stop(connection, hold)
        }
}

@Composable
internal fun AgentFailures(machine: MachineSessions, connection: Connected, agent: Agent?) {
    val agents = machine.agents
    val models = agent?.let { machine.models.current(connection, it.id) }
    (agents.current(connection) as? SessionResult.Failure)?.let {
        FailureLine(it.message, "retry-agents") { agents.refresh(connection) }
    }
    if (models is SessionResult.Failure)
        FailureLine(models.displayMessage(), "retry-models") {
            machine.models.retry(connection, agent.id)
        }
}

@Composable
internal fun FailureLine(message: String, tag: String, retry: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { MessageLine(message) }
        Chip("Try again", tag, onClick = retry)
    }
}
