package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun MessageLine(
    message: String,
    align: TextAlign? = null,
    color: Color = MaterialTheme.colorScheme.error,
) {
    Text(
        message,
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.bodySmall,
        color = color,
        textAlign = align,
    )
}

@Composable
internal fun Composer(
    controls: ComposerState,
    session: EntityData.Session,
    children: List<SessionRow>,
    name: String,
    state: MachineState?,
    room: Dp,
    /** The project it works for. While it is paused, a bar takes the place of the message box. */
    pause: ProjectPause? = null,
    line: (@Composable () -> Unit)? = null,
    ask: Ask? = null,
    ring: UsageRing? = null,
    details: (() -> Unit)? = null,
    after: () -> Long = { 0 },
) {
    val connection = state as? Connected
    val rests = pause?.holds == true
    val draft = controls.draft
    val holds = controls.stopHolds(session, children)
    val agents = controls.machine.agents
    val agent = connection?.let { agents.listed(it) }?.find { it.id == session.agent }
    val known = agents.last(session.agent)
    val problem =
        if (draft.overfull) "This is too long with the words you added. Remove some of them."
        else if (
            controls.editing != null &&
                !controls.held.changes &&
                draft.chips.any { it.availableOnPhone && it.ready == null }
        )
            "Upload the saved files before changing the queued message."
        else draft.attachmentProblem(agent ?: known.takeIf { connection == null })
    val reserved = controls.reserved
    var confirm by remember(controls, holds, connection, session.running) { mutableStateOf(false) }
    val offline = offline(name, state)?.text
    val queue = connection?.let { controls.machine.queue.entries(controls, it) }.orEmpty()
    val warning = draft.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)
    val sending = controls.busy(Operation.SEND)
    val stopping = controls.busy(Operation.STOP)
    val goesBack = controls.machine.goingBack(controls.id).busy
    val editing = controls.editing != null
    val bar = pause?.takeIf {
        rests && (it.offersResume || draft.empty && !editing && controls.replacing == null)
    }
    val available = if (editing) SendAction.SAVE else controls.nextAction(session, agent)
    val phone = LocalPhoneSettings.current
    val action = available?.preferred(connection, phone.waitForEnd)
    val something =
        draft.text.isNotBlank() ||
            draft.chips.isNotEmpty() ||
            draft.excerpts.isNotEmpty() ||
            draft.attempted != null
    val choosing = controls.modelSheet
    val ringed = ring?.facts(session, known)
    var expanded by
        rememberSaveable(controls) {
            mutableStateOf(false)
        }
    LaunchedEffect(controls.input.focused) {
        if (controls.input.focused) expanded = false
    }
    BackHandler(expanded) { expanded = false }
    val open = controls.input.focused || expanded
    val expansion = messageMotion(open || controls.dictating, controls.input.focused)
    DisposableEffect(controls, expansion) {
        controls.expansion = expansion
        onDispose { if (controls.expansion === expansion) controls.expansion = null }
    }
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
            if (holds.isNotEmpty()) confirm = true else controls.stop(connection, holds)
        }
    }
    val directory by controls.machine.link.directory.snapshot.collectAsState()
    val folder = directory.project(session.project)
    val off = folder != null && controls.machine.blocksMessages(session.project, session.agent)
    val offReason = "${agents.name(session.agent)} is turned off for this folder."
    val choices = controls.agentChoices(session, connection)
    val side = LocalSideChat.current
    val fork = controls.copyPoint?.takeUnless { goesBack || sending || editing || reserved }
    ComposerActions(
        controls.input,
        choices,
        choosing,
        side = side?.sheet?.let { it::show },
        fork = fork?.let { { controls.machine.goingBack(controls.id).copy(it) } },
        compact =
            details?.takeIf {
                connection != null &&
                    agent?.compact == true &&
                    session.canCompact &&
                    !controls.busy(Operation.COMPACT)
            },
    )
    val talk = rememberTalk(controls)
    val writable = !rests && session.archivedAt == null
    val speech = connection?.takeIf { writable && controls.machine.dictation.available(it) }
    val onPhone = writable && phone.dictationEnabled && phone.dictateOnPhone
    val talking = controls.conversation != null
    val listening = controls.dictating && !talking
    val openNext = LocalAfterSend.current
    val recovery = controls.folderRecovery
    val repeat = !editing && recovery.repeat != null
    val resume = repeat || !editing && recovery.resumeDraft
    val restore =
        session.restoreHint(connection).takeIf {
            !editing && controls.replacing == null && action == SendAction.SEND
        }
    val blocked =
        !editing && (off || recovery.blocked || session.worktreeBlocked && restore == null)
    fun send(chosen: SendAction, accepted: (() -> Unit)? = null) {
        if (
            blocked ||
                !editing && recovery.blocked ||
                controls.input.secretProblem(
                    chosen != SendAction.SEND || resume || controls.replacing != null
                ) != null
        )
            return
        if (repeat) {
            if (connection != null) recovery.resume(connection)
            return
        }
        if (resume && (controls.draft !== draft || !recovery.resumeDraft)) return
        if (controls.dictating)
            return controls.machine.dictation.finishAndSend(controls) {
                controls.sendWritten(chosen, accepted, after)
            }
        val written = controls.draft
        controls.showSent(written, chosen, after())
        controls.send(connection, written, session.agent, chosen, accepted = accepted)
    }
    fun sendEnd(action: SendAction) =
        EndAction(
            if (resume) EndLook.RESUME else EndLook.SEND,
            if (resume) "Resume" else action.label,
            "send",
            disabled =
                controls.input.secretProblem(
                    action != SendAction.SEND || resume || controls.replacing != null
                )
                    ?: when {
                        off && !editing -> offReason
                        blocked -> "Check the session’s folder before sending."
                        editing && !controls.held.changes && offline != null -> offline
                        reserved -> "Updating the queued message."
                        sending -> "Saving the message."
                        controls.sendsWhenWritten -> "Writing the last words, then sending."
                        repeat && controls.busy(Operation.AGAIN) -> "Resuming the message."
                        repeat -> offline
                        warning != null -> warning
                        problem != null -> problem
                        !listening && !draft.sendable -> "Enter a message."
                        else -> null
                    },
            effect = "end dictation and send".takeIf { listening },
            working = sending || controls.sendsWhenWritten,
            alternatives =
                buildList {
                    if (
                        resume ||
                            blocked ||
                            controls.input.review != null ||
                            controls.input.temporary.isNotEmpty()
                    )
                        return@buildList
                    if (available == SendAction.STEER) {
                        add(
                            Alternative(
                                SendAction.STEER.label,
                                "The agent reads it while it works",
                                LineIcons.arrowUp,
                            ) {
                                send(SendAction.STEER)
                            }
                        )
                        add(
                            Alternative(
                                SendAction.INSTEAD.label,
                                "Waits for the answer to finish",
                                LineIcons.clock,
                            ) {
                                send(SendAction.INSTEAD)
                            }
                        )
                    }
                    if (!editing && openNext != null)
                        add(
                            Alternative(
                                "Send and go to next",
                                "Requests first, then unread answers",
                                LineIcons.needsYou,
                            ) {
                                send(action, openNext)
                            }
                        )
                    if (connection != null && session.running && !stopping)
                        add(
                            Alternative(
                                "Stop the agent",
                                "What you wrote stays here",
                                LineIcons.square,
                                stop,
                            )
                        )
                },
        ) {
            send(action)
        }
    val stopEnd =
        EndAction(
            EndLook.STOP,
            "Stop",
            "stop",
            disabled = offline ?: "Stopping the agent.".takeIf { stopping },
            act = stop,
        )
    val resumeEnd =
        if (!off && session.state == SessionState.STOPPED && connection != null && ask == null) {
            val store = controls.machine.timeline.collectAsState().value
            val history = store?.takeIf { it.session == controls.id }?.snapshot?.collectAsState()
            controls.resumeEnd(session, history?.value, directory)?.let { stopped ->
                EndAction(
                    EndLook.RESUME,
                    "Resume",
                    "resume",
                    working = controls.busy(Operation.AGAIN),
                ) {
                    controls.carryOn(connection, stopped)
                }
            }
        } else null
    val end =
        when {
            rests || talking && controls.dictating -> null
            session.running && (action == null || !draft.sendable && !listening) -> stopEnd
            resumeEnd != null -> resumeEnd
            action == null || talking && !something -> null
            resume || blocked || something || listening || editing || speech == null ->
                sendEnd(action)
            else ->
                EndAction(
                    EndLook.VOICE,
                    "Voice conversation",
                    "talk",
                    disabled =
                        when {
                            reserved -> "Updating the queued message."
                            controls.machine.dictation.busy -> "Another dictation is running."
                            else -> null
                        },
                    act = talk,
                )
        }
    var alone by remember(controls) { mutableStateOf(false) }
    val collapsed = ask?.request?.collapsed ?: alone
    fun collapse(value: Boolean) {
        if (ask?.request == null) alone = value else ask.request.collapsed = value
    }
    val asking = ask != null && !collapsed
    val focus = remember { FocusRequester() }
    val projectFolder = rememberProjectFolder(controls, session)
    if (projectFolder != null) ProjectFolderSheets(projectFolder, controls.machine)
    MakeWay(controls, asking, focus)
    if (rests && controls.wantsFocus) SideEffect { controls.wantsFocus = false }
    else if (controls.wantsFocus && !reserved)
        LaunchedEffect(controls, asking) {
            if (asking) collapse(true)
            else {
                focus.requestFocus()
                controls.wantsFocus = false
            }
        }
    Column(Modifier.fillMaxWidth()) {
        Notices(room) {
            if (off && !asking) {
                MessageLine("$offReason Enable it or switch agents to send another message.")
                if (choices.switching?.reason == null && choices.offered.isNotEmpty())
                    Chip("Switch agent", "switch-folder-agent") {
                        choosing.show()
                        choosing.browsed = true
                        choosing.page = SheetPage.ALL
                        choosing.listed = choices.offered.first().id
                    }
                ChooseFolderAgents(controls.machine, session.project, session.agent)
            }
            if (rests && bar == null) MessageLine(PROJECT_PAUSED_LINE)
            DictationNotes(controls)
            if (sending || stopping || goesBack || controls.busy(Operation.UNQUEUE))
                LinearProgressIndicator(Modifier.fillMaxWidth())
            warning?.let { MessageLine(it) }
            controls.failure?.let { MessageLine(it) }
            controls.note?.let {
                MessageLine(it, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (controls.failure != null && controls.tooOldToSwitch) UpdateHere(controls.machine)
            controls.request
                ?.takeIf { it.sheet == null && (it.closed || ask == null) }
                ?.failure
                ?.let { MessageLine(it) }
            for (error in controls.input.attachmentErrors) MessageLine(revealHidden(error).text)
            problem?.let { MessageLine(it) }
            if (connection != null) AgentFailures(controls.machine, connection, agent)
        }
        if ((!asking || rests) && session.move !is SessionMove.Done)
            WaitingMessages(controls, session, connection, agent, room, rests)
        if (!asking || rests) HeldMessages(controls, queue, room, rests)
        if (connection == null && !rests) WaitingForConnection()
        if (!asking) line?.invoke()
        if (!asking && !rests && restore != null)
            MessageLine(restore, color = MaterialTheme.colorScheme.onSurfaceVariant)
        controls.conversation?.let { ConversationBar(it) }
        if (!asking)
            controls.machine.cards.chat?.takeIf { it.chat == controls.id }?.let { FolderAsks(it) }
        val piStatus = session.piStatus.orEmpty()
        if (!asking && bar == null && piStatus.isNotEmpty()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp).semantics {
                    liveRegion = LiveRegionMode.Polite
                },
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val color = MaterialTheme.colorScheme.onSurfaceVariant
                Text(
                    "Pi",
                    Modifier.padding(vertical = 4.dp),
                    color = color,
                    style = MaterialTheme.typography.labelSmall,
                )
                Column(
                    Modifier.weight(1f).heightIn(max = 120.dp).verticalScroll(rememberScrollState())
                ) {
                    for (status in piStatus) Text(
                        status,
                        Modifier.heightIn(min = 24.dp).padding(vertical = 4.dp),
                        color = color,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        }
        val growth =
            rememberGrowth(ask?.request to asking, if (asking) PANEL_TIME else COLLAPSE_TIME)
        Box(Modifier.grows(growth)) {
            Box(if (asking) Modifier.unplaced() else Modifier) message@{
                if (bar != null) {
                    if (!asking)
                        Column {
                            ask?.let { RequestLine(it) { collapse(false) } }
                            if (bar.offersResume) PauseBar(bar)
                            else BarBox("paused-bar") { QuietWords(PROJECT_PAUSED_LINE) }
                        }
                    return@message
                }
                MessageBox(
                    controls,
                    if (session.coordinates) "Message the coordinator" else "Message",
                    room,
                    enabled = !reserved,
                    shortPlaceholder = "Message",
                    attachable = known?.files == true || known?.images == true,
                    folder = workingFolder(controls.id, controls.machine),
                    open = open,
                    share = expansion.value,
                    expand = { if (!controls.input.focused) expanded = true },
                    focus = focus,
                    waiting = ask?.let { { RequestLine(it) { collapse(false) } } },
                    above =
                        if (controls.replacing == null) null
                        else {
                            { ReplacesLine(!sending, controls::cancelReplacing) }
                        },
                    dictate = speech,
                    offerPhone = onPhone,
                    busy = sending || reserved,
                    prediction = prediction,
                    projectFolder = projectFolder,
                    onReturn = if (editing || end == null) null else end::sendOnReturn,
                    middle = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            ModelButton(
                                choices,
                                choosing,
                                Modifier.weight(1f, fill = false),
                                share = it,
                            )
                            if (ring != null && ringed != null) RingButton(ring, ringed.fill, it)
                        }
                    },
                ) {
                    val writing = !talking && !controls.dictating
                    if (session.running && writing && end?.look == EndLook.SEND) EndButton(stopEnd)
                    if (resume && end?.look == EndLook.RESUME)
                        Action(
                            end.label,
                            end.tag,
                            Modifier.semantics { contentDescription = end.label },
                            enabled = end.enabled,
                            look = Look.FILLED,
                            onClick = end.act,
                        )
                    else end?.let { EndButton(it) }
                }
            }
            if (ask != null && asking)
                Box(Modifier.graphicsLayer { alpha = 0.3f + 0.7f * growth.share }) {
                    RequestPanel(ask, panelRoom(room), controls.files) { collapse(true) }
                }
        }
    }
    if (ring != null) RingSheets(ring, ringed, session.agent)
    if (confirm && holds.isNotEmpty() && connection != null)
        Confirm(
            "Stop the background work? The hold ends, and when no turn is running the agent's process ends, and with it what the agent started in the background.",
            "Stop",
            { confirm = false },
        ) {
            confirm = false
            controls.stop(connection, holds)
        }
}

