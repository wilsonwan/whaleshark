package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.COMMAND_PAGES
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FOLDER_COMMANDS
import io.github.wilsonwan.whaleshark.protocol.FolderCommand
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.protocol.TerminalRecord
import io.github.wilsonwan.whaleshark.protocol.TerminalState
import io.github.wilsonwan.whaleshark.protocol.WINDOWS_SHELL
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.terminalPalette

private const val SELECTED = 0.3f
private val pageFeatures = listOf(COMMAND_PAGES, PORT_STREAMS, SESSION_PORTS)

@Composable
internal fun TerminalRoute(
    machine: Machine,
    sessions: MachineSessions,
    id: String,
    active: Boolean,
    showBrowser: () -> Unit,
    back: () -> Unit,
) {
    val chosen = rememberLeftOff { sessions.shownTerminals[id] } as String?
    val epoch = machine.directory().cursor?.epoch
    val terminals =
        retain(sessions, id, epoch) {
            if (chosen != null) sessions.shownTerminals.putIfAbsent(id, chosen)
            sessions.drainingTerminals[id]?.reopen() ?: SessionTerminals(sessions, id)
        }
    RetainedEffect(terminals) { onRetire { terminals.leave() } }
    val connection = sessions.link.state.collectAsState().value as? Connected
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(terminals, active, lifecycle, connection) {
        fun observe() =
            terminals.observe(
                active && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED),
                connection,
            )
        val observer = LifecycleEventObserver { _, _ -> observe() }
        lifecycle.addObserver(observer)
        observe()
        onDispose {
            lifecycle.removeObserver(observer)
            terminals.observe(false, connection)
        }
    }
    val row = machine.directory().session(id)?.data as? EntityData.Session
    val project = row?.project?.let { projectOf(sessions, it) }
    val commands =
        if (connection != null && FOLDER_COMMANDS in connection.features && row?.archivedAt == null)
            project?.commands.orEmpty() +
                project
                    ?.repositoryDefaults
                    ?.commands
                    .orEmpty()
                    .filter { it.state == "approved" }
                    .map { it.command }
        else emptyList()
    val settings = sessions.serverSettings.current
    val page =
        if (
            connection != null &&
                connection.features.containsAll(pageFeatures) &&
                settings?.discoverSessionPorts != false &&
                settings?.allowPortForwardStreams != false
        )
            terminals.shown?.record?.page(commands)
        else null
    LaunchedEffect(terminals, page, active, connection, lifecycle) {
        if (active && page != null && connection != null)
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                terminals.await(connection, page)
            }
    }
    var requested by remember(terminals.shown, connection) { mutableStateOf<PageRequest?>(null) }
    val receive by
        rememberUpdatedState<(String) -> Unit> { url ->
            if (
                active &&
                    connection != null &&
                    lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
            ) {
                val address = requestedAddress(url)
                val problem =
                    when (address) {
                        is WebAddress.Here -> {
                            val browser = sessions.browser(id)
                            when {
                                settings?.allowPortForwardStreams == false ->
                                    "Port forwarding is off."
                                browser.tooOld(connection) ->
                                    "Update the server to forward this page."
                                browser.needs != null -> browser.needs
                                row?.archivedAt != null ->
                                    "Unarchive this session to open the page."
                                else -> {
                                    browser.open(address, url)
                                    if (browser.notice == null) showBrowser()
                                    browser.notice
                                }
                            }
                        }
                        WebAddress.Encrypted -> ENCRYPTED_PAGE
                        WebAddress.Unreadable -> "This phone cannot display that address."
                        is WebAddress.Web -> "This website opens in your own browser."
                    }
                requested = problem?.let { PageRequest(url, it, address is WebAddress.Web) }
            }
        }
    DisposableEffect(terminals, active, connection) {
        if (active) terminals.openPage = { receive(it) }
        onDispose { terminals.openPage = null }
    }
    requested?.let { RequestedPage(it) { requested = null } }
    val composer = sessions.composer?.takeIf { it.id == id && row?.archivedAt == null }
    TerminalScreen(
        terminals,
        sessions.name.takeIf { connection == null },
        listOfNotNull(project?.name, sessions.name).joinToString(" · "),
        commands,
        page,
        composer?.let {
            { excerpt ->
                it.ask(excerpt)
                back()
            }
        },
        connection != null && PORT_STREAMS in connection.features,
        { address ->
            val browser = sessions.browser(id)
            if (browser.needs == null) browser.go(address)
            showBrowser()
        },
        back,
    )
}

/**
 * [awayFrom] names the computer while there is no connection to it. [page] belongs to the command
 * of the shown terminal. With [ask] the lines of a terminal can go beside the message of the
 * session.
 */
