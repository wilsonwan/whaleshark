package io.github.wilsonwan.whaleshark

import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.AUTOMATIC_ARCHIVE
import io.github.wilsonwan.whaleshark.protocol.DeletionCheck
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.PRIVATE_FILES
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.RESTART_AGENT
import io.github.wilsonwan.whaleshark.protocol.SESSION_FOLDER_MOVE
import io.github.wilsonwan.whaleshark.protocol.START_ANEW
import io.github.wilsonwan.whaleshark.protocol.TIMELINE_FIND
import io.github.wilsonwan.whaleshark.protocol.fitsTitleInput
import io.github.wilsonwan.whaleshark.protocol.folderName
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import io.github.wilsonwan.whaleshark.protocol.privateFiles
import io.github.wilsonwan.whaleshark.protocol.sessionTitle
import io.github.wilsonwan.whaleshark.protocol.validClientPath
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.cardCorner
import io.github.wilsonwan.whaleshark.theme.projectsIcon
import kotlinx.coroutines.launch

/** A place of a session that its menu opens. */
internal enum class SessionView(val label: String, val icon: ImageVector, val tag: String) {
    CHANGES("Changes", LineIcons.fileDiff, "session-changes"),
    FILES("Files", LineIcons.folder, "session-files"),
    TERMINAL("Terminal", LineIcons.terminal, "session-terminal"),
    BROWSER("Browser", LineIcons.globe, "session-browser"),
    LINKED("Linked PRs and issues", LineIcons.link, "menu-links"),
}

private val tiles = SessionView.entries - SessionView.LINKED

internal enum class MenuStep(val title: String?) {
    MAIN(null),
    AUTO_ARCHIVE("Automatic archive"),
    ARCHIVE("Archive this session and its subagents?"),
    MOVE("Move to another computer"),
    PROJECT("Move into a project"),
    MESSAGES("Your messages"),
    ANEW("Start the agent anew"),
    DELETE("Delete session?"),
    RENAME("Rename"),
    FOLDER("Make it a folder"),
    MOVE_FOLDER("Move to folder"),
    SNOOZE("Snooze"),
    SNOOZE_UNTIL("Snooze until"),
    DETAILS("Details"),
}

internal fun RowTarget.archiveWarning(): String? {
    val directory = machine.link.directory.snapshot.value
    var count = 0
    var missing = false
    for (entity in directory.entities.values) {
        val session = entity.data as? EntityData.Session ?: continue
        if (session.parent == null || session.archivedAt != null) continue
        val above = parents(entity.id, directory::parentOf)
        if (above == null || directory.session(above.last()) == null) missing = true
        if (above != null && row.id in above) count++
    }
    return archiveWarning(count, missing)
}

internal const val WATCH_WARNING =
    "Archiving removes pull request watches. Undo won’t restore them."

internal fun archiveWarning(count: Int, missing: Boolean): String? {
    if (count == 0 && !missing) return null
    val known = if (count == 1) "1 subagent" else "$count subagents"
    return if (missing)
        "This also archives all unarchived subagents. $known found. Some parent sessions could not be found."
    else "This also archives $known."
}

/** What only the menu of the open session has. */
internal class OpenSessionMenu(
    val controls: ComposerState?,
    val nextRequest: NextRequest?,
    /** Null while there is no device to see. */
    val device: DeviceWay?,
    /** Null when the session has no subagents. */
    val subagents: (() -> Unit)?,
    /** Null where the agent or the server cannot have one. */
    val sideChat: (() -> Unit)?,
    /** Whether it belongs to a project that is archived, so that nothing can be sent to it. */
    val archivedProject: Boolean = false,
    val runningAway: Boolean = false,
)

internal val menuRow = 54.dp
private val tileGap = 8.dp
private const val OFF_ALPHA = 0.38f

/**
 * The menu of a session, in the list and in the session itself. The [target] is null while there is
 * no connection. It [open]s a place after it closed. What opens it at a [step] other than the first
 * passes that as [start] too, so that going back closes it.
 */
