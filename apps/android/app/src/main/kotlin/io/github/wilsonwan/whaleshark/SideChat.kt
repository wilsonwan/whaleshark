package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_LIST
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlin.math.roundToInt

private const val DIM = 0.55f
private const val HALF = 0.5f
private val leastHalf = 340.dp
private val widest = 640.dp
private const val PURPOSE =
    "Ask about this session while the agent goes on. It never sees what you ask here."
private const val COSTS_MORE =
    "The first answer reads this long conversation again, so it costs more."

/** What an open conversation can do with its side chat. Null where its agent cannot have one. */
internal class SideChatEntry(
    val sheet: SideChatSheet,
    val book: SideChatBook?,
    val ask: (String) -> Unit,
)

internal val LocalSideChat = staticCompositionLocalOf<SideChatEntry?> { null }

/** Holds the page of a session, and over the window the sheet with its side chat. */
@Composable
internal fun WithSideChat(
    session: String,
    row: SessionRow?,
    sessions: MachineSessions?,
    connected: Boolean,
    page: @Composable () -> Unit,
) {
    if (sessions == null) return page()
    val link =
        sessions.link.state.collectAsState().value.takeIf {
            it !is MachineState.Connected || connected
        }
    val connection = link as? MachineState.Connected
    val agent = connection?.let { row?.session?.run { sessions.agents.agent(it, agent) } }
    val offers = row != null && connection?.offersSideChat(row.session, agent) == true
    val sheet = rememberSheet(session)
    val ends = row?.session?.archivedAt != null || agent != null && !offers
    LaunchedEffect(ends) { if (ends) sheet.close() }
    val state = sessions.sideChat(session)
    var multiple by remember(sessions, session) { mutableStateOf(false) }
    LaunchedEffect(connection) {
        if (connection != null) multiple = SIDE_CHAT_LIST in connection.features
    }
    val book =
        if (connection?.let { SIDE_CHAT_LIST in it.features } ?: multiple)
            sessions.chatBook(session)
        else null
    if (book != null && connection != null && offers) {
        DisposableEffect(book, connection) {
            val following = book.follow(connection)
            onDispose { following.cancel() }
        }
    }
    LaunchedEffect(state, state.showRequested, offers) {
        if (state.showRequested && offers) {
            state.showRequested = false
            sheet.show()
        }
    }
    val speaker = row?.agentName(sessions.agents).orEmpty()
    val entry =
        remember(sheet, state, offers, speaker, book) {
            if (!offers) null
            else
                SideChatEntry(sheet, book) {
                    sessions.askAside(session, Excerpt(ExcerptKind.QUOTE, speaker, it))
                }
        }
    CompositionLocalProvider(LocalSideChat provides entry) {
        UnderSheet(sheet, state, book, link, speaker, page)
    }
}

/** The sheet of a [session], open as it was when Android ended the app with it on the screen. */
@Composable
private fun rememberSheet(session: String): SideChatSheet {
    var note by windowNote()
    val sheet =
        rememberSaveable(saver = SideChatSheet.saver) {
            val stop = note?.takeIf { it.startsWith("$session ") }?.substringAfterLast(' ')
            SideChatSheet(SheetStop.entries.find { it.name == stop } ?: SheetStop.CLOSED)
        }
    DisposableEffect(sheet, sheet.stop) {
        val own = if (sheet.open) "$session ${sheet.stop.name}" else null
        note = own
        onDispose { if (note == own) note = null }
    }
    return sheet
}

