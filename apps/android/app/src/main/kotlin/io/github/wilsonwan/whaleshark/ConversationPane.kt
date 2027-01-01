package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map

internal fun String.modeName() =
    when (this) {
        "ask" -> "Ask for everything"
        "accept-edits" -> "Accept edits"
        "auto" -> "Auto"
        "full-access" -> "Full access"
        else -> oneLine()
    }

private val SessionRow.waitingRequest
    get() = session.request?.takeIf { session.state == SessionState.NEEDS_YOU }

@Composable
private fun projectPressOf(connection: String?, row: SessionRow?, mission: EntityData.Mission?) =
    (row?.owner as? MissionOf)?.let { of ->
        mission?.let { projectPress(connection, of.mission, it) }
    }

@Composable
internal fun OpeningSession(
    machine: Machine,
    id: String,
    showBack: Boolean,
    place: String?,
    listToggle: (@Composable () -> Unit)? = null,
) {
    val directory = machine.shownDirectory()
    val row = directory.session(id)?.let(directory::sessionRow)
    val mission = directory.coordinatedBy(row)
    val state = machine.state()
    val connected = state is MachineState.Connected
    Surface(
        Modifier.fillMaxSize().clearAndSetSemantics {},
        color = MaterialTheme.colorScheme.surfaceDim,
    ) {
        Box {
            val inert = {}
            CompositionLocalProvider(LocalStaticHeader provides true) {
                Page(
                    mission?.title?.oneLine() ?: row?.title ?: "Session",
                    back = inert.takeIf { showBack },
                    leading = listToggle,
                    actions =
                        listOfNotNull(
                            mission?.let { overviewAction(it, inert) },
                            row?.linked?.let { linkedAction(it, inert) },
                        ),
                    menu =
                        if (row == null) emptyList()
                        else listOf(MenuEntry("Details", LineIcons.info, act = inert)),
                    detail =
                        row?.let {
                            { Place(row, place, machine.sessions, machine.shownDirectory()) }
                        },
                    mark = mission?.let { headerMark(it) },
                    press = projectPressOf(machine.entry.id, row, mission),
                ) {
                    val desk =
                        (row?.owner as? MissionOf)
                            ?.takeIf { mission != null }
                            ?.let { machine.sessions?.missions?.desk(it.mission) }
                    val doors = GreetingDoors(write = {}, addFolder = inert)
                    val beginning = desk?.takeIf { it.fresh }?.beginning(mission, doors)
                    if (beginning?.shown != null) FreshGreeting(beginning.shown)
                    else if (connected) LoadingConversation(row?.waitingRequest?.kind)
                }
            }
        }
    }
}

@Composable
internal fun ConversationPane(
    machine: Machine,
    id: String,
    back: (() -> Unit)?,
    nextRequest: NextRequest?,
    listToggle: (@Composable () -> Unit)? = null,
    several: Boolean = false,
    openSession: (String) -> Unit = {},
    over: (String) -> Unit,
) {
    ConversationDetails(
        machine.shownDirectory(),
        id,
        machine.name,
        machine.state() is MachineState.Connected,
        back,
        machine.sessions,
        over,
        nextRequest,
        listToggle,
        several,
        openSession,
    )
}