@Composable
internal fun SessionMenu(
    row: SessionRow,
    section: Section,
    name: String,
    sessions: MachineSessions?,
    target: RowTarget?,
    open: (SessionView) -> Unit,
    step: MenuStep,
    go: (MenuStep) -> Unit,
    inside: OpenSessionMenu? = null,
    start: MenuStep = MenuStep.MAIN,
    select: (() -> Unit)? = null,
    arrange: (() -> Unit)? = null,
    dismiss: () -> Unit,
) {
    val phone = LocalPhoneSettings.current
    val original = target?.row ?: row
    val actions = target?.machine?.rowActions
    val movingFolder = sessions?.folderMoves?.containsKey(row.id) == true
    val offline = if (target == null) sessions?.listChanges?.target(row) else null
    val offlineChoices =
        if (sessions?.rowActions?.busy(row.id) == true) emptyList() else offline?.choices.orEmpty()
    val enabled =
        target != null &&
            !movingFolder &&
            target.connection === target.machine.connection &&
            !target.machine.rowActions.busy(row.id) &&
            !row.session.move.blocksWriting &&
            !target.machine.moving.busy(row.id)
    val snoozeEnabled = enabled || RowAction.SNOOZE in offlineChoices
    val agent = target?.let { it.machine.agents.agent(it.connection, row.session.agent) }
    val thread = rememberOwnThread(sessions, row)
    fun act(act: ThreadAct) {
        if (thread != null) sessions?.missions?.threads?.act(act, thread.now.mission, thread.now.id)
    }
    fun submit(action: RowAction, title: String = "", until: Long? = null) {
        dismiss()
        if (action == RowAction.SUGGEST && thread != null) return act(ThreadAct.SUGGEST)
        if (target != null) actions?.choose(target, action, title, until, inside != null)
        else if (offline != null && action in offlineChoices)
            sessions?.listChanges?.choose(offline, action, until, inside != null)
    }
    val leave = {
        if (!movingFolder) {
            sessions?.projectMoves?.close(row.id)
            dismiss()
        }
    }
    val controls = inside?.controls
    val canStart =
        controls != null &&
            !inside.archivedProject &&
            target != null &&
            !row.session.move.blocksWriting &&
            START_ANEW in target.connection.features &&
            row.session.switchBlock(startAnew = true) == null &&
            !controls.busy(Operation.AGENT)
    val title = if (step == MenuStep.RENAME && thread != null) RENAME_THREAD else step.title
    Sheet(title ?: original.title, leave, heading = false) {
        val back = {
            when {
                movingFolder -> {}
                step == MenuStep.MESSAGES -> dismiss()
                step == MenuStep.SNOOZE_UNTIL -> go(MenuStep.SNOOZE)
                step == MenuStep.PROJECT && sessions?.projectMoves?.back(row.id) == true -> {}
                start == MenuStep.MAIN -> go(MenuStep.MAIN)
                else -> dismiss()
            }
        }
        BackHandler(step != MenuStep.MAIN, back)
        title?.let { SheetHeader(it, LineIcons.arrowLeft, "Back", "menu-back", back) }
        when (step) {
            MenuStep.MAIN ->
                Main(
                    row,
                    section,
                    name,
                    sessions,
                    target,
                    enabled,
                    offlineChoices,
                    open,
                    inside,
                    thread,
                    {
                        dismiss()
                        act(it)
                    },
                    dismiss,
                    { go(MenuStep.MESSAGES) },
                    if (canStart) ({ go(MenuStep.ANEW) }) else null,
                    { go(MenuStep.FOLDER) },
                    { go(MenuStep.MOVE_FOLDER) },
                    { go(MenuStep.PROJECT) },
                    { go(MenuStep.MOVE) },
                    { go(MenuStep.AUTO_ARCHIVE) },
                    select,
                    arrange,
                ) {
                    when (it) {
                        RowAction.ARCHIVE ->
                            if (phone.askArchive && target?.archiveWarning() != null)
                                go(MenuStep.ARCHIVE)
                            else submit(it)
                        RowAction.DELETE -> go(MenuStep.DELETE)
                        RowAction.RENAME -> go(MenuStep.RENAME)
                        RowAction.SNOOZE -> go(MenuStep.SNOOZE)
                        null -> go(MenuStep.DETAILS)
                        else -> submit(it)
                    }
                }
            MenuStep.MESSAGES -> YourMessages(sessions, row.id, target?.connection, dismiss)
            MenuStep.AUTO_ARCHIVE ->
                Rows {
                    if (target != null)
                        ArchiveChoices(target, row.session.neverAutoArchive, enabled, dismiss)
                }
            MenuStep.ARCHIVE ->
                Rows {
                    target?.archiveWarning()?.let { Text(it) }
                    Text(WATCH_WARNING)
                    Action(
                        "Archive",
                        "confirm-archive",
                        enabled = enabled && !row.session.running,
                        look = Look.FILLED,
                        modifier = Modifier.align(Alignment.End),
                    ) {
                        submit(RowAction.ARCHIVE)
                    }
                }
            MenuStep.ANEW ->
                Rows {
                    var summary by rememberSaveable { mutableStateOf(false) }
                    Text(
                        "Earlier messages stay here. The agent starts fresh with your next message."
                    )
                    Row(
                        Modifier.fillMaxWidth()
                            .toggleable(summary, role = Role.Checkbox) { summary = it }
                            .testTag("give-summary"),
                        Arrangement.spacedBy(12.dp),
                        Alignment.CenterVertically,
                    ) {
                        Checkbox(summary, null)
                        Text("Give it a summary")
                    }
                    Action(
                        "Start anew",
                        "confirm-anew",
                        enabled = enabled && canStart,
                        look = Look.FILLED,
                        modifier = Modifier.align(Alignment.End),
                    ) {
                        if (target != null)
                            controls?.startAnew(target.connection, original.session.agent, summary)
                        dismiss()
                    }
                }
            MenuStep.MOVE -> Rows { MoveSheet(row, target, dismiss) }
            MenuStep.PROJECT -> if (sessions != null) IntoProject(row, sessions, leave)
            MenuStep.FOLDER -> if (sessions != null) MakeFolder(sessions, row.id, dismiss)
            MenuStep.MOVE_FOLDER -> MoveFolder(target, enabled, dismiss)
            MenuStep.DELETE ->
                Rows {
                    val preview by
                        produceState<SessionResult<DeletionCheck?>?>(null, target) {
                            value =
                                if (target == null || PRIVATE_FILES !in target.connection.features)
                                    SessionResult.Success(null)
                                else
                                    target.machine.actions.write(target.connection) {
                                        send(privateFiles(original.id))
                                    } ?: SessionResult.Failure("Not connected")
                        }
                    var remove by remember(target) { mutableStateOf(false) }
                    var removeWorktree by remember(target) { mutableStateOf(false) }
                    val check = (preview as? SessionResult.Success)?.value
                    val files = check?.folder
                    val worktree = check?.worktree
                    val question = "Delete “${original.isolatedTitle}”? This cannot be undone."
                    when {
                        preview == null -> Text("Checking the session’s files…")
                        preview is SessionResult.Failure ->
                            Text("Could not check the files. Close this menu and try again.")
                        worktree != null -> {
                            Text(question)
                            DeletedWorktreeRows(worktree, removeWorktree) { removeWorktree = it }
                        }
                        files == null -> Text("$question Files in the folder stay.")
                        else -> {
                            Text(question)
                            val size = files.bytes?.let(::fileSize) ?: "Size unavailable"
                            Text("Private folder ($size)\n${files.path}")
                            if (files.shared)
                                Text("Another session uses this folder. Its files stay.")
                            else if (files.bytes == null) Text("Files in the folder stay.")
                            else {
                                Text("Files stay here unless you delete them too.")
                                TickRow("Also delete the files", "delete-files", remove) {
                                    remove = it
                                }
                            }
                        }
                    }
                    Row(Modifier.align(Alignment.End), Arrangement.spacedBy(8.dp)) {
                        Action("Cancel", "cancel-delete") { back() }
                        Action(
                            "Delete",
                            "confirm-delete",
                            enabled = enabled && preview is SessionResult.Success,
                            look = Look.FILLED,
                        ) {
                            dismiss()
                            if (target != null)
                                actions?.choose(
                                    target,
                                    RowAction.DELETE,
                                    deleteFiles = remove,
                                    removeWorktree = worktree?.removal?.takeIf { removeWorktree },
                                )
                        }
                    }
                }
            MenuStep.RENAME -> {
                if (thread != null && sessions != null) {
                    ThreadName(sessions.missions.threads, thread, dismiss)
                    return@Sheet
                }
                val before = rememberSaveable { original.session.title }
                var conflict by rememberSaveable { mutableStateOf(false) }
                val changed = conflict || before != row.session.title
                if (changed) Text("The session name has changed.")
                Rename(before, enabled && !changed) { title ->
                    if (target != null)
                        actions?.choose(
                            target,
                            RowAction.RENAME,
                            title,
                            inside = inside != null,
                            expected = before,
                        ) {
                            if (target.renameConflict) conflict = true else dismiss()
                        }
                }
            }
            MenuStep.SNOOZE ->
                Rows {
                    SnoozeChoices(
                        phone.snoozeTimes,
                        manual = target?.manualWake == true || offline?.access?.manual == true,
                        snoozeEnabled,
                        own = { go(MenuStep.SNOOZE_UNTIL) },
                    ) {
                        submit(RowAction.SNOOZE, until = it)
                    }
                }
            MenuStep.SNOOZE_UNTIL ->
                Rows { OwnSnoozeTime(snoozeEnabled) { submit(RowAction.SNOOZE, until = it) } }
            MenuStep.DETAILS ->
                SessionDetails(row, name, sessions, agent, inside?.controls, dismiss)
        }
    }
}

