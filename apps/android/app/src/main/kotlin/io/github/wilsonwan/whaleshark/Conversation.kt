package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.GIT_TURN_CHANGES
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.LimitAction
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.TIMELINE_FIND
import io.github.wilsonwan.whaleshark.protocol.TimelineHit
import io.github.wilsonwan.whaleshark.protocol.archiveQuery
import io.github.wilsonwan.whaleshark.protocol.fitsArchiveQuery
import io.github.wilsonwan.whaleshark.protocol.timelineWords
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.runningFold
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** The conversations that show more than their days and messages. */
private enum class ChatKind {
    COORDINATOR,
    THREAD,
}

private val EntityData.Session.chat
    get() =
        when {
            !ofProject -> null
            coordinates -> ChatKind.COORDINATOR
            else -> ChatKind.THREAD
        }

private fun TimelineSnapshot.covers(seq: Long): Boolean {
    val first = pageBoundary ?: return false
    val last = items.lastOrNull()?.seq ?: return false
    return seq in first..last
}

internal suspend fun TimelineStore.loadPlace(
    seq: Long,
    expected: TimelineHit? = null,
    displayed: () -> TimelineSnapshot,
): Boolean {
    while (loadTo(seq, expected)) {
        val target = minOf(seq, snapshot.value.items.lastOrNull()?.seq ?: return false)
        val shown =
            snapshotFlow(displayed).first { it.covers(target) || !snapshot.value.covers(target) }
        if (shown.covers(target)) return true
    }
    return false
}

