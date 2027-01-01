package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.TERMINAL_READ
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_CACHE_CLEANUP
import io.github.wilsonwan.whaleshark.protocol.WORKTREE_SETUP
import io.github.wilsonwan.whaleshark.protocol.WorktreeDetails
import io.github.wilsonwan.whaleshark.protocol.WorktreeSetup
import io.github.wilsonwan.whaleshark.protocol.WorktreeSetupState
import io.github.wilsonwan.whaleshark.protocol.WorktreeSetupStep
import io.github.wilsonwan.whaleshark.protocol.WorktreeState
import io.github.wilsonwan.whaleshark.protocol.WorktreeStepKind
import io.github.wilsonwan.whaleshark.protocol.WorktreeStepState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val REFRESH_MS = 800L
private const val RETRY_REFRESH_MS = 3000L

private fun setupTime(ms: Long) =
    if (ms < 1000) "${ms.coerceAtLeast(0)}ms" else "${ms / 1000}.${ms % 1000 / 100}s"

private val WorktreeSetup.agent
    get() = steps.firstOrNull { it.kind == WorktreeStepKind.AGENT }?.state

private val WorktreeSetup.waiting
    get() = agent == WorktreeStepState.PENDING || agent == WorktreeStepState.RUNNING

private val WorktreeSetup.heading
    get() =
        when (state) {
            WorktreeSetupState.RUNNING -> "Preparing worktree"
            WorktreeSetupState.SUCCEEDED ->
                if (waiting) "Starting agent"
                else if (agent == WorktreeStepState.FAILED || agent == WorktreeStepState.CANCELLED)
                    "Setup complete. Agent did not start."
                else null
            WorktreeSetupState.FAILED -> "Worktree setup failed"
            WorktreeSetupState.CANCELLED -> "Worktree setup cancelled"
            WorktreeSetupState.SKIPPED -> "Worktree setup skipped"
        }