/** It [choose]s null for the details. */
@Composable
private fun ColumnScope.Main(
    row: SessionRow,
    section: Section,
    name: String,
    sessions: MachineSessions?,
    target: RowTarget?,
    enabled: Boolean,
    offlineChoices: List<RowAction>,
    open: (SessionView) -> Unit,
    inside: OpenSessionMenu?,
    thread: ThreadShown?,
    act: (ThreadAct) -> Unit,
    dismiss: () -> Unit,
    messages: () -> Unit,
    anew: (() -> Unit)?,
    promote: () -> Unit,
    moveFolder: () -> Unit,
    intoProject: () -> Unit,
    move: () -> Unit,
    automaticArchive: () -> Unit,
    select: (() -> Unit)?,
    arrange: (() -> Unit)?,
    choose: (RowAction?) -> Unit,
) {
    val original = target?.row ?: row
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    val host = LocalFloatingPlace.current?.announcements
    fun announce(text: String) {
        if (host != null && sessions != null) sessions.scope.launch { host.showSnackbar(text) }
        else Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
    }
    fun visit(place: SessionView) {
        dismiss()
        open(place)
    }
    Column(Modifier.padding(horizontal = 24.dp).semantics(mergeDescendants = true) { heading() }) {
        Text(
            revealHidden(original.title),
            inlineContent = marks,
            fontWeight = FontWeight.Medium,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.titleMedium,
        )
        Text(
            "${row.project} · ${row.agentName(sessions?.agents)}",
            Modifier.padding(top = 2.dp),
            color = colors.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    Rows {
        if (target == null) {
            val state = sessions?.link?.state?.collectAsState()?.value
            offline(name, state.takeIf { it !is MachineState.Connected })?.let {
                Column(Modifier.padding(horizontal = 10.dp)) { OfflineLine(it) }
            }
        }
        val privateFolder =
            sessions?.shownDirectory()?.project(row.session.project)?.withoutFolder == true
        if (sessions != null) Tiles(privateFolder) { visit(it) }
        if (sessions != null) OfProject(row, sessions, dismiss)
        SheetGroup {
            if (select != null)
                MenuRow("Select", LineIcons.circleCheck, "menu-Select") {
                    dismiss()
                    select()
                }
            if (arrange != null)
                MenuRow("Arrange sessions", LineIcons.gripVertical, "arrange-sessions") {
                    dismiss()
                    arrange()
                }
            if (thread != null) ThreadRows(thread, act)
            inside?.nextRequest?.let { next ->
                MenuRow(
                    "Next request",
                    LineIcons.needsYou,
                    "next-request",
                    next.enabled,
                    aside = { Aside(next.waiting) },
                ) {
                    dismiss()
                    next.open()
                }
            }
            val linked = row.linked
            val signIn = sessions?.waitsForSignIn(row) == true
            if (
                privateFolder &&
                    sessions.connection?.features?.contains(NO_FOLDER) == true &&
                    section != Section.ARCHIVED &&
                    row.session.parent == null
            )
                MenuRow("Make it a folder", LineIcons.folder, "make-folder", enabled) { promote() }
            if (
                target != null &&
                    SESSION_FOLDER_MOVE in target.connection.features &&
                    row.session.ownsFolderChoice
            )
                MenuRow(
                    "Move to folder…",
                    LineIcons.folder,
                    "move-folder",
                    enabled && row.session.folderWait == null,
                    detail = row.session.folderWait,
                ) {
                    moveFolder()
                }
            if (
                !privateFolder &&
                    (sessions?.links?.supported == true || sessions != null && linked != null)
            )
                MenuRow(
                    SessionView.LINKED.label,
                    SessionView.LINKED.icon,
                    SessionView.LINKED.tag,
                    aside =
                        if (signIn) ({ Aside("Sign in", warns = true) })
                        else linked?.let { { Aside("${it.pulls + it.issues}") } },
                ) {
                    visit(SessionView.LINKED)
                }
            inside?.device?.let { way ->
                MenuRow(way.label, LineIcons.smartphone, "session-device") {
                    dismiss()
                    way.open()
                }
            }
            inside?.subagents?.let { show ->
                MenuRow("Subagents", LineIcons.bot, "menu-subagents") {
                    dismiss()
                    show()
                }
            }
            if (target != null)
                LearnsTitleApi(target.machine, target.connection) {
                    target.apiReady = it
                    target.machine.missions.threads.apiReady = it
                }
            if (inside != null && row.session.coordinates) ProjectStepsRow()
            for (action in original.choices(section, target)) {
                if (action == RowAction.ARCHIVE && row.session.running) continue
                if (thread != null && !thread.keeps(action)) continue
                MenuRow(
                    action.label,
                    action.icon,
                    "menu-${action.label}",
                    enabled || action in offlineChoices,
                ) {
                    choose(action)
                }
            }
            if (target != null && AUTOMATIC_ARCHIVE in target.connection.features)
                MenuRow(
                    "Automatic archive",
                    LineIcons.archive,
                    "menu-auto-archive",
                    enabled,
                    choose = automaticArchive,
                )
            MenuRow("Copy session ID", LineIcons.copy, "menu-copy-session-id") {
                dismiss()
                announce(
                    if (context.copyText(original.id)) "Session ID copied."
                    else "Could not copy the session ID. Try again."
                )
            }
            val share = sessions?.let { sharing(SessionAt(it.machineId, row.id)) }
            if (share != null && row.session.archivedAt == null)
                MenuRow("Let someone watch…", LineIcons.eye, "menu-share") {
                    dismiss()
                    share()
                }
            if (sessions?.missions?.moves == true && row.movesIntoProject)
                MenuRow(
                    INTO_PROJECT_LABEL,
                    projectsIcon,
                    "menu-into-project",
                    enabled,
                    choose = intoProject,
                )
            if (
                target != null &&
                    section != Section.ARCHIVED &&
                    target.machine.moving.supports(target.connection) &&
                    LocalServers.current.otherMachines(target.machine).isNotEmpty()
            )
                MenuRow(MOVE_LABEL, LineIcons.arrowRight, "menu-move", enabled, choose = move)
            if (inside != null) {
                MenuRow(
                    "Your messages",
                    LineIcons.messageSquare,
                    "menu-your-messages",
                    choose = messages,
                )
                if (target != null && TIMELINE_FIND in target.connection.features)
                    MenuRow("Find in conversation", LineIcons.search, "menu-find") {
                        val machine = target.machine
                        val find = machine.conversationFind
                        if (find?.session == row.id) find.selectQuery()
                        else
                            machine.conversationFind =
                                ConversationFind(row.id, inside.controls?.input?.focused == true)
                        dismiss()
                    }
                val supported =
                    target?.let { RESTART_AGENT in it.connection.features }
                        ?: (sessions?.restartSupported == true)
                if (supported) {
                    val controls = inside.controls
                    val reason =
                        when {
                            target == null || target.machine.connection !== target.connection ->
                                "Reconnect to restart the agent."
                            inside.archivedProject -> "Unarchive this project first."
                            row.session.archivedAt != null -> "Unarchive this session first."
                            controls == null -> "Wait for the session to open."
                            controls.busy(Operation.AGENT) -> "Waiting for the server…"
                            else ->
                                controls.restartBlock(row.session, inside.runningAway)
                                    ?: "Wait for the current change to finish."
                                        .takeUnless { enabled }
                        }
                    SheetRow(
                        "Restart agent",
                        "menu-restart-agent",
                        opens(reason == null) {
                            if (target != null && controls != null) {
                                dismiss()
                                controls.restartAgent(target.connection) {
                                    announce(
                                        "Your next message will restart the agent and continue the same conversation."
                                    )
                                }
                            }
                        },
                        detail = reason,
                        height = menuRow,
                        icon = { SheetIcon(LineIcons.rotateCcw) },
                    )
                }
            }
            if (anew != null)
                MenuRow(
                    "Start the agent anew",
                    LineIcons.refreshCw,
                    "menu-anew",
                    enabled,
                    choose = anew,
                )
            inside?.sideChat?.let { show ->
                MenuRow("Side chat", LineIcons.messagesSquare, "session-side-chat") {
                    dismiss()
                    show()
                }
            }
            val agent = target?.let { it.machine.agents.agent(it.connection, row.session.agent) }
            val usage = row.contextUsage(agent)
            MenuRow(
                "Details",
                LineIcons.info,
                "menu-Details",
                aside =
                    usage?.let {
                        { Aside("Context ${it.percent}%", "context", warns = it.nearlyFull) }
                    },
            ) {
                choose(null)
            }
        }
    }
}

@Composable
private fun OfProject(row: SessionRow, sessions: MachineSessions, dismiss: () -> Unit) {
    val mission = sessions.shownDirectory().coordinatedBy(row) ?: return
    val id = (row.owner as MissionOf).mission
    val settings = LocalSettingsPlace.current
    val pause = sessions.missions.pauses.of(id)
    val desk = sessions.missions.desk(id)
    var notices by rememberSaveable(id) { mutableStateOf(false) }
    var problem by remember(id) { mutableStateOf<String?>(null) }
    val able = pause.connected && !desk.busy && mission.archivedAt == null
    if (notices)
        NoticesSheet(mission.notify, able, { notices = false }) {
            desk.setNotices(mission.notify, it, { message -> problem = message }, dismiss)
        }
    SheetGroup {
        if (settings != null)
            MenuRow("Settings", LineIcons.settings, "project-settings") {
                dismiss()
                settings.openSettings(sessions.machineId, id)
            }
        if (mission.notify != null && MISSION_NOTICES in sessions.missions.features) {
            MenuRow("Notifications", LineIcons.bell, "project-notices", able) {
                problem = null
                notices = true
            }
            SettingProblem(problem)
        }
        if (mission.archivedAt != null || MISSION_PAUSE !in sessions.missions.features)
            return@SheetGroup
        val choice = if (mission.pausedAt == null) MissionChoice.PAUSE else MissionChoice.RESUME
        MenuRow(
            choice.label,
            choice.icon,
            "project-${choice.name.lowercase()}",
            pause.connected && !pause.busy,
        ) {
            dismiss()
            pause.set(choice == MissionChoice.PAUSE)
        }
    }
}

@Composable
internal fun ColumnScope.Rows(content: @Composable ColumnScope.() -> Unit) =
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = sheetMargin)
            .padding(top = 16.dp, bottom = 20.dp),
        Arrangement.spacedBy(14.dp),
        content = content,
    )

