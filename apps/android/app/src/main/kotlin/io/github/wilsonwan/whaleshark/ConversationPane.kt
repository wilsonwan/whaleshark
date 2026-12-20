package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ProvideTextStyle
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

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

private class ConversationActions(
    val items: List<HeaderAction>,
    val filesInMenu: Boolean,
    val compact: Boolean,
)

@Composable
private fun BoxWithConstraintsScope.conversationActions(
    leading: Boolean,
    nextRequest: HeaderAction?,
    files: (() -> Unit)?,
    jump: HeaderAction? = null,
): ConversationActions {
    val width = maxWidth - if (leading) touchTarget + 8.dp else 0.dp
    val em = with(LocalDensity.current) { MaterialTheme.typography.titleMedium.fontSize.toDp() }
    val normallyHidden = nextRequest != null && width < touchTarget * 3 + 44.dp + em * 6
    val slots = 2 + (if (nextRequest != null) 1 else 0) + (if (files != null) 1 else 0)
    val compact = jump != null && width < touchTarget * slots + 44.dp + em * 6
    val moveFiles =
        jump != null &&
            !normallyHidden &&
            files != null &&
            width < touchTarget * slots + 20.dp + em * 5
    val inMenu = normallyHidden || moveFiles
    val items = buildList {
        if (!moveFiles && jump != null) add(jump)
        if (nextRequest != null) add(nextRequest)
        if (moveFiles) add(jump)
        if (!inMenu && files != null)
            add(HeaderAction(LineIcons.folder, "Files", "session-files", onClick = files))
    }
    return ConversationActions(items, inMenu, compact)
}

@Composable
internal fun OpeningSession(
    machine: Machine,
    id: String,
    showBack: Boolean,
    nextRequest: HeaderAction?,
    listToggle: (@Composable () -> Unit)? = null,
) {
    val directory = machine.directory()
    val row = directory.session(id)?.let(directory::sessionRow)
    val connected = machine.state() is MachineState.Connected
    Surface(
        Modifier.fillMaxSize().clearAndSetSemantics {},
        color = MaterialTheme.colorScheme.surfaceDim,
    ) {
        BoxWithConstraints {
            val inert = {}
            val actions =
                conversationActions(
                    showBack || listToggle != null,
                    nextRequest,
                    inert.takeIf { machine.sessions != null },
                )
            Column {
                CompositionLocalProvider(LocalStaticHeader provides true) {
                    Header(
                        row?.title ?: "Session",
                        back = inert.takeIf { showBack },
                        leading = listToggle,
                        actions = actions.items,
                        menu =
                            if (row == null) emptyList()
                            else listOf(MenuEntry("Details", LineIcons.info, act = inert)),
                        detail = row?.let { { Place(row, machine.name, connected) } },
                    )
                }
                Panel { if (connected) LoadingConversation(row?.waitingRequest?.kind) }
            }
        }
    }
}

