package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.LinkedKind
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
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
internal fun OpeningSession(
    machine: Machine,
    id: String,
    showBack: Boolean,
    place: String?,
    listToggle: (@Composable () -> Unit)? = null,
) {
    val directory = machine.shownDirectory()
    val row = directory.session(id)?.let(directory::sessionRow)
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
                    row?.title ?: "Session",
                    back = inert.takeIf { showBack },
                    leading = listToggle,
                    actions = listOfNotNull(row?.linked?.let { linkedAction(it, inert) }),
                    menu =
                        if (row == null) emptyList()
                        else listOf(MenuEntry("Details", LineIcons.info, act = inert)),
                    detail = row?.let { { Place(row, place, offline(machine.name, state)) } },
                ) {
                    if (connected) LoadingConversation(row?.waitingRequest?.kind)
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
    if (sessions != null) ReturnToPlace(sessions, id)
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
    holder.SaveableStateProvider(id) {
        val row = directory.session(id)?.let(directory::sessionRow)
        CompositionLocalProvider(
            LocalSessionFolder provides rememberSessionFolder(id, row, sessions, over)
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
    visuals?.full?.let { full -> key(full) { VisualScreen(visuals, full) } }
}

/** Goes to where the conversation was being read when Android ended the app. */
@Composable
private fun ReturnToPlace(sessions: MachineSessions, id: String) {
    val before = rememberLeftOff {
        (sessions.place ?: sessions.reading)
            ?.takeIf { it.session == id }
            ?.run { arrayListOf<Any>(session, item, seq, above) }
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
    var details by rememberSaveable { mutableStateOf(false) }
    var step by rememberSaveable { mutableStateOf<RowAction?>(null) }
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
    val book = sessions?.let { remember(it, id, epoch) { SubagentBook(it, id) } }
    val subagents =
        if (sessions == null || book == null) null
        else subagentsShown(directory, id, sessions, book, connection, agent?.stopSubagent == true)
    var subagentsView by remember { mutableStateOf<SubagentsView?>(null) }
    val background =
        if (sessions == null || row == null || subagents == null) null
        else
            rememberBackground(
                sessions,
                id,
                row.session.background.orEmpty(),
                subagents,
                connection,
            ) {
                openPage?.invoke(BROWSER)
            }
    val links = sessions?.links
    val keepsSeveral = links?.supported == true
    val linkBook =
        if (sessions != null && row?.session?.links != null) rememberLinkBook(sessions, id)
        else null
    val only = row?.linked?.takeIf { it.pulls == 1L && it.issues == 0L }
    fun openLinks() {
        val single = linkBook?.links?.pulls?.singleOrNull()
        val number = row?.session?.pullRequest?.number
        when {
            links == null -> Unit
            !keepsSeveral ->
                if (number != null) links.chosen = LinkVisit(id, LinkedKind.PULL, number.toInt())
            only != null && single != null -> links.visit(id, single)
            else -> links.open(id)
        }
    }
    val box: @Composable (Dp) -> Unit = { room ->
        if (row != null && controls != null)
            key(controls) {
                val session = row.session
                val name = row.agentName(sessions.agents)
                if (summary?.kind == "secret" && request != null)
                    key(request) { SecretSheet(request, state, name, row.project, machine) }
                val store = sessions.timeline.collectAsState().value
                val waiting = openRequests(store?.takeIf { it.session == id }?.snapshot)
                val answered = controls.files.asking
                val files =
                    if (connection == null || summary == null && answered == null) emptyList()
                    else controls.files.of(waiting, summary?.id.orEmpty(), connection)
                val open = waiting.size - maxOf(files.size - 1, 0)
                val asked =
                    answered != null && connection != null ||
                        session.state == SessionState.NEEDS_YOU &&
                            connection != null &&
                            !loading &&
                            request?.closed != true &&
                            (session.request == null || request != null)
                Composer(
                    controls,
                    session,
                    machine,
                    state,
                    room,
                    if (asked) Ask(answered ?: request, connection, name, open, files) else null,
                ) {
                    store?.snapshot?.value?.items?.lastOrNull()?.seq ?: 0
                }
            }
    }
    Page(
        row?.title ?: "Session",
        back?.let {
            {
                val input = sessions?.composer?.input
                if (input?.suggestions != null) input.dismiss() else it()
            }
        },
        Modifier.testTag("conversation"),
        buildList {
            if (nextRequest != null) add(nextRequest.entry)
            if (openPage != null && sessions != null) {
                fun open(changes: Boolean) {
                    sessions.filesShowChanges = changes
                    openPage(FILES)
                }
                add(MenuEntry("Files", LineIcons.folder, tag = "session-files") { open(false) })
                add(
                    MenuEntry("Changes", LineIcons.squarePen, tag = "session-changes") {
                        open(true)
                    }
                )
                add(
                    MenuEntry("Terminal", LineIcons.terminal, tag = "session-terminal") {
                        openPage(TERMINAL)
                    }
                )
                add(
                    MenuEntry("Browser", LineIcons.globe, tag = "session-browser") {
                        openPage(BROWSER)
                    }
                )
            }
            if (target != null && agent != null && controls != null)
                contextEntry(controls, agent, target.row.session, false)?.let(::add)
            if (side != null)
                add(
                    MenuEntry("Side chat", LineIcons.messagesSquare, tag = "session-side-chat") {
                        side.sheet.show()
                    }
                )
            if (keepsSeveral && (row?.linked == null || only != null))
                add(
                    MenuEntry("Linked", LineIcons.gitPullRequest, tag = "menu-links") {
                        links.open(id)
                    }
                )
            if (subagents != null && subagents.found)
                add(
                    MenuEntry("Subagents", LineIcons.bot, tag = "menu-subagents") {
                        subagentsView = SubagentsView()
                    }
                )
            var divided = isNotEmpty()
            if (target != null)
                for (action in target.row.session.choices(target.section)) {
                    if (action == RowAction.ARCHIVE && target.row.session.running) continue
                    val first = divided
                    divided = false
                    add(
                        MenuEntry(action.label, action.icon, first) {
                            if (action == RowAction.RENAME || action == RowAction.SNOOZE)
                                step = action
                            else target.machine.rowActions.choose(target, action, inside = true)
                        }
                    )
                }
            if (row != null) add(MenuEntry("Details", LineIcons.info, divided) { details = true })
        },
        actions =
            listOfNotNull(
                row?.linked?.takeIf { links != null }?.let { linkedAction(it, ::openLinks) }
            ),
        leading = listToggle,
        detail =
            row?.let {
                {
                    Place(
                        row,
                        machine.takeIf { several },
                        if (connected) null else offline(machine, state),
                    )
                }
            },
        bottom = box,
    ) {
        if (sessions != null) RowFailure(sessions.rowActions)
        step?.let { chosen ->
            if (row != null)
                RowMenu(row, target?.section ?: Section.SESSIONS, machine, target, chosen) {
                    step = null
                }
        }
        if (row?.session?.archivedAt != null && sessions != null) {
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
        if (target != null && agent != null && controls != null)
            ContextSheet(controls, target.connection, agent, target.row.session)
        if (details && row != null)
            DetailsSheet(row, machine, row.agentName(sessions?.agents)) { details = false }
        if (loading) LoadingConversation(summary.kind)
        val titles =
            remember(directory, id) {
                (directory.subagents(id) +
                        listOfNotNull(
                            row?.session
                                ?.parent
                                ?.let(directory::session)
                                ?.let(directory::sessionRow)
                        ))
                    .associate { it.id to it.title }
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
                    ) {
                        val keys = it.mapTo(HashSet()) { item -> item.id }
                        subagentsView = SubagentsView(keys, keys.singleOrNull(), keys.size == 1)
                    }
                },
        )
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
            sessions?.namedFiles(id),
            if (sessions == null || !opensFiles) null
            else
                { file ->
                    sessions.fileToOpen = file
                    sessions.filesShowChanges = false
                    toPage?.invoke(FILES)
                },
        )
    }
}

@Composable
private fun subagentsShown(
    directory: DirectorySnapshot,
    id: String,
    sessions: MachineSessions,
    book: SubagentBook,
    connection: MachineState.Connected?,
    stopsTasks: Boolean,
): SubagentsShown {
    val store = sessions.timeline.collectAsState().value?.takeIf { it.session == id }
    val timeline =
        remember(store) {
                store?.snapshot?.distinctUntilChanged { old, new ->
                    old.older == new.older && old.subagents == new.subagents
                } ?: flowOf(TimelineSnapshot())
            }
            .collectAsState(store?.snapshot?.value ?: TimelineSnapshot())
            .value
    val children = remember(directory, id) { directory.subagents(id) }
    val runs = rememberRuns(timeline, book)
    return remember(children, runs, book, timeline, connection, stopsTasks) {
        SubagentsShown(children, runs, book, sessions.agents, timeline, connection, stopsTasks)
    }
}

private val TimelineSnapshot.subagents
    get() = items.filter { it.content is ItemContent.Subagent }

/** The requests of the conversation that wait for an answer. */
@Composable
internal fun openRequests(snapshot: StateFlow<TimelineSnapshot>?): List<TimelineItem> {
    val open = remember(snapshot) { mutableStateOf(snapshot?.value?.openRequests.orEmpty()) }
    LaunchedEffect(snapshot) {
        snapshot?.map { it.openRequests }?.distinctUntilChanged()?.collect { open.value = it }
    }
    return open.value
}

private val TimelineSnapshot.openRequests
    get() = items.filter {
        (it.content as? ItemContent.Request)?.outcome == RequestOutcome.OPEN
    }

@Composable
private fun Place(row: SessionRow, machine: String?, offline: Offline?) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.semantics(mergeDescendants = true) { stateDescription = row.status.words },
        Arrangement.spacedBy(6.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            listOfNotNull(machine, row.project).joinToString(" · "),
            Modifier.weight(1f, fill = false),
            color = muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall,
        )
        if (offline != null && offline.away != Away.ON_ITS_WAY)
            Text(
                "Not up to date",
                color = offline.color,
                maxLines = 1,
                style = MaterialTheme.typography.bodySmall,
            )
    }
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
private fun DetailsSheet(row: SessionRow, machine: String, agent: String, close: () -> Unit) {
    val session = row.session
    val time = rememberTimeWords()
    Sheet("Details", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(vertical = 8.dp)
                .testTag("details")
        ) {
            Detail("State", row.status.words)
            Detail("Project", row.project)
            Detail("Connection", machine)
            Detail("Agent", agent)
            session.model?.let { Detail("Model", it) }
            session.thinkingLevel?.let { Detail("Thinking level", it) }
            row.folder?.let { Folder(it) }
            session.mode?.let { Detail("Permission mode", it.modeName()) }
            Detail("Created", time.dated(session.created))
            Detail("Last activity", time.dated(session.lastActivity))
        }
    }
}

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
) {
    val store = sessions?.timeline?.collectAsState()?.value?.takeIf { it.session == id }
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
            } else if (sessions != null) {
                if (store != null)
                    key(store) {
                        Conversation(
                            store,
                            row.session,
                            row.agentName(sessions.agents),
                            connected,
                            directory.cursor?.epoch,
                            sessions.visuals?.takeIf { it.store === store },
                            sessions,
                            showLoading,
                            subagents,
                            if (pill == null) 0.dp else backgroundPillRoom,
                        ) {
                            sessions.reopen(store)
                        }
                    }
                else if (connected && showLoading) LoadingConversation()
            }
        }
        if (pill != null)
            BackgroundPill(pill, Modifier.align(Alignment.BottomCenter)) { background.open() }
    }
}