@Composable
private fun Tiles(privateFolder: Boolean, open: (SessionView) -> Unit) {
    val shown = if (privateFolder) tiles - SessionView.CHANGES else tiles
    Tiles(shown) { place, modifier ->
        Tile(place.label, place.icon, place.tag, modifier) { open(place) }
    }
}

/** What a menu has at its top, in one line where the text leaves the room. */
@Composable
internal fun <T> Tiles(shown: List<T>, tile: @Composable (T, Modifier) -> Unit) {
    val inOneLine = if (LocalDensity.current.fontScale > LARGE_TEXT) 2 else maxOf(shown.size, 1)
    Column(verticalArrangement = Arrangement.spacedBy(tileGap)) {
        for (line in shown.chunked(inOneLine)) Row(
            horizontalArrangement = Arrangement.spacedBy(tileGap)
        ) {
            for (one in line) tile(one, Modifier.weight(1f))
        }
    }
}

@Composable
internal fun Tile(
    label: String,
    icon: ImageVector,
    tag: String,
    modifier: Modifier,
    enabled: Boolean = true,
    lines: Int = 1,
    open: () -> Unit,
) {
    Column(
        modifier
            .clip(RoundedCornerShape(cardCorner))
            .clickable(enabled, role = Role.Button, onClick = open)
            .testTag(tag)
            .rowFill()
            .alpha(if (enabled) 1f else OFF_ALPHA)
            .heightIn(min = 76.dp)
            .padding(horizontal = 4.dp, vertical = 12.dp),
        Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Icon(icon, contentDescription = null, Modifier.size(iconSize))
        Text(
            label,
            maxLines = lines,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.labelLarge,
        )
    }
}

