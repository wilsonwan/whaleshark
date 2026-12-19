package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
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

private class OpeningSteps(steps: List<ConversationRow>) {
    private val keys = steps.mapTo(HashSet()) { it.key }
    val progress = Animatable(0f)

    fun forRow(row: ConversationRow) =
        if (row.nested && row.key in keys) progress.asState() else null
}

private class Page(val snapshot: TimelineSnapshot, previousKeys: Set<String> = emptySet()) {
    private val groups = groupSteps(conversationRows(snapshot.items, previousKeys), previousKeys)
    val keys = buildSet {
        for (row in groups) {
            add(row.key)
            row.steps.mapTo(this) { it.key }
        }
    }
    val showStart = snapshot.cursor != null && !snapshot.older

    fun rows(open: Collection<String>) =
        if (open.isEmpty()) groups
        else groups.flatMap { if (it.key in open) listOf(it) + it.steps else listOf(it) }

    fun end(open: Collection<String>) = rows(open).size + if (showStart) 1 else 0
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

private fun LazyListState.nearBottom(threshold: Int): Boolean {
    if (!canScrollForward) return true
    val info = layoutInfo
    val last = info.visibleItemsInfo.lastOrNull() ?: return true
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
    showLoading: Boolean,
    reopen: () -> Unit,
) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val threshold = with(LocalDensity.current) { 48.dp.roundToPx() }
    var page by remember(store) { mutableStateOf(Page(TimelineSnapshot())) }
    var open by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var opening by remember(store) { mutableStateOf<OpeningSteps?>(null) }
    opening?.let { steps ->
        LaunchedEffect(steps) {
            steps.progress.animateTo(1f, disclosureMotion)
            opening = null
        }
    }
    fun toggle(row: ConversationRow) {
        if (row.key in open) open -= row.key
        else {
            open += row.key
            if (ValueAnimator.areAnimatorsEnabled()) opening = OpeningSteps(row.steps)
        }
    }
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
                    list.requestScrollToItem(next.end(open))
                    returning = false
                }
            }
    }
    val displayed = page
    val state = displayed.snapshot
    val rows = remember(displayed, open) { displayed.rows(open) }
    val end = rows.size + if (displayed.showStart) 1 else 0
    val lifecycle = LocalLifecycleOwner.current.lifecycle.currentStateFlow
    val window = LocalWindowInfo.current
    val activity = LocalActivity.current as? MainActivity
    fun uncovered() = window.isWindowFocused && activity?.covers == 0
    val phase by lifecycle.collectAsState()
    val source = machine.link.state.collectAsState().value as? Connected
    val cursor = state.cursor
    val expectedItems = end + 1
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
    LaunchedEffect(canFetch, state.problem, state.loadingOlder, end) {
        if (canFetch && state.problem == null && !state.loadingOlder) {
            snapshotFlow {
                list.layoutInfo.totalItemsCount == end + 1 && !list.canScrollBackward
            }
                .collect { if (it) store.loadOlder() }
        }
    }
    if (state.loadingOlder)
        LinearProgressIndicator(Modifier.fillMaxWidth().testTag("timeline-loading"))
    else if (showLoading && connected && state.cursor == null && state.problem == null)
        LoadingConversation()
    state.problem?.let { failure ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(failure.message, Modifier.weight(1f), color = MaterialTheme.colorScheme.error)
            Action(
                "Try again",
                "retry-timeline",
                enabled = if (failure.retry == TimelineRetry.PAGE) canFetch else connected,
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
                if ((height == 0 || next < height) && following && !page.snapshot.detached)
                    list.requestScrollToItem(page.end(open))
                else following = atEnd
                height = next
            }
    }
    val spoken = machine.composer?.takeIf { it.id == store.session }?.spokenSent ?: 0
    LaunchedEffect(spoken) {
        if (spoken == 0) return@LaunchedEffect
        if (state.detached) {
            returning = true
            store.returnToLatest()
        } else list.requestScrollToItem(page.end(open))
    }
    LaunchedEffect(near, state.cursor?.epoch, state.appended) {
        if (near) seen = state.appended
    }
    Box(Modifier.fillMaxSize()) {
        MessageText {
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
                            Modifier.fillMaxWidth().padding(vertical = 12.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                            style = MaterialTheme.typography.labelMedium,
                        )
                        if (state.current && rows.isEmpty())
                            Quiet(LineIcons.messagesSquare, "No messages yet.")
                    }
                items(rows, key = { it.key }, contentType = { it.item.content::class }) { row ->
                    ConversationItem(
                        row,
                        agent,
                        cache,
                        openPage,
                        row.key in open,
                        { toggle(row) },
                        opening?.forRow(row),
                    ) {
                        if (near && !page.snapshot.detached)
                            list.requestScrollToItem(page.end(open))
                    }
                }
                item { Spacer(Modifier.height(0.dp)) }
            }
        }
        if (state.detached || !near && !returning) {
            val fresh = if (state.detached) 0 else (state.appended - seen).coerceAtLeast(0)
            JumpButton(
                fresh,
                !state.detached || connected,
                Modifier.align(Alignment.BottomEnd).padding(end = 20.dp, bottom = 12.dp),
            ) {
                if (state.detached) {
                    returning = true
                    scope.launch { store.returnToLatest() }
                } else list.requestScrollToItem(page.end(open))
            }
        }
    }
}

@Composable
private fun rememberJumpArrival(): State<Float> {
    val progress = remember { Animatable(if (ValueAnimator.areAnimatorsEnabled()) 0f else 1f) }
    LaunchedEffect(progress) { progress.animateTo(1f, tween(180, easing = LinearOutSlowInEasing)) }
    return progress.asState()
}

@Composable
private fun JumpButton(fresh: Long, enabled: Boolean, modifier: Modifier, jump: () -> Unit) {
    val name = if (fresh > 0) "Jump to latest, $fresh new" else "Jump to latest"
    val arrival by rememberJumpArrival()
    BadgedBox(
        badge = {
            if (fresh > 0) {
                val badge by rememberJumpArrival()
                Badge(
                    Modifier.clearAndSetSemantics {}
                        .graphicsLayer {
                            alpha = 0.25f + 0.75f * badge
                            scaleX = 0.5f + 0.5f * badge
                            scaleY = scaleX
                        },
                    MaterialTheme.colorScheme.primary,
                    MaterialTheme.colorScheme.onPrimary,
                ) {
                    Text(if (fresh > 99) "99+" else "$fresh")
                }
            }
        },
        modifier.graphicsLayer {
            compositingStrategy = CompositingStrategy.ModulateAlpha
            alpha = 0.25f + 0.75f * arrival
            translationY = 6.dp.toPx() * (1f - arrival)
        },
    ) {
        Surface(
            jump,
            Modifier.size(48.dp).testTag("jump-latest").semantics {
                contentDescription = name
                role = Role.Button
            },
            enabled,
            CircleShape,
            MaterialTheme.colorScheme.surfaceContainerHigh,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            shadowElevation = 3.dp,
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    LineIcons.arrowDown,
                    contentDescription = null,
                    Modifier.size(22.dp),
                    tint =
                        if (fresh > 0) MaterialTheme.colorScheme.primary
                        else LocalContentColor.current,
                )
            }
        }
    }
}
