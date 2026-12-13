package io.github.wilsonwan.whaleshark

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.sessions.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.runningFold
import kotlinx.coroutines.launch

private class Page(val snapshot: TimelineSnapshot, previousKeys: Set<String> = emptySet()) {
    val rows = conversationRows(snapshot.items, previousKeys)
    val keys = rows.mapTo(hashSetOf()) { it.item.id }
    val showStart = snapshot.cursor != null && !snapshot.older
    val end = rows.size + if (showStart) 1 else 0
}

@Composable
internal fun LoadingPage() {
    LinearProgressIndicator(Modifier.fillMaxWidth().testTag("timeline-loading"))
}

private fun LazyListState.nearBottom(threshold: Int): Boolean {
    if (!canScrollForward) return true
    val info = layoutInfo
    val last = info.visibleItemsInfo.lastOrNull() ?: return true
    // The final spacer is a scroll target, including when the last reply is taller than the screen.
    return last.index >= info.totalItemsCount - 2 &&
        last.offset + last.size - info.viewportEndOffset <= threshold
}

@Composable
internal fun Conversation(
    store: TimelineStore,
    session: EntityData.Session,
    agent: String,
    connected: Boolean,
    epoch: String?,
    openPage: (ItemContent.Page) -> Unit,
    machine: MachineSessions,
    reopen: () -> Unit,
) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val threshold = with(LocalDensity.current) { 48.dp.roundToPx() }
    var page by remember(store) { mutableStateOf(Page(TimelineSnapshot())) }
    var following by rememberSaveable { mutableStateOf(true) }
    val near by
        remember(list, threshold) {
            derivedStateOf {
                if (list.layoutInfo.totalItemsCount == 0) following else list.nearBottom(threshold)
            }
        }
    var returning by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(store, list) {
        store.snapshot
            .runningFold(Page(TimelineSnapshot())) { previous, snapshot ->
                Page(snapshot, previous.keys)
            }
            .drop(1)
            .flowOn(Dispatchers.Default)
            .conflate()
            .collect { next ->
                val old = page.snapshot
                val fresh = next.snapshot
                val follow = returning || near
                page = next
                if (
                    follow &&
                        !fresh.detached &&
                        fresh.cursor != null &&
                        (old.items !== fresh.items || returning)
                ) {
                    list.requestScrollToItem(next.end)
                    returning = false
                }
            }
    }
    val displayed = page
    val state = displayed.snapshot
    val lifecycle = LocalLifecycleOwner.current.lifecycle.currentStateFlow
    val window = LocalWindowInfo.current
    val activity = LocalActivity.current as? MainActivity
    fun uncovered() = window.isWindowFocused && activity?.covers == 0
    val phase by lifecycle.collectAsState()
    val source = machine.link.state.collectAsState().value as? Connected
    val cursor = state.cursor
    val expectedItems = displayed.end + 1
    val latest by
        remember(list, expectedItems) {
            derivedStateOf {
                !list.canScrollForward && list.layoutInfo.totalItemsCount == expectedItems
            }
        }
    if (
        connected &&
            uncovered() &&
            source != null &&
            phase == Lifecycle.State.RESUMED &&
            session.unread &&
            latest &&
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
                        latest &&
                        machine.page == null
                }
            onDispose(hide)
        }
    }
    val canFetch =
        connected &&
            state.older &&
            (state.current || state.detached) &&
            state.cursor?.epoch == epoch
    LaunchedEffect(canFetch, state.problem, state.loadingOlder, displayed.end) {
        if (canFetch && state.problem == null && !state.loadingOlder) {
            snapshotFlow {
                list.layoutInfo.totalItemsCount == displayed.end + 1 && !list.canScrollBackward
            }
                .collect { if (it) store.loadOlder() }
        }
    }
    if (state.loadingOlder || connected && state.cursor == null && state.problem == null)
        LoadingPage()
    state.problem?.let { failure ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(failure.message, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
            Action(
                "Try again",
                "retry-timeline",
                if (failure.retry == TimelineRetry.PAGE) canFetch else connected,
            ) {
                when (failure.retry) {
                    TimelineRetry.PAGE -> scope.launch { store.loadOlder() }
                    TimelineRetry.SUBSCRIBE -> scope.launch { store.retrySubscription() }
                    TimelineRetry.REOPEN -> reopen()
                }
            }
        }
    }
    if (state.cursor == null && state.items.isEmpty()) return
    val cache = remember(store, state.cursor?.epoch) { MarkdownCache() }
    var seen by rememberSaveable(state.cursor?.epoch) { mutableLongStateOf(0) }
    LaunchedEffect(list, state.cursor?.epoch) {
        var height = 0
        snapshotFlow { list.layoutInfo.viewportSize.height to near }
            .collect { (next, atEnd) ->
                if (next < height && following && !page.snapshot.detached)
                    list.requestScrollToItem(page.end)
                else following = atEnd
                height = next
            }
    }
    LaunchedEffect(near, state.cursor?.epoch, state.appended) {
        if (near) seen = state.appended
    }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.fillMaxSize().padding(horizontal = 16.dp).testTag("timeline"),
            state = list,
        ) {
            if (displayed.showStart)
                item {
                    val date =
                        DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM)
                            .withZone(ZoneId.systemDefault())
                    Text(
                        "Started ${date.format(Instant.ofEpochMilli(session.created))}",
                        style = MaterialTheme.typography.labelMedium,
                    )
                    if (state.current && displayed.rows.isEmpty()) Text("No messages yet.")
                }
            items(displayed.rows, key = { it.item.id }) { row ->
                ConversationItem(row, agent, cache, openPage) {
                    if (near && !page.snapshot.detached) list.requestScrollToItem(page.end)
                }
            }
            item { Spacer(Modifier.height(0.dp)) }
        }
        if (state.detached || !near && !returning) {
            Surface(Modifier.align(Alignment.BottomCenter), shape = MaterialTheme.shapes.large) {
                val label =
                    if (state.detached) "Jump to latest"
                    else "Jump to latest (${(state.appended - seen).coerceAtLeast(0)})"
                Action(label, "jump-latest", !state.detached || connected) {
                    if (state.detached) {
                        returning = true
                        scope.launch { store.returnToLatest() }
                    } else list.requestScrollToItem(page.end)
                }
            }
        }
    }
}