@Composable
internal fun TerminalScreen(
    terminals: SessionTerminals,
    awayFrom: String?,
    place: String,
    commands: List<FolderCommand>,
    page: CommandPage?,
    ask: ((Excerpt) -> Unit)?,
    canForward: Boolean,
    browse: (String) -> Unit,
    back: () -> Unit,
) {
    val shown = terminals.shown
    val context = LocalContext.current
    var keyboard by remember(shown) { mutableStateOf(false) }
    var link by remember(shown, canForward) { mutableStateOf<TerminalAddress?>(null) }
    var choosing by remember(shown) { mutableStateOf(false) }
    val runs = shown?.typing == true
    val typing = runs && shown.ready
    if (choosing && shown != null) {
        TerminalLines({ terminals.read(shown.record) }, awayFrom, { choosing = false }) { text ->
            choosing = false
            if (text.isNotEmpty())
                ask?.invoke(Excerpt(ExcerptKind.TERMINAL, shown.record.name, text))
        }
        return
    }
    val look = terminalLook()
    val multiple = terminals.records.size > 1
    var inlineTabs by remember(multiple, runs) { mutableStateOf(false) }
    Page(
        "Terminal",
        back,
        Modifier.testTag("terminals"),
        menu =
            terminalMenu(
                terminals,
                commands,
                awayFrom == null,
                { choosing = true }.takeIf { ask != null && terminals.readable },
            ) {
                keyboard = true
            },
        actions =
            if (inlineTabs)
                listOf(
                    HeaderAction("tabs") { TerminalTabs(terminals, shown?.record, inline = true) }
                )
            else emptyList(),
        detail = {
            TerminalPlace(listOfNotNull(shown?.record?.activity, place).joinToString(" · "))
        },
        bottom =
            if (runs)
                ({ room ->
                    val header = if (LocalGround.current == Ground.SHEET) 0.dp else headerHeight
                    val viewport = touchTarget + 12.dp
                    val available = room - header - viewport
                    val tabs = if (multiple) touchTarget + 6.dp else 0.dp
                    val compact = multiple && available < tabs + touchTarget + 8.dp
                    SideEffect { inlineTabs = compact }
                    TerminalKeyRow(shown, if (compact) available else available - tabs)
                })
            else null,
    ) {
        if (multiple && !inlineTabs) TerminalTabs(terminals, shown?.record)
        Notes(terminals, awayFrom)
        if (page != null && WindowInsets.ime.getBottom(LocalDensity.current) == 0) {
            val address = page.address
            val name = address.origin.authority
            SlimLine(
                if (terminals.answered == page) "$name is ready." else "Waiting for $name.",
                "Open page",
                "terminal-page",
                announced = true,
            ) {
                browse(address.url)
            }
        }
        when {
            shown == null -> NoTerminal(terminals, awayFrom == null)
            shown.record.state == TerminalState.LOST ->
                Quiet(
                    LineIcons.terminal,
                    "This terminal was lost when the terminal host stopped.",
                    Modifier.weight(1f),
                )
            else ->
                key(shown) {
                    Box(
                        Modifier.weight(1f)
                            .fillMaxWidth()
                            .background(look.ground)
                            .padding(start = 16.dp, top = 12.dp, end = 16.dp)
                            .onSizeChanged { shown.roomChanged() }
                    ) {
                        shown.drawing.Show(
                            look,
                            shown.kept,
                            typing = typing,
                            keyboard = keyboard && typing,
                            TerminalActs(
                                tapped = {
                                    keyboard = true
                                    shown.take()
                                },
                                keyboardShown = { if (!it && typing) keyboard = false },
                                paste = { shown.paste(context.copiedText()) },
                                openLink = { link = terminalAddress(it, canForward) },
                            ),
                            Modifier.fillMaxSize().testTag("terminal-screen"),
                        )
                    }
                }
        }
    }
    link?.let { address ->
        val open = if (address.inSession) ({ browse(address.url) }) else null
        LinkDialog(address.url, open) { link = null }
    }
    shown?.pasting?.let { text ->
        PasteDialog(text, typing, { shown.paste(text, sure = true) }) { shown.pasting = null }
    }
    terminals.closing?.let { record ->
        CloseDialog(record, { terminals.close(record, sure = true) }) { terminals.closing = null }
    }
}

private data class PageRequest(val url: String, val reason: String, val external: Boolean)