@Composable
internal fun ConversationDetails(
    directory: DirectorySnapshot,
    id: String,
    machine: String,
    connected: Boolean,
    back: (() -> Unit)?,
    sessions: MachineSessions? = null,
    over: ((String) -> Unit)? = null,
    nextRequest: NextRequest? = null,
    listToggle: (@Composable () -> Unit)? = null,
    several: Boolean = false,
    openSession: (String) -> Unit = {},
) {
    if (sessions != null) {
        ReturnToPlace(sessions, id)
        ReturnToTask(sessions, chatPlace(id))
    }
    val holder = rememberSaveableStateHolder()
    val setups = sessions?.setups
    RetainedEffect(setups, id) {
        onRetire { if (setups?.view?.session == id) setups.leave() }
    }
    val signIn = setups?.view?.takeIf { it.session == id }
    if (signIn != null) {
        val state by sessions.link.state.collectAsState()
        key(signIn) {
            AgentSetupScreen(
                sessions,
                signIn,
                state as? MachineState.Connected,
                machine.marked(),
            )
        }
        return
    }
    val proofs = sessions?.proofs
    RetainedEffect(proofs, id) {
        onRetire { if (proofs?.shown?.session == id) proofs.close() }
    }
    val review = proofs?.shown?.takeIf { it.session == id }
    if (review != null) {
        key(review) { ProofScreen(review) }
        return
    }
    holder.SaveableStateProvider(id) {
        val row = directory.session(id)?.let(directory::sessionRow)
        val ahead = sessions?.connection?.clockAhead ?: 0
        val now = remember(ahead) { { System.currentTimeMillis() + ahead } }
        CompositionLocalProvider(
            LocalSessionFolder provides rememberSessionFolder(id, row, sessions, over),
            LocalServerNow provides now,
            LocalCardDesk provides rememberCardDesk(id, sessions, over),
            LocalMissionColor provides directory.missionColor(id),
            LocalQuestionSessions provides
                remember(directory, id, openSession) {
                    QuestionSessions(directory, row?.session, openSession)
                },
        ) {
            WithSideChat(id, row, sessions, connected) {
                ConversationBody(
                    directory,
                    id,
                    machine,
                    connected,
                    back,
                    sessions,
                    over,
                    nextRequest,
                    listToggle,
                    several,
                    openSession,
                )
            }
        }
    }
    val visuals = sessions?.visuals?.takeIf { it.store.session == id }
    visuals
        ?.full
        ?.takeIf { !it.reviewed }
        ?.let { full -> key(full) { VisualScreen(visuals, full) } }
}

/** Goes to where the conversation was being read when Android ended the app. */
@Composable
private fun ReturnToPlace(sessions: MachineSessions, id: String) {
    val before = rememberLeftOff {
        (sessions.place ?: sessions.reading)
            ?.takeIf { it.session == id }
            ?.run { arrayListOf<Any>(session, item, seq, above ?: 0) }
    }
    DisposableEffect(sessions, before) {
        (before as List<*>?)?.let { (session, item, seq, above) ->
            sessions.place =
                SessionPlace(session as String, item as String, seq as Long, above as Int)
        }
        onDispose {}
    }
}