@Composable
private fun UnderSheet(
    sheet: SideChatSheet,
    state: SideChatState,
    book: SideChatBook?,
    link: MachineState?,
    agent: String,
    page: @Composable () -> Unit,
) {
    val connection = link as? MachineState.Connected
    val focus = LocalFocusManager.current
    val haptic = LocalHapticFeedback.current
    LaunchedEffect(sheet, sheet.moves, sheet.held) { sheet.settle() }
    LaunchedEffect(sheet.ready, sheet.held) {
        if (sheet.ready && sheet.held)
            haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
    }
    if (sheet.open) {
        LaunchedEffect(state) { if (!state.wantsFocus) focus.clearFocus() }
        LaunchedEffect(state, book, connection) {
            if (book == null) state.show(connection)
            else if (connection != null) book.show(connection)
        }
        DisposableEffect(state, book) {
            onDispose { if (book == null) state.hide() else book.hide() }
        }
    }
    val window = LocalWindowInfo.current
    val keyboard = WindowInsets.ime
    val bar = WindowInsets.statusBars
    Box(
        Modifier.fillMaxSize().layout { measurable, constraints ->
            val height = window.containerSize.height
            val full = height - bar.getTop(this) - 16.dp.toPx()
            val half = maxOf(height * HALF, leastHalf.toPx()) + keyboard.getBottom(this)
            sheet.measure(minOf(half, full - 1f), full, this)
            val placed = measurable.measure(constraints)
            layout(placed.width, placed.height) { placed.place(0, 0) }
        }
    ) {
        page()
    }
    if (sheet.visible)
        OverWindow(alone = sheet.open) {
            Sheet(sheet, book?.current ?: state, book, link, agent, window.containerDpSize.height)
            BackHandler(sheet.open) { if (book?.back() != true) sheet.close() }
        }
}

@Composable
private fun Sheet(
    sheet: SideChatSheet,
    state: SideChatState,
    book: SideChatBook?,
    link: MachineState?,
    agent: String,
    room: Dp,
) {
    val catches =
        if (sheet.open) Modifier.pointerInput(sheet) { detectTapGestures { sheet.close() } }
        else Modifier
    Box(Modifier.fillMaxSize(), Alignment.BottomCenter) {
        Box(
            Modifier.fillMaxSize()
                .graphicsLayer { alpha = DIM * sheet.position.coerceAtMost(1f) }
                .background(MaterialTheme.colorScheme.scrim)
                .then(catches)
        )
        Surface(
            Modifier.widthIn(max = widest)
                .fillMaxWidth()
                .standsAt(sheet)
                .testTag("side-chat")
                .pointerInput(Unit) { detectTapGestures {} }
                .semantics {
                    paneTitle = book?.title ?: "Side chat"
                    isTraversalGroup = true
                    dismiss {
                        sheet.close()
                        true
                    }
                }
                .sheet(),
            color = Color.Transparent,
        ) {
            OnSheet {
                Column(
                    Modifier.fillMaxSize()
                        .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
                ) {
                    val connected = link is MachineState.Connected
                    Top(sheet, state, book, connected)
                    book?.failure?.let { MessageLine(it) }
                    if (sheet.open) {
                        if (book != null && book.listing) ChatRows(book, connected)
                        else if (book == null || book.current != null)
                            key(state) { Body(sheet, state, book, link, agent, room) }
                    }
                }
            }
        }
    }
}

/** Gives the sheet its height, and lets it come up from below until it is half high. */
private fun Modifier.standsAt(sheet: SideChatSheet) = layout { measurable, constraints ->
    val height = sheet.height(sheet.position)
    val laidOut = maxOf(height, sheet.half).roundToInt()
    val placed = measurable.measure(constraints.copy(minHeight = laidOut, maxHeight = laidOut))
    val shown = height.roundToInt().coerceAtMost(laidOut)
    layout(placed.width, shown) { placed.place(0, 0) }
}

@Composable
private fun Top(
    sheet: SideChatSheet,
    state: SideChatState,
    book: SideChatBook?,
    connected: Boolean,
) {
    Column(
        Modifier.fillMaxWidth()
            .draggable(
                rememberDraggableState { sheet.drag(it) },
                Orientation.Vertical,
                onDragStopped = { sheet.release(it) },
            )
            .testTag("side-chat-top")
            .semantics {
                if (sheet.stop == SheetStop.HALF)
                    expand {
                        sheet.go(SheetStop.FULL)
                        true
                    }
                else if (sheet.stop == SheetStop.FULL)
                    collapse {
                        sheet.go(SheetStop.HALF)
                        true
                    }
            }
    ) {
        Box(
            Modifier.align(Alignment.CenterHorizontally)
                .padding(top = 10.dp)
                .size(32.dp, 4.dp)
                .background(MaterialTheme.colorScheme.outlineVariant, CircleShape)
        )
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconAction(LineIcons.x, "Close", "close-side-chat", onClick = sheet::close)
            Text(
                book?.title ?: "Side chat",
                Modifier.weight(1f).semantics { heading() },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.titleMedium,
            )
            Box(Modifier.size(touchTarget)) {
                val chat = state.chat
                if (book != null || chat != null && !chat.empty && !chat.deleted)
                    More(state, book, connected)
            }
        }
    }
}