@Composable
private fun RequestedPage(request: PageRequest, dismiss: () -> Unit) {
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Page requested by terminal") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(request.reason)
                Revealed(request.url)
            }
        },
        confirmButton = {
            Column(horizontalAlignment = Alignment.End) {
                if (request.external)
                    Action("Open in browser", "terminal-open-site") {
                        if (context.openPage(request.url)) dismiss()
                    }
                Action("Copy address", "terminal-copy-address") {
                    if (context.copyText(request.url)) dismiss()
                }
            }
        },
        dismissButton = { Action("Cancel", "terminal-dismiss-page", onClick = dismiss) },
    )
}

private fun Context.copiedText() =
    getSystemService(ClipboardManager::class.java)
        .primaryClip
        ?.takeIf { it.itemCount > 0 }
        ?.getItemAt(0)
        ?.coerceToText(this)
        ?.toString()
        .orEmpty()

@Composable
private fun terminalMenu(
    terminals: SessionTerminals,
    commands: List<FolderCommand>,
    online: Boolean,
    chooseLines: (() -> Unit)?,
    type: () -> Unit,
): List<MenuEntry> {
    val start =
        MenuEntry(
            "New terminal",
            LineIcons.plus,
            enabled = terminals.listed && !terminals.starting,
            tag = "terminal-new",
            act = { terminals.start() },
        )
    val saved = commands.map { command ->
        MenuEntry(
            command.name.marked(),
            LineIcons.terminal,
            enabled = terminals.listed && !terminals.starting,
        ) {
            terminals.start(command)
        }
    }
    val shown = terminals.shown ?: return listOf(start) + saved
    val context = LocalContext.current
    val reading = LocalReading.current
    val sizes = TextSize.entries
    fun size(label: String, tag: String, larger: Boolean) =
        sizes.getOrNull(reading.code.ordinal + if (larger) 1 else -1).let { next ->
            MenuEntry(
                label,
                if (larger) LineIcons.aArrowUp else LineIcons.aArrowDown,
                divided = larger,
                enabled = next != null,
                tag = tag,
            ) {
                next?.let(reading::code)
            }
        }
    val typing = shown.typing && shown.ready
    return listOfNotNull(
        chooseLines?.let {
            MenuEntry(
                "Ask about lines",
                LineIcons.messageCircleQuestionMark,
                enabled = online && shown.record.state != TerminalState.LOST,
                tag = "terminal-ask",
                act = it,
            )
        },
        start,
        *saved.toTypedArray(),
        MenuEntry(
            "Show keyboard",
            LineIcons.keyboard,
            enabled = typing,
            tag = "terminal-keyboard",
            act = type,
        ),
        MenuEntry(
            "Paste",
            LineIcons.clipboardPaste,
            enabled = typing,
            tag = "terminal-paste",
        ) {
            shown.paste(context.copiedText())
        },
        size("Larger text", "terminal-larger", larger = true),
        size("Smaller text", "terminal-smaller", larger = false),
        MenuEntry(
            "Close terminal",
            LineIcons.x,
            divided = true,
            enabled = online,
            alert = true,
            tag = "terminal-close",
        ) {
            terminals.close(shown.record)
        },
    )
}