internal fun ComposerState.agentChoices(
    session: EntityData.Session,
    connection: Connected?,
    coordinator: CoordinatorChoices? = null,
): AgentChoices {
    val agent = connection?.let { machine.agents.listed(it) }?.find { it.id == session.agent }
    val known = machine.agents.cached.find { it.id == session.agent }
    val preferences = machine.folderPreferences(machine.shownDirectory().project(session.project))
    val off = machine.blocksMessages(session.project, session.agent)
    return AgentChoices(
        machine.models,
        connection,
        if (off) null else agent ?: known.takeIf { connection == null },
        session.agent,
        coordinator?.pending ?: session.choice,
        session.mode,
        busy = busy(Operation.MODEL) && coordinator?.pending == null,
        modeBusy = busy(Operation.MODE),
        failure = if (coordinator == null) failure else coordinator.problem ?: choiceFailure,
        chooseModel = {
            if (connection != null) {
                if (coordinator == null) changeModel(connection, session, it)
                else coordinator.choose(this, session, it)
            }
        },
        chooseMode = {
            coordinator?.dismissProblem()
            if (connection != null) switch(connection, it)
        },
        agents = machine.agents.cached,
        customTarget = FileTarget.Session(id),
        customId = session.copilotAgent,
        acp =
            acpControlsFor(machine, agent, connection, FileTarget.Session(id)) { options ->
                if (connection != null) changeModel(connection, session, session.choice, options)
            },
        removedName = machine.agents.removedName(session.agent),
        blockedAgent = off,
        preferences = preferences,
        stars = machine.stars.on(connection),
        switching =
            AgentSwitching(
                when {
                    connection == null -> "${machine.name.oneLine()} is not connected."
                    else ->
                        session.switchBlock()
                            ?: when (machine.agents.current(connection)) {
                                null -> "Loading agents…"
                                is SessionResult.Failure -> "Could not list the agents."
                                else -> null
                            }
                },
                { session.switchMode(it.offers()) },
                busy(Operation.AGENT),
            ) { next, model ->
                coordinator?.dismissProblem()
                if (connection != null) switchAgent(connection, session.agent, next.id, model)
            },
    )
}

private const val PANEL_TIME = 350
private const val COLLAPSE_TIME = 200
private const val PANEL_SHARE = 0.75f
private val smallestRoom = 320.dp

/** Leaves some of the conversation in sight where there is enough height for both. */
private fun panelRoom(pane: Dp) = maxOf(pane * PANEL_SHARE, minOf(pane, smallestRoom))

/** Keeps the content and all it is doing, but shows nothing of it. */
internal fun Modifier.unplaced() =
    clearAndSetSemantics {}
    .layout { measurable, constraints ->
        measurable.measure(constraints)
        layout(0, 0) {}
    }

/** Gives the focus back after a request unless the project was paused. */
@Composable
private fun MakeWay(controls: ComposerState, asking: Boolean, focus: FocusRequester) {
    val paused = controls.machine.missions.pauses.holding(controls.id)?.holds == true
    val manager = LocalFocusManager.current
    var writing by remember(controls) { mutableStateOf(false) }
    LaunchedEffect(controls, asking, paused) {
        if (asking || paused) {
            writing = !paused && controls.input.focused
            if (controls.dictating) controls.machine.dictation.stop(controls)
            if (paused || writing) manager.clearFocus()
        } else if (writing) {
            writing = false
            focus.requestFocus()
        }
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