@Composable
private fun ConversationBody(
    directory: DirectorySnapshot,
    id: String,
    machine: String,
    connected: Boolean,
    back: (() -> Unit)?,
    sessions: MachineSessions?,
    over: ((String) -> Unit)?,
    nextRequest: NextRequest?,
    listToggle: (@Composable () -> Unit)?,
    several: Boolean,
    openSession: (String) -> Unit,
) {
    val row = directory.session(id)?.let(directory::sessionRow)
    var menu by rememberSaveable { mutableStateOf<MenuStep?>(null) }
    val state =
        sessions?.link?.state?.collectAsState()?.value.takeIf {
            it !is MachineState.Connected || connected
        }
    val linked = state as? MachineState.Connected
    val epoch = directory.cursor?.epoch
    val target =
        if (row != null && sessions != null && linked != null && epoch != null && connected)
            RowTarget(
                sessions,
                linked,
                epoch,
                row,
                row.session.section(System.currentTimeMillis()),
            )
        else null
    val selected = sessions == null || sessions.selected.collectAsState().value == id
    val controls = sessions?.composer?.takeIf { selected && it.id == id && it.epoch == epoch }
    val agent = target?.let { it.machine.agents.agent(it.connection, it.row.session.agent) }
    val openPage = over?.takeIf { sessions != null }
    val side = LocalSideChat.current
    val connection = linked?.takeIf { connected }
    val summary = row?.waitingRequest
    val request = controls?.request?.takeIf { it.summary == summary }
    val loading =
        selected &&
            summary != null &&
            connection != null &&
            (request == null ||
                !request.closed && request.failure == null && request.details(connection) == null)
    val subagents = sessions?.let {
        subagentsShown(directory, id, it, connection, agent?.stopSubagent == true)
    }
    val doors = LocalProjectDoors.current
    var subagentsView by
        rememberSaveable(stateSaver = SubagentsView.saver) { mutableStateOf<SubagentsView?>(null) }
    val background =
        if (sessions == null || row == null || subagents == null) null
        else
            rememberBackground(
                sessions,
                id,
                row.session.background.orEmpty(),
                subagents,
                connection,
                { openPage?.invoke(TERMINAL) },
            ) {
                openPage?.invoke(BROWSER)
            }
    val links = sessions?.links
    val linkBook =
        if (sessions != null && row?.session?.links != null) rememberLinkBook(sessions, id)
        else null
    val only = row?.linked?.takeIf { it.pulls == 1L && it.issues == 0L }
    fun openLinks() {
        val single = linkBook?.links?.pulls?.singleOrNull()
        if (links == null || row == null) return
        if (links.supported && only != null && single != null) links.visit(id, single)
        else links.openAll(row)
    }
    val device = openPage?.let { open ->
        sessions?.devices?.way(id, connection, row != null && row.session.archivedAt == null) {
            open(DEVICE)
        }
    }
    val thread = rememberOwnThread(sessions, row)
    thread?.now?.id?.let { shown ->
        DisposableEffect(sessions, shown) {
            val leave = sessions?.missions?.threads?.shows(shown)
            onDispose { leave?.invoke() }
        }
    }
    val steps = directory.steps(row)
    var stepsOpen by rememberSaveable { mutableStateOf(false) }
    val low = LocalWindowInfo.current.containerDpSize.height < lowForWriting
    val working = row?.owner as? MissionOf
    val pause = working?.let { sessions?.missions?.pauses?.of(it.mission) }
    val archivedProject = directory.archivedProjectOf(id)
    val box: @Composable (Dp) -> Unit = { room ->
        val inCard = sessions?.cards?.chat?.takeIf { it.chat == id }?.writing != null
        if (!low || !inCard)
            Column {
                SilentLine(sessions, directory, row, connection != null)
                AddingInChat(sessions, directory, row, openPage)
                ConversationFiles(sessions, directory, id, row, openSession)
                val move = row?.session?.move
                val moving = sessions?.moving
                if (
                    sessions != null &&
                        moving != null &&
                        row != null &&
                        !move.blocksWriting &&
                        (row.session.moveProposal != null || id in moving.preparing)
                )
                    MoveProposalCard(sessions, row, connection) { menu = MenuStep.MOVE }
                if (
                    moving != null &&
                        (move != null || moving.busy(id) || moving.failure(id) != null)
                )
                    MoveStatus(moving, id, move, connection, room) { menu = MenuStep.MOVE }
                if (archivedProject != null && sessions != null)
                    ArchivedBar(sessions, archivedProject, connection != null)
                else if (
                    row != null &&
                        controls != null &&
                        !move.blocksWriting &&
                        row.session.completedMove == null &&
                        !sessions.moving.starting(id)
                )
                    key(controls) {
                        val session = row.session
                        val name = row.agentName(sessions.agents)
                        if (summary?.kind == "secret" && request != null)
                            key(request) { SecretSheet(request, state, name, row.project, machine) }
                        val store = sessions.timeline.collectAsState().value
                        val waiting = openRequests(store?.takeIf { it.session == id }?.snapshot)
                        val answered = controls.files.asking
                        val files =
                            if (connection == null || summary == null && answered == null)
                                emptyList()
                            else controls.files.of(waiting, summary?.id.orEmpty(), connection)
                        val open = waiting.size - maxOf(files.size - 1, 0)
                        val asked =
                            answered != null && connection != null ||
                                session.state == SessionState.NEEDS_YOU &&
                                    connection != null &&
                                    !loading &&
                                    request?.closed != true &&
                                    (session.request == null || request != null)
                        Column {
                            if (controls.answered && !asked && summary == null)
                                NextPill(controls, nextRequest)
                            thread?.let { ThreadBar(sessions.missions.threads, it) }
                            val ring =
                                if (pause?.holds == true) null
                                else rememberUsageRing(sessions, row, openSession)
                            val book = side?.book
                            if (side != null && book != null && book.chats.isNotEmpty())
                                Action("Side chats (${book.chats.size})", "side-chat-count") {
                                    book.list()
                                    side.sheet.show()
                                }
                            if (!asked && summary == null && subagents != null)
                                SubagentWait(session, subagents) {
                                    subagentsView = SubagentsView()
                                }
                            Composer(
                                controls,
                                session,
                                subagents?.children.orEmpty(),
                                machine,
                                state,
                                room,
                                pause,
                                working?.let { { ProjectLine(sessions, directory, id, it) } },
                                if (asked)
                                    Ask(
                                        answered ?: request,
                                        connection,
                                        name,
                                        open,
                                        files,
                                        inProject = row.owner is MissionOf,
                                    )
                                else null,
                                ring,
                                details = { menu = MenuStep.DETAILS },
                            ) {
                                store?.snapshot?.value?.items?.lastOrNull()?.seq ?: 0
                            }
                        }
                    }
            }
    }
    val mission = directory.coordinatedBy(row)
    val desk = LocalHub.current?.desk
    val at = sessions?.let { SessionAt(it.machineId, id) }
    val guests = guestsOf(at)
    Page(
        mission?.title?.oneLine() ?: row?.title ?: "Session",
        back?.let {
            {
                val input = sessions?.composer?.input
                if (input?.suggestions != null) input.dismiss() else it()
            }
        },
        Modifier.testTag("conversation"),
        if (row == null) listOfNotNull(nextRequest?.entry) else emptyList(),
        actions =
            listOfNotNull(
                mission?.let { overviewAction(it) { openPage?.invoke(OVERVIEW) } },
                guests.ifEmpty { null }?.let { guestAction(it) { desk?.listing = at } },
                row?.linked?.takeIf { links != null }?.let { linkedAction(it, ::openLinks) },
                row?.let {
                    HeaderAction("menu") { shape ->
                        RoundAction(
                            LineIcons.ellipsisVertical,
                            "Menu",
                            "menu-${it.title}",
                            shape = shape,
                        ) {
                            menu = MenuStep.MAIN
                        }
                    }
                },
            ),
        leading = listToggle,
        detail =
            row?.let {
                {
                    Place(row, machine.takeIf { several }, sessions, directory) {
                        stepsOpen = true
                    }
                }
            },
        press = projectPressOf(sessions?.machineId, row, mission),
        bottom = box,
        mark = mission?.let { headerMark(it) },
    ) {
        if (stepsOpen)
            StepsCard(thread?.now?.title ?: row?.title.orEmpty(), steps, !connected) {
                stepsOpen = false
            }
        if (sessions != null) RowFailure(sessions.rowActions)
        val acts = sessions?.missions?.threads
        if (row?.session?.mission != null || acts?.failed == row?.id) ThreadFailure(acts)
        val step = menu
        if (step != null && row != null)
            SessionMenu(
                row,
                target?.section ?: row.session.section(System.currentTimeMillis()),
                machine,
                sessions,
                target,
                { place -> sessions?.visit(row, place)?.let { openPage?.invoke(it) } },
                step,
                { menu = it },
                OpenSessionMenu(
                    controls,
                    nextRequest,
                    device,
                    { subagentsView = SubagentsView() }.takeIf { subagents?.found == true },
                    side?.let { { it.sheet.show() } },
                    archivedProject != null,
                    subagents?.runs.orEmpty().any {
                        it.content.on != null && it.state == SubagentState.RUNNING
                    },
                ),
            ) {
                menu = null
            }
        if (row?.session?.archivedAt != null && archivedProject == null && sessions != null) {
            val connection = linked
            SlimLine(
                "This session is archived.",
                "Unarchive",
                "unarchive",
                LineIcons.archive,
                enabled = connected && connection != null && !sessions.rowActions.busy(id),
            ) {
                if (connection != null && epoch != null)
                    sessions.rowActions.choose(
                        RowTarget(sessions, connection, epoch, row, Section.ARCHIVED),
                        RowAction.UNARCHIVE,
                    )
            }
        }
        if (device?.desktop != null)
            SlimLine(
                "Desktop",
                "Watch",
                "watch-desktop",
                LineIcons.monitor,
                onClick = device.desktop,
            )
        row?.session?.hold?.let {
            val time = rememberTimeWords().clock(it.until)
            Column(
                Modifier.heightIn(max = 96.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 4.dp)
            ) {
                ProvideTextStyle(MaterialTheme.typography.bodySmall) {
                    Revealed("${row.background} until $time")
                }
            }
        }
        row?.session
            ?.parent
            ?.let { directory.session(it) }
            ?.let(directory::sessionRow)
            ?.let { parent ->
                SlimLine(
                    revealHidden("Subagent of ${parent.title}").text,
                    "Open",
                    "open-parent",
                    LineIcons.bot,
                ) {
                    openSession(parent.id)
                }
            }
        subagentsView?.let { view ->
            if (subagents != null)
                SubagentsSheet(
                    view,
                    subagents,
                    {
                        subagentsView = null
                        openSession(it)
                    },
                    { computer, session ->
                        subagentsView = null
                        doors?.session?.invoke(computer.connection, session)
                    },
                ) {
                    subagentsView = null
                }
        }
        background?.let {
            BackgroundSheet(it) { subagent ->
                when (subagent) {
                    is Subagent.Child -> openSession(subagent.key)
                    is Subagent.Task ->
                        subagentsView = SubagentsView(chosen = subagent.key, direct = true)
                }
            }
        }
        if (loading) LoadingConversation(summary.kind)
        val titles =
            remember(directory, id) {
                val starters = listOfNotNull(row?.session?.parent, row?.session?.startedBy)
                val others =
                    directory.entities.values.filter {
                        it.id in starters || (it.data as? EntityData.Session)?.startedBy == id
                    }
                (directory.subagents(id) + others.mapNotNull(directory::sessionRow)).associate {
                    it.id to it.title
                }
            }
        val copied = sessions?.goingBack(id)?.copied
        LaunchedEffect(copied) {
            if (copied == null) return@LaunchedEffect
            sessions.goingBack(id).showedCopy()
            openSession(copied)
        }
        ConversationHistory(
            row,
            directory,
            id,
            machine,
            connected,
            sessions,
            showLoading = selected && summary == null,
            background = background?.takeIf { row?.session?.archivedAt == null },
            subagents =
                remember(sessions?.agents?.cached, titles) {
                    SubagentLinks(
                        sessions?.agents?.cached.orEmpty().mapTo(HashSet()) { it.id },
                        titles::get,
                        openSession,
                    ) {
                        val keys = it.mapTo(HashSet()) { item -> item.id }
                        subagentsView = SubagentsView(keys, keys.singleOrNull(), keys.size == 1)
                    }
                },
            device?.watch,
            openPage,
        )
    }
}