@Composable
private fun More(state: SideChatState, book: SideChatBook?, connected: Boolean) {
    var confirming by remember(state) { mutableStateOf(false) }
    if (confirming && book != null)
        Confirm("Archive “${book.title}”?", "Archive side chat", { confirming = false }) {
            confirming = false
            state.delete()
        }
    var open by remember { mutableStateOf(false) }
    IconAction(LineIcons.ellipsisVertical, "Side chat menu", "side-chat-menu") { open = true }
    RoundMenu(open, { open = false }) {
        if (book != null)
            MenuItem("Side chats", LineIcons.listChecks, "switch-side-chat") {
                open = false
                book.list()
            }
        MenuItem("New side chat", LineIcons.plus, "new-side-chat", enabled = connected) {
            open = false
            if (book == null) state.renew() else book.choose()
        }
        if (book == null)
            MenuItem("Delete side chat", LineIcons.trash, "delete-side-chat", enabled = connected) {
                open = false
                state.delete()
            }
        else if (book.current?.chat?.let { !it.empty && !it.deleted } == true)
            MenuItem(
                "Archive side chat",
                LineIcons.archive,
                "archive-side-chat",
                enabled = connected,
            ) {
                open = false
                confirming = true
            }
    }
}

@Composable
private fun ColumnScope.ChatRows(book: SideChatBook, connected: Boolean) {
    val rows = if (book.archived) book.archives else book.chats
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp)
    ) {
        Action(
            if (book.archived) "Side chats" else "Archived side chats",
            "side-chat-archives",
            enabled = connected,
        ) {
            book.list(!book.archived)
        }
        val drafts = if (book.archived) emptyList() else book.drafts
        if (rows.isEmpty() && drafts.isEmpty())
            Words(if (book.archived) "No archived side chats" else "No side chats yet")
        for (id in drafts) {
            val preview = book.state(id).draft.message.lineSequence().firstOrNull().orEmpty()
            Action("Draft · " + preview.take(40), "draft-$id", enabled = connected) {
                book.choose(id)
            }
        }
        for (row in rows) {
            val state =
                when (row.state) {
                    "working" -> "Answering"
                    "done" -> "Finished"
                    "stopped" -> "Stopped"
                    "interrupted" -> "Interrupted"
                    else -> "Failed"
                }
            Action(
                "side-chat-${row.id}",
                connected,
                Look.OUTLINED,
                Modifier.fillMaxWidth(),
                { book.choose(row.id) },
            ) {
                Text(row.title, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(if (book.archived) "$state · Restore" else state)
            }
        }
    }
}

@Composable
private fun ColumnScope.Body(
    sheet: SideChatSheet,
    state: SideChatState,
    book: SideChatBook?,
    link: MachineState?,
    agent: String,
    room: Dp,
) {
    val connected = link is MachineState.Connected
    val chat = state.chat
    val scroll = remember(sheet) { SheetScroll(sheet) }
    Box(Modifier.weight(1f).fillMaxWidth().nestedScroll(scroll)) {
        val timeline = state.timeline
        when {
            chat?.deleted == true ->
                Middle {
                    Words(
                        if (book == null) "Side chat deleted" else "Side chat archived",
                        announced = true,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Action("Undo", "undo-side-chat", enabled = connected) {
                            state.restore(chat.id)
                        }
                        Action("New side chat", "another-side-chat", enabled = connected) {
                            if (book == null) state.renew() else book.choose()
                        }
                    }
                }
            chat == null || chat.empty || timeline == null ->
                if (chat?.empty != false)
                    Middle {
                        Words(PURPOSE)
                        if (chat?.costsMore == true) Words(COSTS_MORE)
                    }
            else ->
                CompositionLocalProvider(LocalSideChat provides null) {
                    SideConversation(
                        timeline,
                        chat.working,
                        agent,
                        link as? MachineState.Connected,
                        state,
                    )
                }
        }
    }
    if (chat?.deleted != true) Question(state, link, room)
}