@Composable
private fun TerminalPlace(place: String) =
    Text(
        fileLabel(place),
        Modifier.testTag("terminal-place"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodySmall,
    )

@Composable
private fun TerminalTabs(
    terminals: SessionTerminals,
    shown: TerminalRecord?,
    inline: Boolean = false,
) =
    Row(
        (if (inline) Modifier.fillMaxWidth(0.5f) else Modifier)
            .horizontalScroll(rememberScrollState())
            .padding(start = 12.dp, top = if (inline) 0.dp else 6.dp, end = 12.dp),
        Arrangement.spacedBy(6.dp),
    ) {
        for (record in terminals.records) key(record.id) {
            val name = record.name.marked()
            val ended = if (record.state == TerminalState.RUNNING) null else "Ended"
            Chip(
                listOfNotNull(name, ended).joinToString(" · "),
                "terminal-${record.id}",
                label =
                    listOfNotNull(name, "agent".takeIf { record.byAgent }, record.end)
                        .joinToString(", "),
                icon =
                    if (record.byAgent)
                        ({
                            Icon(LineIcons.bot, contentDescription = null, Modifier.size(16.dp))
                        })
                    else null,
                selected = record.id == shown?.id,
            ) {
                terminals.select(record)
            }
        }
    }

/** What the person has to know of the terminal, above its screen. */
@Composable
private fun Notes(terminals: SessionTerminals, awayFrom: String?) {
    val shown = terminals.shown
    if (WINDOWS_SHELL in terminals.machine.connection?.features.orEmpty())
        shown?.record?.shellWarning?.let { Note(it.marked()) }
    val end = shown?.record?.takeIf { it.state == TerminalState.EXITED }?.end
    if (end != null) Note("Process $end")
    if (awayFrom != null)
        Note(
            "Not connected to ${awayFrom.marked()}." +
                if (shown == null) "" else " The terminal goes on when the connection is back."
        )
    if (awayFrom != null) return
    if (shown?.typing == true && !shown.ready && shown.failure == null && terminals.failure == null)
        Note("Typing paused.")
    terminals.notice?.let { Note(it.marked(), problem = true) }
    if (shown != null)
        terminals.failure?.let {
            if (terminals.tooOld) {
                Note(it)
                UpdateHere(terminals.machine, Modifier.padding(horizontal = 16.dp))
            } else
                SlimLine(it.marked(), "Try again", "terminal-start-again", announced = true) {
                    terminals.retry()
                }
        }
    shown?.failure?.let {
        SlimLine(
            it.marked(),
            "Try again",
            "terminal-again",
            announced = true,
            onClick = shown::retry,
        )
    }
}

@Composable
private fun Note(text: String, problem: Boolean = false) =
    Text(
        text,
        Modifier.padding(start = 16.dp, top = 8.dp, end = 16.dp)
            .testTag(if (problem) "terminal-problem" else "terminal-note")
            .semantics { liveRegion = LiveRegionMode.Polite },
        color =
            if (problem) MaterialTheme.colorScheme.error
            else MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun ColumnScope.NoTerminal(terminals: SessionTerminals, online: Boolean) {
    val failure = terminals.failure
    val text =
        when {
            !online -> return
            failure != null -> failure.marked()
            terminals.starting -> "Starting terminal…"
            !terminals.listed -> "Listing terminals…"
            else -> "No terminal is open."
        }
    Column(
        Modifier.weight(1f).fillMaxWidth(),
        Arrangement.Center,
        Alignment.CenterHorizontally,
    ) {
        Quiet(LineIcons.terminal, text)
        if (failure != null && !terminals.tooOld)
            Action("Try again", "terminal-start-again") {
                terminals.retry()
            }
        else if (failure != null)
            UpdateHere(
                terminals.machine,
                Modifier.padding(horizontal = 32.dp),
                Alignment.CenterHorizontally,
            )
        else if (terminals.listed && !terminals.starting)
            Action("New terminal", "terminal-first", onClick = { terminals.start() })
    }
}

@Composable
private fun PasteDialog(text: String, enabled: Boolean, paste: () -> Unit, dismiss: () -> Unit) {
    val lines = text.trimEnd('\r', '\n').lines().size
    AlertDialog(
        onDismissRequest = dismiss,
        modifier = Modifier.testTag("terminal-paste-dialog"),
        title = { Text(if (lines == 1) "Paste and run this line?" else "Paste $lines lines?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (lines > 1) Text("The terminal may run each line at once.")
                Text(
                    remember(text) {
                        text.lines().joinToString("\n") { it.marked() }.take(SHOWN_PASTE)
                    },
                    Modifier.heightIn(max = 200.dp).verticalScroll(rememberScrollState()),
                    style = codeStyle(),
                )
            }
        },
        confirmButton = {
            Action(
                "Paste",
                "terminal-paste-confirm",
                enabled = enabled,
                look = Look.FILLED,
                onClick = paste,
            )
        },
        dismissButton = { Action("Cancel", "terminal-paste-cancel", onClick = dismiss) },
    )
}

private const val SHOWN_PASTE = 4000

@Composable
private fun CloseDialog(record: TerminalRecord, close: () -> Unit, dismiss: () -> Unit) =
    AlertDialog(
        onDismissRequest = dismiss,
        modifier = Modifier.testTag("terminal-close-dialog"),
        title = { Text("Close ${record.name.marked()}?") },
        text = { Text("Its shell and anything running in it will be stopped.") },
        confirmButton = {
            Action("Close", "terminal-close-confirm", look = Look.DANGER, onClick = close)
        },
        dismissButton = { Action("Cancel", "terminal-close-cancel", onClick = dismiss) },
    )

/** The app's own colours for the ones that programs name, so that each reads on the ground. */
@Composable
internal fun terminalLook(): TerminalLook {
    val colors = LocalWhalesharkColors.current
    val ground = LocalLookColors.current.page
    val reading = LocalReading.current
    val textSize = codeStyle().fontSize
    return remember(colors, ground, reading.font, textSize) {
        TerminalLook(
            reading.font.typeface,
            textSize,
            ground,
            colors.plain[ColorTokens.textPrimary],
            colors.plain[ColorTokens.accent].copy(alpha = SELECTED).compositeOver(ground),
            colors.terminalPalette(ground),
        )
    }
}