@Composable
private fun rememberCardDesk(
    id: String,
    sessions: MachineSessions?,
    openPage: ((String) -> Unit)?,
): CardDesk? {
    val toPage by rememberUpdatedState(openPage)
    val opensPages = openPage != null
    return remember(id, sessions, opensPages) {
        sessions?.let {
            CardDesk(
                it,
                id,
                { page: String ->
                    toPage?.invoke(page)
                    Unit
                }
                    .takeIf { opensPages },
            )
        }
    }
}

@Composable
private fun rememberSessionFolder(
    id: String,
    row: SessionRow?,
    sessions: MachineSessions?,
    openPage: ((String) -> Unit)?,
): SessionFolder {
    val folder = folderOf(row, sessions)
    val toPage by rememberUpdatedState(openPage)
    val opensFiles = openPage != null
    return remember(folder, sessions, id, opensFiles) {
        SessionFolder(
            folder,
            sessions?.let { { NamedFiles(it, id) } },
            if (sessions == null || !opensFiles) null
            else
                { file ->
                    sessions.fileToOpen = file
                    sessions.filesShowChanges = false
                    toPage?.invoke(FILES)
                },
            { file: ThreadFilePlace ->
                toPage?.invoke(file.route)
                Unit
            }
                .takeIf { opensFiles },
            { upload: PdfUpload ->
                toPage?.invoke(upload.route)
                Unit
            }
                .takeIf { opensFiles },
        )
    }
}