@Composable
internal fun CacheCleanupNotice(text: String, cleanup: String) {
    var expanded by rememberSaveable(cleanup) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        TextButton(
            onClick = { expanded = !expanded },
            modifier = Modifier.testTag("cache-cleanup"),
        ) {
            Icon(
                if (expanded) LineIcons.chevronDown else LineIcons.chevronRight,
                if (expanded) "Collapse" else "Details",
            )
            Text(
                text.substringBefore('\n').marked(),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (!expanded) return@Column
        SelectionContainer { Text(text.substringAfter('\n', "").marked()) }
        val desk = LocalCardDesk.current ?: return@Column
        val connection = desk.machine.link.state.collectAsState().value as? Connected
        val directory by desk.machine.link.directory.snapshot.collectAsState()
        val session = directory.session(desk.session)?.data as? EntityData.Session
        val tree = session?.worktree
        if (
            connection == null ||
                WORKTREE_CACHE_CLEANUP !in connection.features ||
                WORKTREE_SETUP !in connection.features ||
                session == null ||
                tree != WorktreeState.READY ||
                session.archivedAt != null
        ) {
            Caption(
                "Open the active worktree to run setup, or reinstall packages and rebuild manually."
            )
            return@Column
        }
        key(desk, connection, cleanup) {
            SetupAttempt(desk, connection, session.project, tree, session.workingSince, cleanup)
        }
    }
}

@Composable
internal fun WorktreeSetupCard(worktree: WorktreeState, workingSince: Long?, project: String) {
    val desk = LocalCardDesk.current ?: return
    val connection = desk.machine.link.state.collectAsState().value as? Connected ?: return
    if (WORKTREE_SETUP !in connection.features) return
    key(desk, connection) {
        SetupAttempt(desk, connection, project, worktree, workingSince)
    }
}

@Composable
private fun SetupAttempt(
    desk: CardDesk,
    connection: Connected,
    project: String,
    worktree: WorktreeState,
    workingSince: Long?,
    cleanup: String? = null,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    var latest by remember { mutableStateOf<WorktreeSetup?>(null) }
    var pending by remember { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(0L) }
    var busy by remember { mutableStateOf(false) }
    var revision by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }
    var readError by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf(false) }
    val actions = desk.machine.actions
    fun follows(setup: WorktreeSetup) =
        setup.cacheCleanup == cleanup || cleanup == null && setup.fromStart
    fun show(next: WorktreeSetup?) {
        if (next?.attempt != latest?.attempt) error = null
        readError = null
        latest = next
        now = System.currentTimeMillis() + connection.clockAhead
    }
    LaunchedEffect(lifecycle, worktree, workingSince, revision) {
        if (busy) return@LaunchedEffect
        val requested = revision
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                val read = actions.worktreeSetup(connection, desk.session)
                if (revision != requested) break
                if (read is Failure) {
                    readError = read.displayMessage()
                    delay(RETRY_REFRESH_MS)
                    continue
                }
                val snapshot = (read as Success).value
                val setup = snapshot.setup
                pending = cleanup != null && snapshot.pendingCleanup == cleanup
                show(setup)
                if (pending) {
                    delay(RETRY_REFRESH_MS)
                    continue
                }
                if (setup == null || !follows(setup)) break
                when {
                    setup.state == WorktreeSetupState.RUNNING || setup.waiting -> delay(REFRESH_MS)
                    setup.state == WorktreeSetupState.FAILED ||
                        setup.state == WorktreeSetupState.CANCELLED -> delay(RETRY_REFRESH_MS)
                    else -> break
                }
            }
        }
    }
    val directory by desk.machine.link.directory.snapshot.collectAsState()
    val folder = directory.project(project)
    if (cleanup != null && pending) {
        if (folder?.commands.orEmpty().any { it.setup }) {
            Button(
                enabled = !busy,
                modifier = Modifier.testTag("setup-after-cleanup"),
                onClick = {
                    if (!busy) {
                        busy = true
                        revision++
                        error = null
                        scope.launch {
                            val result =
                                actions.setupAfterCleanup(connection, desk.session, cleanup)
                            if (desk.machine.connection !== connection) return@launch
                            when (result) {
                                is Success -> {
                                    pending = false
                                    show(result.value.setup)
                                }
                                is Failure -> error = result.displayMessage()
                            }
                            busy = false
                            revision++
                        }
                    }
                },
            ) {
                Text("Run setup again")
            }
        } else Caption("Choose a setup command in the folder’s commands or rebuild manually.")
        (error ?: readError)?.let { Caption(it) }
        return
    }
    if (cleanup != null && latest == null) readError?.let { Caption(it) }
    val setup = latest ?: return
    if (!follows(setup)) return
    val heading = setup.heading ?: if (editing) "Worktree setup complete" else return
    var details by remember(setup.attempt) { mutableStateOf(false) }
    val running = setup.state == WorktreeSetupState.RUNNING
    val failed = setup.state == WorktreeSetupState.FAILED
    val retryable = failed || setup.state == WorktreeSetupState.CANCELLED
    val held =
        setup.waitForSetup && setup.agent == WorktreeStepState.PENDING && (running || retryable)
    val enabled = !busy && !desk.machine.projects.busy(project)
    fun change() {
        if (busy || latest?.attempt != setup.attempt) return
        busy = true
        revision++
        error = null
        scope.launch {
            val result =
                if (running) actions.cancelWorktreeSetup(connection, desk.session, setup.attempt)
                else actions.retryWorktreeSetup(connection, desk.session, setup.attempt)
            if (desk.machine.connection !== connection) return@launch
            if (latest?.attempt == setup.attempt)
                when (result) {
                    is Success -> show(result.value.setup)
                    is Failure -> error = result.displayMessage()
                }
            busy = false
            revision++
        }
    }
    val colors = MaterialTheme.colorScheme
    val terminal = setup.terminal
    val end =
        if (setup.state == WorktreeSetupState.SUCCEEDED && setup.waiting) now
        else setup.ended ?: now
    Surface(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("worktree-setup"),
        shape = MaterialTheme.shapes.medium,
        color = colors.surfaceContainerLow,
        border = BorderStroke(1.dp, if (failed) colors.error else colors.outlineVariant),
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    heading,
                    Modifier.weight(1f),
                    color = if (failed) colors.error else colors.onSurface,
                    style = MaterialTheme.typography.titleSmall,
                )
                Text(
                    setupTime(end - setup.started),
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            if (!running && setup.state != WorktreeSetupState.SUCCEEDED) {
                val available =
                    if (worktree == WorktreeState.READY) "The worktree is available. " else ""
                val problem =
                    if (setup.state == WorktreeSetupState.CANCELLED)
                        "Setup was stopped. A service the command deliberately moved to the background may still be running. Check for it before retrying."
                    else setup.reason ?: setup.exitCode?.let { "The command exited with code $it." }
                Text(
                    available + problem.orEmpty().marked(),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            if (held)
                Caption(
                    if (running) "The agent is waiting for setup."
                    else "The agent has not started. Retry setup to send your first message."
                )
            else if (
                setup.cacheCleanup == null &&
                    (running || retryable) &&
                    (setup.agent == WorktreeStepState.SUCCEEDED ||
                        setup.agent == WorktreeStepState.SKIPPED)
            )
                Caption("The agent has already started.")
            if (running || held || setup.state == WorktreeSetupState.SUCCEEDED || details) {
                for (step in setup.steps) {
                    SetupRow(step, setup.command.name)
                    if (step.kind == WorktreeStepKind.SETUP) {
                        if (
                            terminal != null &&
                                TERMINAL_READ in connection.features &&
                                (running || details)
                        )
                            key(setup.attempt, terminal) {
                                SetupOutput(desk, connection, terminal, running)
                            }
                    } else if (details) {
                        step.reason?.let {
                            Text(
                                it.marked(),
                                Modifier.padding(start = 22.dp),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
            if (details) SetupDetails(desk, connection, setup.command.line)
            FlowRow {
                TextButton(
                    onClick = { details = !details },
                    modifier = Modifier.testTag("setup-details"),
                ) {
                    Text(if (details) "Hide details" else "Details")
                }
                val open = desk.openPage
                if (terminal != null && open != null)
                    TextButton(
                        onClick = {
                            desk.machine.shownTerminals[desk.session] = terminal
                            open(TERMINAL)
                        },
                        modifier = Modifier.testTag("setup-terminal"),
                    ) {
                        Text("Open terminal")
                    }
                if ((retryable || editing) && folder != null)
                    TextButton(
                        onClick = { editing = !editing },
                        enabled = enabled,
                        modifier = Modifier.testTag("setup-edit"),
                    ) {
                        Text(if (editing) "Done editing" else "Edit commands")
                    }
                if (running || retryable)
                    TextButton(
                        onClick = ::change,
                        enabled = enabled && !editing,
                        modifier = Modifier.testTag(if (running) "setup-cancel" else "setup-retry"),
                    ) {
                        Text(if (running) "Cancel setup" else "Retry")
                    }
            }
            (error ?: readError)?.let { MessageLine(it.marked()) }
            if (editing && folder != null)
                FolderCommands(
                    desk.machine,
                    connection,
                    project,
                    folder.commands.orEmpty(),
                    repository = folder.repositoryDefaults,
                ) {
                    editing = false
                    error = null
                }
        }
    }
}

@Composable
private fun SetupRow(step: WorktreeSetupStep, name: String) {
    val colors = MaterialTheme.colorScheme
    val label =
        when (step.kind) {
            WorktreeStepKind.FETCH -> "Fetch base"
            WorktreeStepKind.CHECKOUT -> "Check out branch"
            WorktreeStepKind.COPY -> "Copy configured files"
            WorktreeStepKind.SUBMODULES -> "Set up submodules"
            WorktreeStepKind.SETUP -> "Run ${name.marked()}"
            WorktreeStepKind.AGENT -> "Start agent"
        }
    Row(
        Modifier.fillMaxWidth(),
        Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val icon =
            Modifier.size(14.dp).semantics { contentDescription = step.state.name.lowercase() }
        when (step.state) {
            WorktreeStepState.RUNNING -> CircularProgressIndicator(icon, strokeWidth = 2.dp)
            WorktreeStepState.PENDING -> Box(icon.border(1.dp, colors.outline, CircleShape))
            WorktreeStepState.SUCCEEDED -> Icon(LineIcons.check, null, icon, tint = colors.primary)
            WorktreeStepState.SKIPPED ->
                Box(icon.padding(vertical = 6.dp).background(colors.outline))
            WorktreeStepState.FAILED -> Icon(LineIcons.circleAlert, null, icon, tint = colors.error)
            WorktreeStepState.CANCELLED -> Icon(LineIcons.x, null, icon)
        }
        Text(
            label,
            Modifier.weight(1f),
            style = MaterialTheme.typography.bodySmall,
            color =
                if (step.state == WorktreeStepState.SKIPPED) colors.onSurfaceVariant
                else colors.onSurface,
        )
        Text(
            step.elapsedMs?.let(::setupTime) ?: "—",
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.labelSmall,
        )
    }
}

@Composable
private fun SetupOutput(desk: CardDesk, connection: Connected, terminal: String, live: Boolean) {
    var output by remember { mutableStateOf("Waiting for output…") }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(desk, connection, terminal, live, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            do {
                output =
                    when (
                        val read =
                            desk.machine.actions.terminals.read(connection, desk.session, terminal)
                    ) {
                        is Success ->
                            read.value.lines
                                .dropLastWhile { it.isBlank() }
                                .takeLast(if (live) 4 else 16)
                                .joinToString("\n") { it.marked() }
                                .ifEmpty { if (live) "Waiting for output…" else "No output." }
                        is Failure -> read.displayMessage().marked()
                    }
                if (live) delay(REFRESH_MS)
            } while (live)
        }
    }
    Text(
        output,
        Modifier.fillMaxWidth()
            .heightIn(max = if (live) 112.dp else 220.dp)
            .background(
                MaterialTheme.colorScheme.surfaceContainerHighest,
                MaterialTheme.shapes.small,
            )
            .padding(8.dp)
            .verticalScroll(rememberScrollState())
            .horizontalScroll(rememberScrollState())
            .testTag("setup-output"),
        fontFamily = FontFamily.Monospace,
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
private fun SetupDetails(desk: CardDesk, connection: Connected, line: String) {
    var result by
        remember(desk, connection) { mutableStateOf<SessionResult<WorktreeDetails>?>(null) }
    LaunchedEffect(desk, connection) {
        result = desk.machine.actions.worktreeDetails(connection, desk.session)
    }
    HorizontalDivider()
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            when (val read = result) {
                is Success -> {
                    val details = read.value
                    val base =
                        when (val given = details.base) {
                            Base.Current -> "Current"
                            is Base.Local -> given.branch
                            is Base.Remote -> "${given.remote}/${given.branch}"
                        }
                    SetupField("Branch", details.branch)
                    SetupField("Base", "$base · ${details.commit.take(10)}")
                    SetupField("Working folder", details.sessionFolder)
                }
                is Failure -> Text(read.displayMessage().marked())
                null -> Unit
            }
            SetupField("Command", line)
        }
    }
}

@Composable
private fun SetupField(label: String, value: String) {
    Text(
        label,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.labelSmall,
    )
    Text(
        value.marked(),
        fontFamily = FontFamily.Monospace,
        style = MaterialTheme.typography.bodySmall,
    )
}