@Composable
internal fun ConversationPane(
    machine: Machine,
    id: String,
    back: (() -> Unit)?,
    nextRequest: HeaderAction?,
    listToggle: (@Composable () -> Unit)? = null,
    files: () -> Unit,
) {
    ConversationDetails(
        machine.directory(),
        id,
        machine.name,
        machine.state() is MachineState.Connected,
        back,
        machine.sessions,
        files,
        nextRequest,
        listToggle,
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
    files: (() -> Unit)? = null,
    nextRequest: HeaderAction? = null,
    listToggle: (@Composable () -> Unit)? = null,
) {
    val holder = rememberSaveableStateHolder()
    val viewer = sessions?.page
    if (viewer != null && viewer.store.session == id) {
        BackHandler { sessions.closePage() }
        PageScreen(sessions, viewer)
        return
    }
    holder.SaveableStateProvider(id) {
        BoxWithConstraints {
            ConversationBody(
                directory,
                id,
                machine,
                connected,
                back,
                sessions,
                files,
                nextRequest,
                listToggle,
            )
        }
    }
}

@Composable
private fun BoxWithConstraintsScope.ConversationBody(
    directory: DirectorySnapshot,
    id: String,
    machine: String,
    connected: Boolean,
    back: (() -> Unit)?,
    sessions: MachineSessions?,
    files: (() -> Unit)?,
    nextRequest: HeaderAction?,
    listToggle: (@Composable () -> Unit)?,
) {
    val row = directory.session(id)?.let(directory::sessionRow)
    var details by rememberSaveable { mutableStateOf(false) }
    var step by rememberSaveable { mutableStateOf<RowAction?>(null) }
    val linked = sessions?.link?.state?.collectAsState()?.value as? MachineState.Connected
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
    val openFiles = files?.takeIf { sessions != null }
    val jump = remember(sessions, id, epoch) { mutableStateOf<HeaderAction?>(null) }
    val actions =
        conversationActions(
            back != null || listToggle != null,
            nextRequest,
            openFiles,
            jump.value.takeIf { selected && row != null },
        )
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
            if (actions.filesInMenu && openFiles != null)
                add(MenuEntry("Files", LineIcons.folder, act = openFiles))
            if (target != null)
                for (action in target.row.session.choices(target.section)) {
                    if (action == RowAction.ARCHIVE && target.row.session.running) continue
                    val divided = action == RowAction.ARCHIVE || action == RowAction.UNARCHIVE
                    add(
                        MenuEntry(action.label, action.icon, divided) {
                            if (action == RowAction.RENAME || action == RowAction.SNOOZE)
                                step = action
                            else target.machine.rowActions.choose(target, action)
                        }
                    )
                }
            if (target != null && agent != null && controls != null)
                contextEntry(controls, agent, target.row.session, none { it.divided })?.let(::add)
            if (row != null)
                add(MenuEntry("Details", LineIcons.info, none { it.divided }) { details = true })
        },
        actions = actions.items,
        compactActions = actions.compact,
        leading = listToggle,
        detail = row?.let { { Place(row, machine, connected) } },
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
            val time =
                android.text.format.DateFormat.getTimeFormat(LocalContext.current)
                    .format(java.util.Date(it.until))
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
        if (target != null && agent != null && controls != null)
            ContextSheet(controls, target.connection, agent, target.row.session)
        if (details && row != null)
            DetailsSheet(row, machine, row.agentName(sessions?.agents)) { details = false }
        BoxWithConstraints(Modifier.weight(1f)) {
            val connection =
                (sessions?.link?.state?.collectAsState()?.value as? MachineState.Connected)
                    ?.takeIf { connected }
            val paneHeight = maxHeight
            val summary = row?.waitingRequest
            val request = controls?.request?.takeIf { it.summary == summary }
            val loading =
                selected &&
                    summary != null &&
                    connection != null &&
                    (request == null ||
                        !request.closed &&
                            request.failure == null &&
                            request.details(connection) == null)
            Column {
                if (loading) LoadingConversation(summary.kind)
                ConversationHistory(
                    row,
                    directory,
                    id,
                    machine,
                    connected,
                    sessions,
                    showLoading = selected && summary == null,
                    jump = jump,
                )
                if (row != null && controls != null)
                    key(controls) {
                        val session = row.session
                        if (session.state == SessionState.NEEDS_YOU) {
                            if (session.request == null || request != null)
                                key(request) {
                                    if (request != null && request.summary.kind == "secret")
                                        SecretSheet(
                                            request,
                                            connection,
                                            row.agentName(sessions.agents),
                                            row.project,
                                            machine,
                                        )
                                    if (!loading)
                                        RequestPanel(
                                            request,
                                            connection,
                                            room = paneHeight / 2,
                                        )
                                }
                        }
                        Composer(
                            controls,
                            session,
                            machine,
                            connection,
                            paneHeight,
                        )
                    }
            }
        }
    }
}

@Composable
private fun Place(row: SessionRow, machine: String, connected: Boolean) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.semantics(mergeDescendants = true) { stateDescription = row.status.words },
        Arrangement.spacedBy(6.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            "$machine · ${row.project}",
            Modifier.weight(1f, fill = false),
            color = muted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall,
        )
        if (!connected)
            Text(
                "Not up to date",
                color = MaterialTheme.colorScheme.error,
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
    val date = remember {
        DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM).withZone(ZoneId.systemDefault())
    }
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
            row.folder?.let { Folder(it) }
            session.mode?.let { Detail("Permission mode", it.modeName()) }
            Detail("Created", date.format(Instant.ofEpochMilli(session.created)))
            Detail("Last activity", date.format(Instant.ofEpochMilli(session.lastActivity)))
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
    jump: MutableState<HeaderAction?>,
) {
    val store = sessions?.timeline?.collectAsState()?.value?.takeIf { it.session == id }
    Column(Modifier.weight(1f)) {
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
                        { sessions.openPage(store, it.page, it.title) },
                        sessions,
                        showLoading,
                        jump,
                    ) {
                        sessions.reopen(store)
                    }
                }
            else if (connected && showLoading) LoadingConversation()
        }
    }
}