@Composable
private fun subagentsShown(
    directory: DirectorySnapshot,
    id: String,
    sessions: MachineSessions,
    connection: MachineState.Connected?,
    stopsTasks: Boolean,
): SubagentsShown {
    val store = sessions.timeline.collectAsState().value?.takeIf { it.session == id }
    val timeline =
        remember(store) {
                store?.snapshot?.distinctUntilChanged { old, new ->
                    old.older == new.older &&
                        old.pageBoundary == new.pageBoundary &&
                        old.newerUntil == new.newerUntil &&
                        old.historyGeneration == new.historyGeneration &&
                        old.subagents == new.subagents
                } ?: flowOf(TimelineSnapshot())
            }
            .collectAsState(store?.snapshot?.value ?: TimelineSnapshot())
            .value
    val book =
        remember(sessions, id, store, timeline.historyGeneration, timeline.newerUntil) {
            SubagentBook(sessions, id)
        }
    val children = remember(directory, id) { directory.subagents(id) }
    val runs = rememberRuns(timeline, book)
    val places = remember(runs) { runs.mapNotNullTo(LinkedHashSet()) { it.content.on } }
    val computers =
        places.mapNotNull { on -> key(on) { knownComputer(on) }?.let { on to it } }.toMap()
    val hidden = rememberHiddenSubagents(sessions, id)
    val shown =
        remember(children, runs, book, timeline, connection, stopsTasks, computers, hidden) {
            SubagentsShown(
                children,
                runs,
                book,
                sessions.agents,
                timeline,
                connection,
                stopsTasks,
                hidden,
                computers,
            )
        }
    LaunchedEffect(shown, hidden.loaded) {
        if (hidden.loaded) shown.list.filterNot { it.finished }.forEach(hidden::restore)
    }
    return shown
}