@Composable
internal fun LoadingConversation(requestKind: String? = null) {
    val request = requestKind?.let(::requestHeading)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val color =
        if (request == null) muted else LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    Row(
        Modifier.fillMaxWidth()
            .testTag(if (request == null) "timeline-loading" else "request-loading")
            .semantics(mergeDescendants = true) {}
            .padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            request?.second ?: LineIcons.clock,
            contentDescription = null,
            Modifier.size(18.dp),
            tint = color,
        )
        Column {
            if (request != null)
                Text(request.first, color = color, style = MaterialTheme.typography.labelLarge)
            Text(
                if (request == null) "Loading conversation…" else "Loading the request…",
                color = muted,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

/** Whether the end is in view, or all but the [expected] rows there that nothing moved for. */
private fun LazyListState.nearBottom(threshold: Int, expected: Int): Boolean {
    if (!canScrollForward) return true
    val info = layoutInfo
    val last = info.visibleItemsInfo.lastOrNull() ?: return true
    val end = info.totalItemsCount - 2 - expected
    if (expected > 0 && last.index > end) return true
    return last.index >= end &&
        last.offset + last.size - (info.viewportEndOffset - info.afterContentPadding) <= threshold
}

private fun List<ConversationRow>.endCardIndex(): Int? {
    val last = indexOfLast { !it.endsTurn }
    var index = last
    while (index >= 0 && this[index].isOnlySteps) index--
    val row = getOrNull(index) ?: return null
    val card = row.card ?: return null
    return index.takeIf { it == last || card.open && row.stand?.answer == true }
}

@Composable
internal fun Conversation(
    store: TimelineStore,
    session: EntityData.Session,
    folderArchived: Boolean,
    agent: String,
    connected: Boolean,
    epoch: String?,
    visuals: Visuals?,
    machine: MachineSessions,
    showLoading: Boolean,
    subagents: SubagentLinks,
    roomBelow: Dp,
    watch: (() -> Unit)? = null,
    /** The chat of the project that the session is a thread of. */
    coordinator: String? = null,
    /** What the chat of a coordinator begins with. */
    beginning: ChatBeginning? = null,
    openPage: ((String) -> Unit)? = null,
    reopen: () -> Unit,
) {
    val source = machine.link.state.collectAsState().value as? Connected
    val find = machine.conversationFind?.takeIf { it.session == store.session }
    DisposableEffect(store) {
        onDispose {
            if (machine.conversationFind?.session == store.session) machine.conversationFind = null
        }
    }
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val keyboard = WindowInsets.ime
    val threshold = with(density) { 48.dp.roundToPx() }
    val chat = session.chat
    val mode = LocalReading.current.mode
    val foldReports =
        session.mission == null && LocalReading.current.foldReports && mode != ReaderMode.FULL
    val hidesSteps =
        chat == ChatKind.COORDINATOR &&
            mode != ReaderMode.MINIMAL &&
            !LocalPhoneSettings.current.projectSteps
    var page by remember(store) { mutableStateOf(ConversationPage(TimelineSnapshot())) }
    var opened by rememberSaveable { mutableStateOf<String?>(null) }
    var lastRevealed by remember(store) { mutableStateOf<String?>(null) }
    val destination = machine.place?.takeIf { it.session == store.session }
    val revealed = destination?.item ?: lastRevealed
    fun showsWork(next: ConversationPage) =
        connected &&
            (session.state == SessionState.WORKING ||
                (session.state == SessionState.NEEDS_YOU && next.working?.step != null))
    val works = showsWork(page)
    val folder = LocalSessionFolder.current.path
    val book = if (session.links == null) null else rememberLinkBook(machine, store.session)
    val pulls = book?.links?.pulls.orEmpty()
    var openedRows by rememberSaveable { mutableStateOf(machine.openedRows.of(store.session)) }
    LaunchedEffect(machine, store, openedRows) {
        if (chat != null) machine.openedRows.keep(store.session, openedRows)
    }
    var showsEarlier by rememberSaveable { mutableStateOf(chat != ChatKind.COORDINATOR) }
    val seenBefore = machine.unseen.before(store.session)
    val arrangement = remember(store) { ShownRows() }
    val withCards = remember(store) { ShownRows() }
    val madeFiles = remember(store) { MadeReader() }
    val withFailures = remember(store) { ShownRows() }
    val models = machine.models.lastKnown(session.agent)
    val runs = session.state == SessionState.WORKING || session.state == SessionState.NEEDS_YOU
    val cards =
        rememberChatCards(
            machine,
            store.session,
            session.mission?.id.takeIf { chat == ChatKind.COORDINATOR },
            subagents.openSession,
        )
    val suggestions =
        rememberSuggestions(
            machine,
            session.mission?.id.takeIf { chat == ChatKind.COORDINATOR },
            chatPlace(store.session),
            subagents.openSession,
        )
    if (suggestions != null) SuggestionReader(suggestions)
    fun messagesOf(next: ConversationPage): MadeRows {
        val works = showsWork(next)
        val zone = ZoneId.systemDefault()
        val view =
            ChatView(
                LocalDate.now(zone),
                zone,
                openedRows.toSet(),
                showsEarlier,
                seenBefore,
                next.snapshot.cursor == null || next.snapshot.older,
                next.snapshot.pageBoundary,
                steps = !hidesSteps,
            )
        return arrangement.of(
            next,
            connected,
            works,
            pulls,
            chat,
            coordinator,
            view,
            runs,
            revealed,
            models,
        ) {
            val until = next.snapshot.items.lastOrNull()?.time.takeIf { next.snapshot.detached }
            val reading = next.shown(connected, works, runs, revealed)
            val all =
                (if (chat == null) reading.withDays(!view.older, zone, view.today) else reading)
                    .withLinks(if (until == null) pulls else pulls.filter { it.linkedAt <= until })
            val rows =
                when (chat) {
                    null -> all
                    ChatKind.COORDINATOR ->
                        all.asChat(view, next.keys, newer = next.snapshot.detached)
                            .withMade(madeFiles.read(next.snapshot, runs), view.opened)
                    ChatKind.THREAD -> all.asThread(view, coordinator)
                }
            MadeRows(rows.withModels(modelChanges(next.snapshot.items, models)), all, view)
        }
    }
    val reader = remember(store, page.snapshot.cursor?.epoch) { AnswerReader() }
    fun placedOf(next: ConversationPage): MadeRows {
        val made = messagesOf(next)
        val places = cards?.places.orEmpty()
        if (places.isEmpty() || next.snapshot.cursor == null) return made
        return withCards.of(made, places, next.snapshot.detached, runs, reader) {
            val detached = next.snapshot.detached
            val answers = reader.read(next.snapshot, atRest = !runs)
            val writing = Snapshot.withoutReadObservation { cards?.writing }
            val held = withCards.standOf(writing)
            made.copy(
                rows = made.rows.withCards(places, made.all, made.view, detached, answers, held)
            )
        }
    }
    fun rowsOf(next: ConversationPage): List<ConversationRow> {
        val placed = placedOf(next)
        if (foldReports && next.reports.isNotEmpty())
            return placed.rows.withReports(next.reports, openedRows.toSet(), destination?.seq)
        if (!hidesSteps) return placed.rows
        return withFailures
            .of(placed, next, runs) {
                val (items, boundary) = next.snapshot.run { items to pageBoundary }
                val newer = next.snapshot.run { detached || cursor == null }
                placed.copy(rows = placed.rows.withFailures(items, boundary, runs, newer))
            }
            .rows
    }
    val counted by rememberUpdatedState { next: ConversationPage ->
        rowsOf(next).size + if (showsWork(next)) 1 else 0
    }
    var following by rememberSaveable { mutableStateOf(true) }
    var expectedAtEnd by remember(store) { mutableIntStateOf(0) }
    val near by
        remember(list, threshold) {
            derivedStateOf {
                if (list.layoutInfo.totalItemsCount == 0) following
                else list.nearBottom(threshold, expectedAtEnd)
            }
        }
    var returning by rememberSaveable { mutableStateOf(false) }
    var shownAtEnd by remember(store) { mutableStateOf<ConversationPage?>(null) }
    val finding by rememberUpdatedState(find != null)
    val going by rememberUpdatedState(machine.place?.session == store.session || finding)
    val controls = machine.composer?.takeIf { it.id == store.session }
    val spoken = controls?.spokenSent
    val spokenAtOpen = remember(store, controls) { spoken }
    val phone = LocalPhoneSettings.current
    var opening by rememberSaveable {
        mutableStateOf(
            phone.openAtLastMessage && following && !going && !store.snapshot.value.detached
        )
    }
    val findingMessage = opening && !going
    LaunchedEffect(store, findingMessage) {
        if (!findingMessage) return@LaunchedEffect
        snapshotFlow {
            keyboard.getBottom(density) != 0 || machine.composer?.input?.focused == true
        }
            .first { it }
        opening = false
    }
    val unfinished =
        foldReports && session.state != SessionState.IDLE && session.state != SessionState.DONE
    LaunchedEffect(store, list, chat, mode, foldReports, unfinished) {
    val savedTurns =
        openPage != null && machine.connection?.features?.contains(GIT_TURN_CHANGES) == true
    LaunchedEffect(store, list, chat, mode, foldReports, unfinished, savedTurns) {
        store.snapshot
            .runningFold(page) { previous, snapshot ->
                ConversationPage(
                    snapshot,
                    previous.keys,
                    mode,
                    coordinator = chat == ChatKind.COORDINATOR,
                    foldReports = foldReports,
                    unfinished = unfinished,
                    savedTurns = savedTurns,
                )
            }
            .drop(1)
            .flowOn(Dispatchers.Default)
            .conflate()
            .collect { next ->
                val old = page.snapshot
                val fresh = next.snapshot
                if (
                    (returning || near && old.newerUntil == null && cards?.writing == null) &&
                        !going &&
                        !fresh.detached &&
                        fresh.cursor != null &&
                        (old.items !== fresh.items || page.mode != next.mode || returning) &&
                        (returning || !machine.suggestions.expected(old.items, fresh.items))
                )
                    shownAtEnd = next
                page = next
            }
    }
    val displayed = page
    val replies = key(store) { store.quickReplies.collectAsState() }
    val state = displayed.snapshot
    val worktree = session.worktree
    val setupAfter =
        remember(state.items, state.older, worktree) {
            if (worktree != null && !state.older)
                state.items.firstOrNull { it.content is ItemContent.User }?.id
            else null
        }
    val messages =
        remember(
            displayed,
            connected,
            works,
            pulls,
            chat,
            coordinator,
            runs,
            revealed,
            models,
            openedRows,
            showsEarlier,
            seenBefore,
            hidesSteps,
        ) {
            messagesOf(displayed).rows
        }
    val baseRows =
        remember(
            messages,
            cards?.places,
            displayed,
            runs,
            hidesSteps,
            foldReports,
            openedRows,
            destination,
        ) {
            rowsOf(displayed)
        }
    if (foldReports && destination != null) {
        val report = displayed.reports.find { it.covers(destination.seq) }
        if (report != null && report.keys.none { it in openedRows })
            SideEffect { openedRows = openedRows + report.keys.first() }
    }
    var lastFound by remember(store) { mutableStateOf<TimelineHit?>(null) }
    var reached by remember(store) { mutableStateOf<FindPlace?>(null) }
    val hits = find?.hits ?: listOfNotNull(lastFound)
    val query = find?.query.orEmpty()
    val rows =
        remember(baseRows, hits, state.items, query) {
            baseRows.withMatches(state.items, hits, query)
        }
    val selected = find?.current?.takeIf { it.sameJump(reached) }
    val cardRows = remember(rows) { rows.filter { it.card != null } }
    if (cards != null) SideEffect(cards, cardRows) { cards.keepPlaces(cardRows) }
    DisposableEffect(shownAtEnd) {
        if (shownAtEnd != null) {
            list.requestScrollToItem(counted(page))
            returning = false
        }
        onDispose {}
    }
    if (chat != null || foldReports)
        KeepReadingPlace(list, rows, !hidesSteps) { near && !page.snapshot.detached }
    val shownSnapshot by rememberUpdatedState(state)
    var marked by rememberMarkedAnswer(store)
    val shownRows by rememberUpdatedState(rows)
    if (find != null) {
        ConversationFindBar(find, session.plan) {
            lastFound =
                selected?.hit?.takeIf { hit ->
                    val part = state.items.firstOrNull { it.id == hit.item }?.content
                    if (part is ItemContent.Agent) lastRevealed = hit.item
                    part is ItemContent.Thinking ||
                        part is ItemContent.ToolRun ||
                        part is ItemContent.Request
                }
            reached = null
            machine.conversationFind = null
            if (find.writing) controls?.wantsFocus = true
        }
        val plan by rememberUpdatedState(session.plan)
        LaunchedEffect(find, find.query, find.attempt, source) {
            if (source == null) {
                find.searching = false
                find.incomplete = true
            } else if (TIMELINE_FIND !in source.features) machine.conversationFind = null
            else {
                find.incomplete = false
                find.searching = archiveQuery(find.query) != null && fitsArchiveQuery(find.query)
                if (!find.searching) return@LaunchedEffect
                snapshotFlow { shownSnapshot.cursor to plan }
                    .conflate()
                    .collect { (_, steps) ->
                        if (!find.incomplete) find.scan(machine, source, steps)
                    }
            }
        }
        val place = find.current
        LaunchedEffect(find, place, source, find.searching, find.incomplete) {
            if (source == null || place == null || find.searching || find.incomplete) {
                reached = null
                return@LaunchedEffect
            }
            if (place.sameJump(reached)) return@LaunchedEffect
            reached = null
            following = false
            val hit = place.hit
            if (hit.seq <= 0) return@LaunchedEffect
            showsEarlier = true
            val loaded = store.loadPlace(hit.seq, hit) { shownSnapshot }
            if (!loaded) {
                find.incomplete = true
                return@LaunchedEffect
            }
            withFrameNanos {}
            val item =
                withTimeoutOrNull(5000) {
                    snapshotFlow { shownSnapshot.items.firstOrNull { it.seq == hit.seq } }
                        .first { it != null && (it.id != hit.item || it.rev >= hit.rev) }
                }
            if (item == null || item.id != hit.item) {
                find.incomplete = true
                return@LaunchedEffect
            }
            if (item.rev > hit.rev && !hit.matches(item, query, place.offset)) return@LaunchedEffect
            val index = shownRows.indexOfFirst {
                it.key == "find-${hit.item}" && it.item == item
            }
            if (index < 0) find.incomplete = true
            else {
                list.scrollToItem(index)
                reached = place
            }
        }
    }
    var retryPlace by remember(store) { mutableIntStateOf(0) }
    LaunchedEffect(store, machine.place, retryPlace, source, findingMessage) {
        val requested = machine.place?.takeIf { it.session == store.session }
        if (requested != null || source == null) opening = false
        if (source == null && (requested == null || !shownSnapshot.containsOwnMessage(requested)))
            return@LaunchedEffect
        val place =
            requested ?: if (findingMessage) store.lastOwnMessage() else return@LaunchedEffect
        if (findingMessage && !opening) return@LaunchedEffect
        if (place == null) {
            if (store.snapshot.value.detached) {
                returning = true
                store.returnToLatest()
            }
            opening = false
            return@LaunchedEffect
        }
        val through = store.snapshot.value.cursor
        showsEarlier = true
        withFrameNanos {}
        var loaded = source == null || store.loadPlace(place.seq) { shownSnapshot }
        var index = shownRows.indexOf(place.item, place.seq)
        while (source != null && loaded && index < 0 && shownSnapshot.older) {
            val first = shownSnapshot.pageBoundary ?: break
            loaded = store.loadPlace(first - 1) { shownSnapshot }
            index = shownRows.indexOf(place.item, place.seq)
        }
        if (!loaded && store.snapshot.value.problem?.retry == TimelineRetry.PAGE) {
            opening = false
            return@LaunchedEffect
        }
        val found =
            !place.mark ||
                shownSnapshot.items.any {
                    it.seq == place.seq && it.id == place.item && it.content is ItemContent.Agent
                }
        if (loaded && index >= 0 && found) {
            val told = shownRows[index]
            if (place.above == null && told.opensWords && !told.opened) {
                openedRows = openedRows + told.key
                withFrameNanos {}
            }
            if (
                findingMessage &&
                    (!opening || store.snapshot.value.cursor != through || machine.place != null)
            ) {
                opening = false
                return@LaunchedEffect
            }
            following = false
            var row = index
            while (row >= 0) {
                list.scrollToItem(row, place.above ?: 0)
                if (
                    place.above == null || list.canScrollForward || shownSnapshot.newerUntil == null
                )
                    break
                val last = shownSnapshot.items.last().seq
                store.loadNewer()
                val next = store.snapshot.first { !it.loadingOlder }
                if (next.problem?.retry == TimelineRetry.NEWER) return@LaunchedEffect
                if ((next.items.lastOrNull()?.seq ?: 0) <= last) break
                snapshotFlow { shownSnapshot }.first { (it.items.lastOrNull()?.seq ?: 0) > last }
                row = shownRows.indexOf(place.item, place.seq)
            }
            if (told.isAnswer) lastRevealed = place.item
            if (place.mark) marked = place.item
        }
        opening = false
        val now = machine.link.state.value as? Connected
        if (requested != null && machine.place === requested && now === source) machine.place = null
    }
    LaunchedEffect(store, list, machine) {
        snapshotFlow {
            val row = shownRows.getOrNull(list.firstVisibleItemIndex)
            if (row == null || near && !shownSnapshot.detached) null
            else if (chat != null) shownRows.readingPlace(list, store.session)
            else {
                val above =
                    if (row.part == RowPart.ITEM || row.part == RowPart.STEPS)
                        list.firstVisibleItemScrollOffset
                    else 0
                SessionPlace(store.session, row.item.id, row.item.seq, above)
            }
        }
            .collect {
                machine.reading = it
                store.readingHistory = it != null
            }
    }
    val greeting =
        beginning?.shown?.takeIf {
            state.cursor != null && !state.older && rows.take(2).none { it.part == RowPart.EARLIER }
        }
    val filesShown = remember(messages) { messages.count { it.part == RowPart.MADE } }
    val failedLast = rows.lastOrNull()?.takeIf { it.part == RowPart.FAILED }?.key
    DisposableEffect(
        pulls,
        roomBelow,
        replies.value,
        greeting == null,
        filesShown,
        hidesSteps,
        failedLast,
    ) {
        if (near && !going && !page.snapshot.detached) list.requestScrollToItem(counted(page))
        onDispose {}
    }
    val shownCards =
        remember(cardRows) {
            cardRows.map { row -> row.key to row.stand?.takeIf { it.answer }?.told }
        }
    fun cardAtEnd(): Int? {
        val last = shownRows.endCardIndex() ?: return null
        val row = shownRows[last]
        // LazyColumn fills the space above a short final row when scrolling to its start.
        if (row.card?.open == true && row.stand?.answer == true) return last
        val height = list.layoutInfo.visibleItemsInfo.find { it.key == row.key }?.size ?: 0
        return last.takeIf { height > list.layoutInfo.viewportSize.height }
    }
    val showEnd = {
        if (cards?.writing == null) list.requestScrollToItem(cardAtEnd() ?: counted(page))
    }
    DisposableEffect(shownCards) {
        if (shownCards.isNotEmpty() && near && !going && !page.snapshot.detached) showEnd()
        onDispose {}
    }
    val end = rows.size + if (works) 1 else 0
    SideEffect(rows, works) {
        val expected = machine.suggestions.expectedAtEnd(rows)
        expectedAtEnd = if (expected > 0 && works) expected + 1 else expected
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle.currentStateFlow
    val window = LocalWindowInfo.current
    val activity = LocalActivity.current as? MainActivity
    fun uncovered() = window.isWindowFocused && activity?.covers == 0
    val phase by lifecycle.collectAsState()
    val cursor = state.cursor
    val expectedItems = end + 1
    val latest by
        remember(list, expectedItems) {
            derivedStateOf {
                !list.canScrollForward && list.layoutInfo.totalItemsCount == expectedItems
            }
        }
    val inView = uncovered() && phase == Lifecycle.State.RESUMED
    val wasRead = remember(store.session) { mutableStateOf(!session.unread) }
    val cameBackInView = remember(store.session) { mutableStateOf(false) }
    LaunchedEffect(session.unread, session.back) {
        cameBackInView.value = session.back && wasRead.value && inView
        wasRead.value = !session.unread
    }
    if (
        !finding &&
            connected &&
            uncovered() &&
            source != null &&
            phase == Lifecycle.State.RESUMED &&
            session.unread &&
            !opening &&
            (latest || cameBackInView.value) &&
            state.current &&
            !state.detached &&
            cursor != null &&
            cursor.epoch == epoch
    ) {
        DisposableEffect(machine, store, cursor, source, lifecycle) {
            val hide =
                machine.reads.show(store, cursor, source) {
                    uncovered() &&
                        lifecycle.value == Lifecycle.State.RESUMED &&
                        (latest || cameBackInView.value) &&
                        visuals?.full == null
                }
            onDispose(hide)
        }
    }
    if (chat != null) {
        LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { machine.unseen.returned(store.session) }
        LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
            if (activity?.isChangingConfigurations != true) machine.unseen.away()
        }
        val newest = state.items.lastOrNull()?.seq
        val seesAll =
            !finding &&
                connected &&
                uncovered() &&
                phase == Lifecycle.State.RESUMED &&
                !session.unread &&
                !opening &&
                latest &&
                state.current &&
                !state.detached
        LaunchedEffect(seesAll, newest) {
            if (seesAll && newest != null) machine.unseen.seen(store.session, newest)
        }
    }
    val jumping =
        machine.place?.session == store.session ||
            (find != null &&
                !find.incomplete &&
                (find.current?.hit?.seq ?: 0) > 0 &&
                selected == null)
    val canReadOlder =
        connected &&
            !opening &&
            state.older &&
            !state.restoringHistory &&
            rows.take(2).none { it.part == RowPart.EARLIER } &&
            (state.current || state.detached) &&
            state.cursor?.epoch == epoch
    val canFetch = canReadOlder && !jumping
    LaunchedEffect(canFetch, state.problem, state.loadingOlder, state.pageBoundary, end) {
        if (canFetch && state.problem == null && !state.loadingOlder) {
            snapshotFlow {
                list.layoutInfo.totalItemsCount == end + 1 && !list.canScrollBackward
            }
                .collect { if (it) store.loadOlder() }
        }
    }
    val canReadNewer =
        connected && !opening && state.newerUntil != null && state.cursor?.epoch == epoch
    val newestLoaded = state.items.lastOrNull()?.seq
    LaunchedEffect(canReadNewer, state.problem, state.loadingOlder, newestLoaded, end, jumping) {
        if (canReadNewer && !jumping && state.problem == null && !state.loadingOlder) {
            snapshotFlow { list.layoutInfo.totalItemsCount == end + 1 && !list.canScrollForward }
                .collect { if (it) store.loadNewer() }
        }
    }
    if (state.loadingOlder)
        LinearProgressIndicator(Modifier.fillMaxWidth().testTag("timeline-loading"))
    else if (showLoading && connected && state.cursor == null && state.problem == null)
        if (beginning?.fresh != true) LoadingConversation()
    state.problem?.let { failure ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(failure.message, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
            Action(
                "Try again",
                "retry-timeline",
                enabled = if (failure.retry == TimelineRetry.PAGE) canReadOlder else connected,
            ) {
                when (failure.retry) {
                    TimelineRetry.NEWER ->
                        if (jumping) retryPlace++ else scope.launch { store.loadNewer() }
                    TimelineRetry.PAGE ->
                        if (jumping) retryPlace++ else scope.launch { store.loadOlder() }
                    TimelineRetry.SUBSCRIBE -> scope.launch { store.retrySubscription() }
                    TimelineRetry.REOPEN -> reopen()
                }
            }
        }
    }
    if (state.cursor != null && beginning?.fresh == true) LaunchedEffect(Unit) { beginning.read() }
    if (state.cursor == null && state.items.isEmpty()) {
        if (beginning?.fresh == true) beginning.shown?.let { FreshGreeting(it) }
        return
    }
    val cache =
        remember(store, state.cursor?.epoch) {
            MarkdownCache(pictures = true)
        }
    var seen by rememberSaveable(state.cursor?.epoch) { mutableLongStateOf(0) }
    LaunchedEffect(list, state.cursor?.epoch) {
        var height = 0
        snapshotFlow { list.layoutInfo.viewportSize.height to near }
            .collect { (next, atEnd) ->
                if (
                    (height == 0 || next < height) &&
                        !finding &&
                        following &&
                        !page.snapshot.detached
                )
                    list.requestScrollToItem(counted(page))
                else following = atEnd
                height = next
            }
    }
    fun jumpToLatest() {
        opening = false
        if (going) machine.place = null
        if (state.detached || going) scope.launch { store.returnToLatest() }
        if (state.detached) returning = true else list.requestScrollToItem(counted(page))
    }
    LaunchedEffect(spoken) {
        if (spoken != spokenAtOpen) jumpToLatest()
    }
    val sent = controls?.sent
    DisposableEffect(sent) {
        if (sent != null && !sent.followed) {
            sent.followed = true
            jumpToLatest()
        }
        onDispose {}
    }
    val onTheirWay = controls?.held?.onTheirWay(state.items).orEmpty()
    val arriving = remember(rows, sent) { sent?.let { rows.lastOrNull(it::isIn)?.key } }
    LaunchedEffect(arriving) {
        if (arriving != null && !near) controls?.sent = null
    }
    LaunchedEffect(near, state.cursor?.epoch, state.appended) {
        if (near) seen = state.appended
    }
    val recovery = controls?.folderRecovery
    val nothing =
        rows.isEmpty() &&
            onTheirWay.isEmpty() &&
            session.wentBack == null &&
            recovery?.missing != true
    val greets = beginning != null && (!beginning.known || beginning.shown != null)
    if (state.current && nothing && !works && !greets && !state.older)
        Quiet(LineIcons.messagesSquare, "No messages yet.")
    val toPage by rememberUpdatedState(openPage)
    val open = remember {
        { key: String ->
            val row = shownRows.find { it.key == key }
            when {
                row == null -> opened = key
                row.reviewTurn != null -> {
                    machine.changes(store.session).openTurn = row.reviewTurn
                    machine.filesShowChanges = true
                    toPage?.invoke(FILES)
                    Unit
                }
                row.opensInPlace ->
                    openedRows = if (key in openedRows) openedRows - key else openedRows + key
                row.part == RowPart.EARLIER -> {
                    showsEarlier = true
                    if (near && !finding && !page.snapshot.detached)
                        list.requestScrollToItem(counted(page))
                }
                else -> opened = key
            }
        }
    }
    val archived = session.archivedAt != null
    val canRetry = !archived && session.state != SessionState.NEEDS_YOU
    val mendable = remember(state, canRetry) { if (canRetry) state.mendableEnd() else null }
    val failedEnd = remember(state, canRetry) { if (canRetry) state.failedEnd() else null }
    val failedTurn =
        remember(state, canRetry) {
            if (!canRetry) null
            else
                state.lastTurnItem()?.takeIf {
                    val end = it.content as? ItemContent.TurnEnd
                    end != null && end.canRepeat && end.limit == null
                }
        }
    LaunchedEffect(
        recovery,
        source,
        connected,
        state.current,
        state.detached,
        session.project,
        session.state,
        failedTurn?.id,
    ) {
        if (
            source != null &&
                connected &&
                state.current &&
                !state.detached &&
                session.canCheckFolder(source)
        )
            recovery?.observe(source, failedTurn?.let { failedEnd ?: FailedEnd(it.id, null) })
    }
    fun keep(key: String, grown: Float) {
        val first = list.layoutInfo.visibleItemsInfo.firstOrNull()
        if (near && !finding && !page.snapshot.detached) list.requestScrollToItem(counted(page))
        else if (first?.key == key && list.firstVisibleItemScrollOffset > 0)
            list.dispatchRawDelta(grown)
    }
    val offered = machine.pictures.offers(source)
    var resting by remember(list) { mutableStateOf(following) }
    LaunchedEffect(list) {
        var before = list.firstVisibleItemIndex
        snapshotFlow { Triple(near, list.isScrollInProgress, list.firstVisibleItemIndex) }
            .collect { (atEnd, moves, first) ->
                if (moves || !atEnd && first < before) opening = false
                if (atEnd || moves || first < before) resting = atEnd
                before = first
            }
    }
    val top = remember { mutableFloatStateOf(0f) }
    val keepPlace by rememberUpdatedState { grown: Float, from: Float ->
        if (resting && !finding && !page.snapshot.detached) list.requestScrollToItem(counted(page))
        else if (from < top.floatValue) list.dispatchRawDelta(grown)
    }
    if (cards != null)
        FollowCards(
            cards,
            list,
            rows,
            resting && !finding && !page.snapshot.detached,
            showEnd,
            keepPlace,
        )
    val newest = onTheirWay.lastOrNull()
    LaunchedEffect(newest?.key) {
        if (finding || newest == null || !resting || page.snapshot.detached) return@LaunchedEffect
        delay(SHOWN_AFTER)
        if (!finding && resting) list.requestScrollToItem(counted(page))
    }
    ShowVisuals(visuals)
    if (visuals != null) visuals.appSlots.Run(visuals.connection()?.connectionNumber)
    val running = works || session.state == SessionState.NEEDS_YOU
    val closing = remember(messages, running) { messages.closingAnswers(running) }
    val ask = controls?.takeIf { !archived }
    val quotes = machine.quoteActions(store.session)
    val goingBack = machine.goingBack(store.session)
    val switched =
        remember(state.items) { state.items.lastOrNull { it.content is ItemContent.AgentSwitch } }
    LaunchedEffect(controls, switched, state.detached) {
        if (switched == null || state.detached || controls == null) return@LaunchedEffect
        val target = controls.replacing ?: return@LaunchedEffect
        val message = state.items.lastOrNull { it.id == target }
        if (message == null || message.seq < switched.seq) controls.stopEditing(keep = true)
    }
    val actions =
        rememberMessageActions(
            goingBack,
            controls,
            session,
            folderArchived,
            source.takeIf { connected },
            remember(messages, switched) {
                val last = messages.ownMessages().lastOrNull()?.let { messages[it].item }
                last?.takeIf { switched == null || it.seq > switched.seq }?.id
            },
            switched?.id,
        )
    val copyPoint = actions?.points?.values?.lastOrNull { it.copy }?.item
    DisposableEffect(controls, copyPoint) {
        controls?.copyPoint = copyPoint
        onDispose { controls?.copyPoint = null }
    }
    if (!archived) goingBack.question?.let { LostFilesDialog(it, goingBack::dismissQuestion) }
    val side = LocalSideChat.current?.sheet
    val follow =
        remember(machine, store.session) {
            { url: String -> machine.links.follow(store.session, url) }
        }
    Box(
        Modifier.fillMaxSize().pullsUp(side) {
            !list.canScrollForward && !page.snapshot.detached && keyboard.getBottom(density) == 0
        }
    ) {
        val threads =
            rememberChatThreads(
                machine,
                session.mission?.id.takeIf { chat == ChatKind.COORDINATOR },
                subagents.openSession,
            )
        ChatText(threads, cards, suggestions) {
            LazyColumn(
                Modifier.fillMaxSize().lifts(side).testTag("timeline").onGloballyPositioned {
                    top.floatValue = it.positionInWindow().y
                },
                state = list,
                contentPadding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
            ) {
                items(
                    rows,
                    key = { it.key },
                    contentType = { it.kind },
                ) { row ->
                    // Inside the first row, so that every row keeps its number in the list.
                    if (row === rows.first()) greeting?.invoke()
                    if (row.part == RowPart.CARD) return@items MissionCard(row)
                    if (row.part == RowPart.SUGGESTED) return@items SuggestionCard(row)
                    val found = row.key == "find-${row.item.id}"
                    val active = selected?.takeIf { it.hit.item == row.item.id }
                    if (found && row.item.content !is ItemContent.Page) {
                        val words = remember(row.item) { timelineWords(row.item) }
                        Column(Modifier.padding(vertical = 8.dp)) {
                            val label =
                                when (val part = row.item.content) {
                                    is ItemContent.User -> "You"
                                    is ItemContent.Agent -> part.author
                                    is ItemContent.Thinking -> "Reasoning"
                                    is ItemContent.Request -> "Question"
                                    is ItemContent.ToolRun -> "Tool details"
                                    else -> "Update"
                                }
                            Text(label, style = MaterialTheme.typography.labelSmall)
                            FoundWords(words, query, active)
                        }
                        return@items
                    }
                    Box(
                        if (found) Modifier.findCard(active != null)
                        else if (row.key != arriving) Modifier.answerMark(row, marked)
                        else Modifier.arrives(list, row.key) { controls?.sent = null }
                    ) {
                        val pictures =
                            remember(offered, store) {
                                if (!offered) null
                                else
                                    SessionPictures(machine.pictures, store.session) { grown, from
                                        ->
                                        keepPlace(grown, from)
                                    }
                            }
                        CompositionLocalProvider(
                            LocalSessionPictures provides pictures,
                            LocalAnswerLink provides follow,
                            LocalQuotes provides quotes,
                            LocalMessageActions provides actions,
                        ) {
                            QuoteActions(
                                row,
                                agent,
                                state,
                                source,
                                ask?.let { it::ask },
                                ask?.input,
                                { link ->
                                    machine.place =
                                        SessionPlace(
                                            store.session,
                                            link.item,
                                            link.seq,
                                            mark = true,
                                        )
                                },
                            ) {
                                ConversationItem(
                                    row,
                                    agent,
                                    cache,
                                    visuals,
                                    { grown -> keep(row.key, grown) },
                                    open,
                                    book?.own,
                                    { machine.links.visit(store.session, it) },
                                    subagents,
                                    {
                                        if (mendable != null && mendable.id == row.item.id)
                                            if (mendable.end.untrusted)
                                                UntrustedActions(
                                                    machine,
                                                    session.project,
                                                    store.session,
                                                    mendable.message,
                                                    connected,
                                                )
                                            else
                                                SignedOutActions(
                                                    machine,
                                                    session.agent,
                                                    store.session,
                                                    mendable.message,
                                                    connected,
                                                )
                                    },
                                    { end ->
                                        val last = failedEnd?.takeIf { it.id == row.item.id }
                                        if (last == null || recovery?.replacesRetry == true)
                                            FailedTurn(end)
                                        else
                                            FailedTurn(
                                                end,
                                                session.limitAction == LimitAction.CONTINUE,
                                            ) {
                                                FailedActions(
                                                    machine,
                                                    store.session,
                                                    session,
                                                    end,
                                                    last,
                                                    connected,
                                                )
                                            }
                                    },
                                    rememberSpeech(machine.machineId, store.session, row),
                                    row.key in closing,
                                    quickReply = replies.value[row.item.id],
                                    keepApp = keepPlace,
                                ) {
                                    if (near && !finding && !page.snapshot.detached)
                                        list.requestScrollToItem(counted(page))
                                }
                            }
                        }
                    }
                    if (worktree != null && row.part == RowPart.ITEM && row.item.id == setupAfter)
                        WorktreeSetupCard(worktree, session.workingSince, session.project)
                }
                val working = displayed.working
                if (works)
                    item(WORKING) {
                        if (rows.isEmpty()) greeting?.invoke()
                        val steps = displayed.steps
                        WorkingLine(
                            remember(
                                working,
                                displayed.update,
                                displayed.mode,
                                session.workingSince,
                                session.lastActivity,
                                folder,
                                hidesSteps,
                            ) {
                                val activity = working?.takeUnless {
                                    hidesSteps && it.stepId != null
                                }
                                activity.line(
                                    displayed.mode,
                                    displayed.update,
                                    folder,
                                    session.workingSince ?: working?.since ?: session.lastActivity,
                                )
                            },
                            watch = watch,
                            open =
                                steps
                                    ?.takeIf { it.part == RowPart.STEPS && !hidesSteps }
                                    ?.let { { opened = it.key } },
                        )
                    }
                item {
                    if (end == 0) greeting?.invoke()
                    Column(
                        Modifier.onSizeChanged {
                            if (resting && !finding && !page.snapshot.detached)
                                list.requestScrollToItem(counted(page))
                        }
                    ) {
                        if (works && working?.step?.installsTools == true)
                            AgentToolsProgress(machine)
                        for (message in onTheirWay) key(message.key) {
                            SendingMessage(message, connected) { controls?.sent = null }
                        }
                        if (recovery != null && recovery.missing && !state.detached)
                            FolderRecoveryCard(machine, recovery, source.takeIf { connected })
                        if (session.wentBack != null)
                            WentBackLine(connected && !goingBack.busy, archived, goingBack::undo)
                        Spacer(Modifier.height(roomBelow))
                    }
                }
            }
        }
        if (suggestions != null && suggestions.reading == null) SuggestionOutcome(suggestions)
        if (side != null) PullHint(side, Modifier.align(Alignment.BottomCenter))
        val toOwn =
            rememberWayToOwnMessage(list, rows, store, state, canFetch) { showsEarlier = true }
        val lastCard =
            remember(rows) {
                if (cardRows.isEmpty()) null
                else rows.endCardIndex()?.let { rows[it].card }?.takeIf { it.open }?.key
            }
        val showsLastCard by
            remember(list, lastCard) {
                derivedStateOf { list.layoutInfo.visibleItemsInfo.any { it.key == lastCard } }
            }
        val endsWithCard =
            !state.detached &&
                (lastCard != null && (near || showsLastCard) ||
                    near && rows.lastOrNull()?.part == RowPart.SUGGESTED)
        val overCard = suggestions != null && list.suggestionAtFoot(threshold)
        Row(
            Modifier.align(if (overCard) Alignment.BottomStart else Alignment.BottomEnd)
                .padding(horizontal = 16.dp, vertical = 12.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            if (toOwn != null && !endsWithCard && !overCard) OwnMessageButton(toOwn)
            if (state.detached || !near && !returning && !overCard) {
                val fresh = if (state.detached) 0L else (state.appended - seen).coerceAtLeast(0)
                JumpButton(fresh, enabled = !state.detached || connected) { jumpToLatest() }
            }
        }
    }
    val shown = opened?.let { displayed.opened(it, rows) }
    if (shown != null) {
        val close = { opened = null }
        MessageText {
            when (shown.part) {
                RowPart.STEPS,
                RowPart.FAILED -> StepsSheet(shown, close)
                RowPart.CHANGES -> ChangesSheet(shown.steps, close)
                RowPart.TOGETHER -> FilesSheet(shown.steps, close)
                else ->
                    (shown.item.content as? ItemContent.Request)?.let { record ->
                        val pictures =
                            remember(offered, store) {
                                if (offered)
                                    SessionPictures(machine.pictures, store.session) { _, _ -> }
                                else null
                            }
                        RecordSheet(
                            record,
                            shown.item.id,
                            pictures,
                            { TrustLater(machine, session.project, record, connected) },
                            close,
                        )
                    }
            }
        }
    }
}

@Composable
private fun ChatText(
    threads: ChatThreads?,
    cards: ChatCards?,
    suggestions: ChatSuggestions?,
    content: @Composable () -> Unit,
) =
    CompositionLocalProvider(
        LocalChatThreads provides threads,
        LocalChatCards provides cards,
        LocalSuggestions provides suggestions,
    ) {
        MessageText(content)
    }

private const val WORKING = "working"

/** The [rows] of the page, with [all] rows of the conversation that they were made of. */
private data class MadeRows(
    val rows: List<ConversationRow>,
    val all: List<ConversationRow>,
    val view: ChatView,
)

/** The rows as they were made last, as long as nothing changes that they are made of. */
private class ShownRows {
    private var parts: List<Any?>? = null
    private lateinit var made: MadeRows

    fun of(vararg of: Any?, make: () -> MadeRows): MadeRows {
        val next = of.asList()
        if (next != parts) {
            made = make()
            parts = next
        }
        return made
    }

    /** Where the [card] stands in the rows that were made last, by its key. */
    fun standOf(card: String?): Map<String, CardStand> {
        if (card == null || parts == null) return emptyMap()
        val row = made.rows.find { it.key == card }
        return row?.stand?.let { mapOf(row.key to it) }.orEmpty()
    }
}

/** Whether it is what the coordinator told a thread, which one line stands for. */
private val ConversationRow.opensWords
    get() = part == RowPart.ITEM && words.isNotEmpty()

/** Whether a press shows more of the row on the page itself, and not in a sheet over it. */
private val ConversationRow.opensInPlace
    get() =
        when (part) {
            RowPart.NEWS,
            RowPart.REPORTS,
            RowPart.MADE,
            RowPart.THREADS -> true
            RowPart.ITEM ->
                item.content.let {
                    it is ItemContent.Agent || it is ItemContent.User || it is ItemContent.Threads
                }
            else -> false
        }

/** What the person just sent, until it stands in the conversation. */
internal class Sent(text: String, private val after: Long) {
    private val text = text.trim()

    /** Whether the conversation went to its end for it, which it does once. */
    var followed = false

    fun isIn(row: ConversationRow) =
        row.part == RowPart.ITEM &&
            row.item.seq > after &&
            (row.item.content as? ItemContent.User)?.text?.trim() == text
}

private const val TRAVEL_TIME = 320

/** Brings a sent message up from the box under the [list] to its place. */
@Composable
private fun Modifier.arrives(list: LazyListState, key: String, arrived: () -> Unit): Modifier {
    val progress = remember { Animatable(if (ValueAnimator.areAnimatorsEnabled()) 0f else 1f) }
    LaunchedEffect(progress) {
        progress.animateTo(1f, tween(TRAVEL_TIME, easing = FastOutSlowInEasing))
        arrived()
    }
    return graphicsLayer {
        val info = list.layoutInfo
        val place = info.visibleItemsInfo.find { it.key == key }
        val way = if (place == null) 0 else info.viewportEndOffset - place.offset
        translationY = way * (1f - progress.value)
    }
}

@Composable
private fun rememberJumpArrival(): State<Float> {
    val progress = remember { Animatable(if (ValueAnimator.areAnimatorsEnabled()) 0f else 1f) }
    LaunchedEffect(progress) { progress.animateTo(1f, tween(180, easing = LinearOutSlowInEasing)) }
    return progress.asState()
}

@Composable
internal fun JumpButton(
    fresh: Long,
    enabled: Boolean,
    jump: () -> Unit,
) {
    val name = if (fresh > 0) "Jump to latest, $fresh new" else "Jump to latest"
    val colors = MaterialTheme.colorScheme
    val arrival by rememberJumpArrival()
    Box(
        Modifier.size(touchTarget).graphicsLayer {
            compositingStrategy = CompositingStrategy.ModulateAlpha
            alpha = 0.25f + 0.75f * arrival
        }
    ) {
        HeaderSurface(
            jump,
            Modifier.fillMaxSize(),
            Modifier.testTag("jump-latest").semantics {
                contentDescription = name
                role = Role.Button
            },
            enabled,
            CircleShape,
            if (fresh > 0) colors.primaryContainer else colors.surfaceContainerHighest,
            when {
                !enabled -> colors.onSurfaceVariant
                fresh > 0 -> colors.onPrimaryContainer
                else -> colors.onSurface
            },
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    LineIcons.arrowDown,
                    contentDescription = null,
                    Modifier.size(iconSize).graphicsLayer {
                        translationY = 3.dp.toPx() * (1f - arrival)
                    },
                )
            }
        }
        if (fresh > 0) {
            val badge by rememberJumpArrival()
            val label = MaterialTheme.typography.labelSmall
            val room = (touchTarget - iconSize) / 2 + 4.dp
            val fits = with(LocalDensity.current) { label.lineHeight.toDp() <= room }
            val position =
                Modifier.align(Alignment.TopEnd)
                    .then(
                        if (fits) Modifier.offset(y = (-4).dp)
                        else Modifier.offset(x = (-5).dp, y = 3.dp).size(9.dp)
                    )
                    .testTag("jump-badge")
                    .clearAndSetSemantics {}
                    .graphicsLayer {
                        alpha = 0.25f + 0.75f * badge
                        scaleX = 0.5f + 0.5f * badge
                        scaleY = scaleX
                    }
            if (fits)
                Badge(position, colors.primary, colors.onPrimary) {
                    Text(if (fresh > 99) "99+" else "$fresh", maxLines = 1, style = label)
                }
            else Badge(position, colors.primary)
        }
    }
}