@Composable
private fun Middle(content: @Composable ColumnScope.() -> Unit) =
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val height = constraints.maxHeight
        Column(
            Modifier.fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .layout { measurable, constraints ->
                    val placed = measurable.measure(constraints.copy(minHeight = height))
                    layout(placed.width, placed.height) { placed.place(0, 0) }
                }
                .padding(horizontal = 32.dp, vertical = 12.dp),
            Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
            Alignment.CenterHorizontally,
            content,
        )
    }

@Composable
private fun Words(text: String, announced: Boolean = false) =
    Text(
        text,
        Modifier.semantics { if (announced) liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun Question(state: SideChatState, link: MachineState?, room: Dp) {
    val connection = link as? MachineState.Connected
    val offline = offline(state.machine.name, link)
    val focus = remember { FocusRequester() }
    if (state.wantsFocus)
        LaunchedEffect(state) {
            focus.requestFocus()
            state.wantsFocus = false
        }
    LaunchedEffect(state, state.input.focused) { if (state.input.focused) state.freshen() }
    state.replaced?.let { before ->
        SlimLine(
            "Earlier side chat deleted",
            "Undo",
            "undo-new-side-chat",
            announced = true,
            enabled = connection != null,
        ) {
            state.restore(before)
        }
    }
    val draft = state.draft
    Notices(room) {
        DictationNotes(state)
        offline?.let { OfflineLine(it) }
        draft.warning("Messages", ProtocolLimits.MAX_MESSAGE_LENGTH)?.let { MessageLine(it) }
        if (draft.overfull)
            MessageLine("This is too long with the words you added. Remove some of them.")
        state.failure?.let { MessageLine(it) }
    }
    val listening = state.dictating
    val end =
        if (state.working)
            EndAction(
                EndLook.STOP,
                "Stop",
                "stop-side-chat",
                disabled = offline?.text,
                act = state::stop,
            )
        else
            EndAction(
                EndLook.SEND,
                "Send",
                "send-side-chat",
                disabled =
                    state.input.secretProblem()
                        ?: when {
                            offline != null -> offline.text
                            !listening && !draft.sendable -> "Enter a question."
                            else -> null
                        },
                effect = "end dictation and send".takeIf { listening },
                working = state.sending || state.sendsWhenWritten,
            ) {
                if (listening) state.machine.dictation.finishAndSend(state, state::send)
                else state.send()
            }
    MessageBox(
        state,
        "Ask a quick question",
        room,
        enabled = !state.reserved,
        attachable = false,
        open = false,
        dictate = connection?.takeIf { state.machine.dictation.available(it) },
        focus = focus,
        busy = state.sending,
        textOnly = true,
        onReturn = end::sendOnReturn,
    ) {
        EndButton(end)
    }
}

/** Moves what is shown up with a pull on the [sheet]. */
internal fun Modifier.lifts(sheet: SideChatSheet?) =
    if (sheet == null) this else graphicsLayer { translationY = -sheet.pulled }

/** Says under the last message what the pull on the [sheet] does. */
@Composable
internal fun PullHint(sheet: SideChatSheet, modifier: Modifier) {
    if (!sheet.pulling) return
    Text(
        if (sheet.ready) "Let go to open" else "Pull up for a side chat",
        modifier
            .graphicsLayer { translationY = size.height - sheet.pulled }
            .padding(vertical = 14.dp)
            .testTag("pull-hint"),
        color =
            if (sheet.ready) MaterialTheme.colorScheme.primary
            else MaterialTheme.colorScheme.onSurfaceVariant,
        style = quietText,
    )
}