internal val TimelineSnapshot.subagents
    get() = items.filter { it.content is ItemContent.Subagent } + liveRuns.values

/** The requests of the conversation that wait for an answer. */
@Composable
internal fun openRequests(snapshot: StateFlow<TimelineSnapshot>?): List<TimelineItem> {
    val open = remember(snapshot) { mutableStateOf(snapshot?.value?.openRequests.orEmpty()) }
    LaunchedEffect(snapshot) {
        snapshot?.map { it.openRequests }?.distinctUntilChanged()?.collect { open.value = it }
    }
    return open.value
}

@Composable
private fun Place(
    row: SessionRow,
    machine: String?,
    sessions: MachineSessions?,
    directory: DirectorySnapshot,
    showSteps: (() -> Unit)? = null,
) {
    val run = row.owner as? RunOf
    val owner = row.owner as? MissionOf
    val mission = owner?.let { directory.missionLine(it, row.id) }
    val folder =
        when {
            directory.project(row.session.project)?.withoutFolder != true -> row.project
            owner == null || owner.part != null -> "No folder"
            else -> sessions?.missions?.desk(owner.mission)?.mission?.let(directory::folderOf)
        }
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.semantics(mergeDescendants = true) { stateDescription = row.status.words },
        Arrangement.spacedBy(5.dp),
        Alignment.CenterVertically,
    ) {
        if (row.session.neverAutoArchive)
            Icon(
                LineIcons.shield,
                contentDescription = "Never archive automatically",
                Modifier.size(14.dp).testTag("conversation-archive-exempt"),
                tint = colors.onSurfaceVariant,
            )
        if (run != null)
            Icon(
                LineIcons.calendarClock,
                contentDescription = Place.AUTOMATIONS.label,
                Modifier.size(14.dp).testTag("in-automations"),
                tint = colors.onSurfaceVariant,
            )
        Text(
            listOfNotNull(
                    run?.let { automationName(it, sessions) } ?: mission,
                    machine,
                    folder,
                )
                .joinToString(" · "),
            Modifier.weight(1f, fill = false),
            color = colors.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall,
        )
        val steps = directory.steps(row)
        if (steps.isNotEmpty()) StepsCount(steps, showSteps)
    }
}