@Composable
internal fun MenuRow(
    label: String,
    icon: ImageVector,
    tag: String,
    enabled: Boolean = true,
    aside: (@Composable () -> Unit)? = null,
    detail: String? = null,
    choose: () -> Unit,
) =
    SheetRow(
        label,
        tag,
        opens(enabled, choose),
        detail = detail,
        height = menuRow,
        icon = {
            Icon(
                icon,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        },
        aside = aside,
    )

@Composable
internal fun Aside(text: String, tag: String = "aside", warns: Boolean = false) =
    Text(
        text,
        Modifier.testTag(tag),
        color =
            if (warns) LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
            else MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun ColumnScope.MakeFolder(sessions: MachineSessions, id: String, dismiss: () -> Unit) {
    var name by rememberSaveable(id) { mutableStateOf("") }
    var parent by rememberSaveable(id) { mutableStateOf("") }
    var failure by remember { mutableStateOf<String?>(null) }
    val busy = sessions.projects.busy(id)
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 12.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        OutlinedTextField(
            name,
            { name = it },
            label = { Text("Name") },
            singleLine = true,
            enabled = !busy,
            modifier = Modifier.fillMaxWidth().testTag("folder-name"),
        )
        OutlinedTextField(
            parent,
            { parent = it },
            label = { Text("Parent folder") },
            placeholder = { Text("Default folder") },
            singleLine = true,
            enabled = !busy,
            modifier = Modifier.fillMaxWidth().testTag("folder-parent"),
        )
        failure?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Action(
            "Make it a folder",
            "save-folder",
            enabled =
                !busy &&
                    folderName(name.trim()) != null &&
                    (parent.isBlank() || validClientPath(parent.trim())),
            look = Look.FILLED,
            modifier = Modifier.align(Alignment.End),
        ) {
            sessions.projects.promote(id, name.trim(), parent.trim(), { failure = it }, dismiss)
        }
    }
}

private val nameSaver =
    listSaver<TextFieldValue, Any>(
        { listOf(hideKeys(it.text), it.selection.start, it.selection.end) },
        { (text, start, end) ->
            TextFieldValue(text as String, TextRange(start as Int, end as Int))
        },
    )

/**
 * A field with the name of [before]. With [selected] it has the focus at once and all of the name
 * is selected. [below] stands under the field, and [differs] says whether there is anything to
 * save.
 */
@Composable
internal fun ColumnScope.Rename(
    before: String,
    enabled: Boolean,
    selected: Boolean = false,
    differs: (String) -> Boolean = { true },
    below: @Composable () -> Unit = {},
    save: (String) -> Unit,
) {
    var title by
        rememberSaveable(stateSaver = nameSaver) {
            val first = before.takeIf(::fitsTitleInput).orEmpty()
            mutableStateOf(
                TextFieldValue(first, TextRange(if (selected) 0 else first.length, first.length))
            )
        }
    var oversized by rememberSaveable { mutableStateOf(!fitsTitleInput(before)) }
    val focus = remember { FocusRequester() }
    if (selected) LaunchedEffect(focus) { focus.requestFocus() }
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp)
            .padding(top = 12.dp, bottom = 20.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        OutlinedTextField(
            title,
            {
                oversized = !fitsTitleInput(it.text)
                if (!oversized) title = it
            },
            label = { Text("Title") },
            modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("session-title"),
            isError = oversized || sessionTitle(title.text) == null,
        )
        if (oversized)
            Text(
                "Enter at most 1,000 characters before trimming. The longer title was not accepted."
            )
        else if (sessionTitle(title.text) == null)
            Text(
                "Enter 1 to ${ProtocolLimits.MAX_TITLE_LENGTH} characters after trimming, without control characters or invalid Unicode."
            )
        below()
        Action(
            "Save",
            "save-title",
            enabled =
                enabled && !oversized && sessionTitle(title.text) != null && differs(title.text),
            look = Look.FILLED,
            modifier = Modifier.align(Alignment.End),
        ) {
            save(title.text)
        }
    }
}

/** Shows [place] of [session], which is open now. It gives the page to go to, if there is one. */
internal fun MachineSessions.visit(session: SessionRow, place: SessionView): String? {
    when (place) {
        SessionView.CHANGES,
        SessionView.FILES -> {
            filesShowChanges = place == SessionView.CHANGES
            return FILES
        }
        SessionView.TERMINAL -> return TERMINAL
        SessionView.BROWSER -> return BROWSER
        SessionView.LINKED -> links.openAll(session)
    }
    return null
}
