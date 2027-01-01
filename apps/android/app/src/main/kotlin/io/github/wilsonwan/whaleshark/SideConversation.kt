package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.sessions.TimelineRetry
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import io.github.wilsonwan.whaleshark.sessions.TimelineStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.runningFold
import kotlinx.coroutines.launch

/** The questions and answers of a side chat. It stays at its end while the person is there. */
@Composable
internal fun SideConversation(
    store: TimelineStore,
    works: Boolean,
    agent: String,
    source: Connected?,
    chat: SideChatState,
) {
    var marked by rememberMarkedAnswer(store)
    var wanted by chat::wanted
    var lastRevealed by remember(store) { mutableStateOf<String?>(null) }
    val revealed = wanted?.item ?: lastRevealed
    val mode = LocalReading.current.mode
    val position = remember(store) { chat.reading }
    val list = rememberLazyListState(position?.first ?: 0, position?.second ?: 0)
    DisposableEffect(store, list) {
        onDispose {
            chat.reading =
                if (chat.chat?.let { it.id == store.session && !it.deleted } == true)
                    list.firstVisibleItemIndex to list.firstVisibleItemScrollOffset
                else null
        }
    }
    val scope = rememberCoroutineScope()
    val near = with(LocalDensity.current) { 48.dp.roundToPx() }
    var page by remember(store) { mutableStateOf(ConversationPage(TimelineSnapshot())) }
    var opened by rememberSaveable { mutableStateOf<String?>(null) }
    fun atEnd() = list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset <= near
    LaunchedEffect(store, list, mode) {
        store.snapshot
            .runningFold(page) { before, next ->
                ConversationPage(next, before.keys, mode, side = true)
            }
            .drop(1)
            .flowOn(Dispatchers.Default)
            .conflate()
            .collect { next ->
                val newest = page.snapshot.items.lastOrNull()?.seq ?: 0L
                val asked =
                    next.snapshot.items.lastOrNull { it.content is ItemContent.User }?.seq ?: 0L
                if (
                    wanted == null &&
                        page.snapshot.newerUntil == null &&
                        !next.snapshot.detached &&
                        (atEnd() || asked > newest && (newest != 0L || position == null))
                )
                    list.requestScrollToItem(0)
                page = next
            }
    }
    LaunchedEffect(works) { if (atEnd()) list.requestScrollToItem(0) }
    val state = page.snapshot
    LaunchedEffect(store, state.older, state.loadingOlder, state.restoringHistory, state.problem) {
        if (state.older && !state.restoringHistory && !state.loadingOlder && state.problem == null)
            snapshotFlow { list.canScrollForward }.collect { if (!it) store.loadOlder() }
    }
    LaunchedEffect(store, state.newerUntil, state.loadingOlder, state.problem, wanted) {
        if (
            wanted == null &&
                state.newerUntil != null &&
                !state.loadingOlder &&
                state.problem == null
        )
            snapshotFlow { list.canScrollBackward }.collect { if (!it) store.loadNewer() }
    }
    val rows =
        remember(page, works, revealed) {
            page.shown(connected = false, works = works, revealed = revealed).asReversed()
        }
    val shownSnapshot by rememberUpdatedState(state)
    val shown by rememberUpdatedState(rows)
    val working by rememberUpdatedState(works)
    var retryPlace by remember(store) { mutableIntStateOf(0) }
    LaunchedEffect(store, wanted, retryPlace, source) {
        if (source == null) return@LaunchedEffect
        val link = wanted ?: return@LaunchedEffect
        if (store.loadPlace(link.seq) { shownSnapshot }) {
            withFrameNanos {}
            val index = shown.indexOfFirst { it.isAnswer && it.holds(link.item) }
            if (index >= 0 && shownSnapshot.hasAnswer(link)) {
                list.scrollToItem(index + if (working) 1 else 0)
                lastRevealed = link.item
                marked = link.item
            }
        } else if (store.snapshot.value.problem?.retry == TimelineRetry.PAGE) return@LaunchedEffect
        if (chat.machine.link.state.value === source) wanted = null
    }
    val closing = remember(rows, works) { rows.asReversed().closingAnswers(works) }
    val folder = LocalSessionFolder.current.path
    val cache = remember(store, state.cursor?.epoch) { MarkdownCache() }
    Column(Modifier.fillMaxSize()) {
        state.problem?.let { problem ->
            SlimLine(problem.message, "Try again", "retry-side-chat") {
                scope.launch {
                    if (problem.retry == TimelineRetry.PAGE && wanted != null) retryPlace++
                    else if (problem.retry == TimelineRetry.PAGE) store.loadOlder()
                    else if (problem.retry == TimelineRetry.NEWER) store.loadNewer()
                    else store.retrySubscription()
                }
            }
        }
        MessageText {
            LazyColumn(
                Modifier.weight(1f).testTag("side-timeline"),
                list,
                PaddingValues(horizontal = 20.dp, vertical = 8.dp),
                reverseLayout = true,
                verticalArrangement = Arrangement.Top,
            ) {
                if (works)
                    item("working") {
                        val working = page.working
                        val now = LocalServerNow.current
                        WorkingLine(
                            remember(working, page.mode, page.update, folder, now) {
                                working.line(
                                    page.mode,
                                    page.update,
                                    folder,
                                    working?.since ?: now(),
                                )
                            },
                            open = page.steps?.let { { opened = it.key } },
                        )
                    }
                items(
                    rows,
                    key = { it.key },
                    contentType = {
                        if (it.part == RowPart.ITEM) it.item.content::class else it.part
                    },
                ) { row ->
                    QuoteActions(
                        row,
                        agent,
                        state,
                        source,
                        chat::ask,
                        chat.input,
                        { wanted = it },
                    ) {
                        Box(Modifier.answerMark(row, marked)) {
                            ConversationItem(
                                row,
                                agent,
                                cache,
                                open = { opened = it },
                                lastAnswer = row.key in closing,
                            )
                        }
                    }
                }
            }
        }
        if (state.detached)
            Box(Modifier.align(Alignment.End).padding(horizontal = 12.dp)) {
                JumpButton(0, enabled = source != null) {
                    wanted = null
                    list.requestScrollToItem(0)
                    scope.launch { store.returnToLatest() }
                }
            }
    }
    val steps = opened?.let { page.opened(it, rows) }
    if (steps?.part == RowPart.STEPS) MessageText { StepsSheet(steps) { opened = null } }
}