@Composable
private fun automationName(run: RunOf, sessions: MachineSessions?): String {
    val book = sessions?.automations
    val learned by
        produceState(book?.name(run.automation), book, run.automation) {
            value = book?.learnName(run.automation)
        }
    return learned?.oneLine() ?: "An automation"
}

@Composable
internal fun PlaceLine(machine: String, project: String?) =
    Text(
        listOfNotNull(machine, project).joinToString(" · "),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodySmall,
    )

@Composable
private fun ColumnScope.ConversationHistory(
    row: SessionRow?,
    directory: DirectorySnapshot,
    id: String,
    machine: String,
    connected: Boolean,
    sessions: MachineSessions?,
    showLoading: Boolean,
    background: BackgroundShown?,
    subagents: SubagentLinks,
    watch: (() -> Unit)?,
    openPage: ((String) -> Unit)?,
) {
    val settings = LocalSettingsPlace.current
    val store = sessions?.timeline?.collectAsState()?.value?.takeIf { it.session == id }
    val finding = sessions?.conversationFind?.session == id
    val session =
        row?.session
            ?.let { if (finding) it else it.copy(plan = emptyList()) }
            .let { remember(it) { it } }
    val coordinates = (row?.owner as? MissionOf)?.takeIf { it.part == null && it.session == id }
    val beginning =
        if (sessions == null || coordinates == null) null
        else
            chatBeginning(
                sessions,
                id,
                coordinates.mission,
                directory.mission(coordinates.mission),
                sessions.link.state.collectAsState().value as? MachineState.Connected,
                addFolder = settings?.let { { it.openToAddFolder(sessions, coordinates.mission) } },
            )
    val fresh = beginning?.takeIf { it.fresh }?.shown
    val pill = background?.pill
    Box(Modifier.weight(1f)) {
        Column(Modifier.fillMaxSize()) {
            if (row == null) {
                val archives = sessions?.archives
                when {
                    archives?.missing == id ->
                        Quiet(LineIcons.circleAlert, "This session is no longer on $machine.")
                    archives?.lookupFailure != null -> {
                        Quiet(LineIcons.circleAlert, archives.lookupFailure.orEmpty())
                        Action(
                            "Try again",
                            "retry-session",
                            enabled = connected,
                            icon = LineIcons.refreshCw,
                            modifier = Modifier.align(Alignment.CenterHorizontally),
                            onClick = archives::retryLookup,
                        )
                    }
                    connected && showLoading -> Quiet(LineIcons.clock, "Loading session…")
                }
            } else if (sessions != null && session != null) {
                if (store != null)
                    key(store) {
                        Conversation(
                            store,
                            session,
                            directory.project(session.project)?.archived == true,
                            row.agentName(sessions.agents),
                            connected,
                            directory.cursor?.epoch,
                            sessions.visuals?.takeIf { it.store === store },
                            sessions,
                            showLoading,
                            subagents,
                            if (pill == null) 0.dp else backgroundPillRoom,
                            watch,
                            directory.coordinatorOf(row.session),
                            beginning,
                            openPage,
                        ) {
                            sessions.reopen(store)
                        }
                    }
                else if (fresh != null) FreshGreeting(fresh)
                else if (connected && showLoading) LoadingConversation()
                val empty = store == null || rememberIsEmpty(store)
                if (!connected && empty && beginning?.shown == null)
                    KeptOfConversation(row.session, machine)
            }
        }
        if (pill != null)
            BackgroundPill(pill, Modifier.align(Alignment.BottomCenter)) { background.open() }
    }
}
