package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

private const val TOO_LARGE = "The pinned list is too large to save this order."
private const val CHANGED = "The session list changed. Check the pins and try again."

internal class PinBoard(sources: List<HomeSource>, val now: Long, saved: List<String>) {
    val order = sources.filter { it.directory.cursor != null }.pinOrder(saved)
    val computers = sources.associateBy { it.id }
    private val across = sources.across()
    val all = sources.flatMap { source ->
        source.directory
            .sessions()
            .filter { it.session.parent == null }
            .map {
                HomeRow(source.id, it)
            }
    }
    private val listed =
        all.filter {
                val source = computers.getValue(it.connection)
                val session = it.row.session
                it.connection in order.servers &&
                    source.sessions != null &&
                    source.directory.cursor != null &&
                    across.above(it.at)?.isEmpty() == true &&
                    !session.move.blocksWriting &&
                    session.section(now) in listOf(Section.SESSIONS, Section.NEEDS_YOU)
            }
            .distinctBy { order.servers.getValue(it.connection) to it.row.id }
    val rows = listed.associateBy { it.key }
    val pins = listed.filter { it.row.session.pinnedAt != null }.sortedWith(order.comparator)
    val active =
        listed
            .filter { it.row.session.pinnedAt == null }
            .sortedByDescending { it.row.session.movedAt }

    fun target(row: HomeRow) = computers.getValue(row.connection).target(row.row, now)

    fun live(row: HomeRow, latest: PinBoard, newlyPinned: Boolean = false): HomeRow? {
        val target = target(row) ?: return null
        val current = latest.computers[row.connection] ?: return null
        val server = order.servers[row.connection] ?: return null
        if (
            target.machine !== current.sessions ||
                target.connection !== current.connected ||
                latest.order.servers[row.connection] != server ||
                row.key !in latest.rows ||
                target.machine.moving.busy(row.row.id)
        )
            return null
        val directory = target.directory() ?: return null
        if (directory.server != null && directory.server != server) return null
        val live = directory.session(row.row.id)?.let(directory::sessionRow) ?: return null
        val session = live.session
        if (
            !live.sameSession(row.row) ||
                session.move.blocksWriting ||
                session.startedBy != row.row.session.startedBy ||
                session.section(latest.now) != target.section ||
                (if (newlyPinned) session.pinnedAt == null
                else session.pinnedAt != row.row.session.pinnedAt)
        )
            return null
        return row.copy(row = live)
    }
}

internal data class PinDrop(val anchor: HomeRow?, val after: Boolean = false)

private class PinChange(val row: HomeRow, val pinned: Boolean)

@Composable
internal fun ArrangeSessions(
    sources: List<HomeSource>,
    now: Long,
    batch: ListResult?,
    close: () -> Unit,
) {
    val reading = LocalReading.current
    val saved = reading.sessionPinOrder
    val board = remember(sources, now, saved) { PinBoard(sources, now, saved) }
    val latest by rememberUpdatedState(board)
    val list = rememberLazyListState()
    var failure by remember { mutableStateOf<String?>(null) }
    var changed by remember { mutableStateOf<PinChange?>(null) }
    var message by remember { mutableStateOf("") }
    var focus by remember { mutableStateOf<String?>(null) }

    fun performMove(before: PinBoard, row: HomeRow, drop: PinDrop?) {
        failure = null
        message = ""
        val target = before.target(row) ?: return
        val actions = target.machine.rowActions
        val fresh = row.row.session.pinnedAt == null
        val anchor = drop?.anchor
        if (anchor?.key == row.key) return
        fun valid() =
            before.live(row, latest) != null &&
                (anchor == null || before.live(anchor, latest) != null) &&
                before.order.saved == reading.sessionPinOrder

        fun refresh() {
            failure = CHANGED
            for (id in setOfNotNull(row.connection, anchor?.connection)) {
                val machine = latest.computers[id]?.sessions ?: continue
                machine.scope.launch {
                    try {
                        machine.link.directory.refresh()
                    } catch (_: CallException) {
                        failure = "Could not refresh the session list."
                    }
                }
            }
        }

        if (!valid()) return refresh()
        val rest = before.pins.filter { it.key != row.key }
        val position =
            if (drop == null || anchor == null) 0
            else rest.indexOf(anchor) + if (drop.after) 1 else 0
        val restore =
            sources.mapNotNull { source ->
                source.sessions?.rowActions?.done?.let { HomeRow(source.id, it.row) }
            } + batch?.restorablePins.orEmpty()
        fun move(moving: HomeRow) =
            before.order.move(before.all, before.pins, moving, position, restore)

        if (drop != null && fresh) {
            val minimum = row.copy(row = row.row.copy(session = row.row.session.copy(pinnedAt = 0)))
            val keys = move(minimum) ?: return
            if (!Settings.canOrderSessions(keys)) {
                failure = TOO_LARGE
                return
            }
        }

        fun save() {
            val live = before.live(row, latest, fresh)
            if (
                live == null ||
                    (anchor != null && before.live(anchor, latest) == null) ||
                    before.order.saved != reading.sessionPinOrder
            )
                return refresh()
            val keys = move(live) ?: return
            if (!reading.arrangeSessions(keys)) {
                failure = TOO_LARGE
                return
            }
            changed = PinChange(live, true)
        }

        if (drop != null && !fresh) save()
        else
            actions.choose(
                target,
                if (fresh) RowAction.PIN else RowAction.UNPIN,
                stillValid = ::valid,
            ) { success ->
                if (!success && !valid()) refresh()
                else if (!success) failure = actions.failure ?: CHANGED
                else if (drop != null) save() else changed = PinChange(row, fresh)
            }
    }

    LaunchedEffect(changed, board) {
        val change = changed ?: return@LaunchedEffect
        val section = if (change.pinned) board.pins else board.active
        val index = section.indexOfFirst { it.key == change.row.key }
        if (index < 0) return@LaunchedEffect
        val label = if (change.pinned) "Pinned" else "Active"
        val item = index + if (change.pinned) 1 else board.pins.size + 2
        if (list.layoutInfo.visibleItemsInfo.none { it.key == change.row.key })
            list.scrollToItem(item)
        message = "${change.row.row.title}, $label, ${index + 1} of ${section.size}"
        focus = change.row.key
        changed = null
    }

    Dialog(close, DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().testTag("arrange-page")) {
            Column {
                Row(
                    Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "Arrange sessions",
                        Modifier.weight(1f),
                        style = MaterialTheme.typography.titleLarge,
                    )
                    IconAction(LineIcons.x, "Close", "close-arrange", onClick = close)
                }
                Text(
                    "Drag a handle to Pinned or tap a row for actions. Dropping saves the order.",
                    Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                    style = MaterialTheme.typography.bodyMedium,
                )
                val drag = rememberPinDrag(list, board, ::performMove)
                val line = drag.destination()
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    LazyColumn(
                        Modifier.fillMaxSize().testTag("arrange-list").pinHandles(drag),
                        state = list,
                    ) {
                        fun section(title: String, rows: List<HomeRow>, pinned: Boolean) {
                            item(title) {
                                Column(Modifier.fillMaxWidth().padding(16.dp)) {
                                    Text(
                                        "$title (${rows.size})",
                                        Modifier.semantics { heading() },
                                        style = MaterialTheme.typography.titleMedium,
                                    )
                                    if (pinned && rows.isEmpty()) Text("Drop here to pin")
                                }
                            }
                            itemsIndexed(rows, key = { _, row -> row.key }) { index, row ->
                                val actions =
                                    buildMap<String, () -> Unit> {
                                        put(if (pinned) "Unpin" else "Pin") {
                                            performMove(board, row, null)
                                        }
                                        if (pinned && index > 0)
                                            put("Move up") {
                                                performMove(board, row, PinDrop(rows[index - 1]))
                                            }
                                        if (pinned && index < rows.lastIndex)
                                            put("Move down") {
                                                performMove(
                                                    board,
                                                    row,
                                                    PinDrop(rows[index + 1], true),
                                                )
                                            }
                                    }
                                PinRow(
                                    row,
                                    board.computers.getValue(row.connection).name,
                                    focus == row.key,
                                    actions,
                                ) {
                                    focus = null
                                }
                            }
                        }
                        section("Pinned", board.pins, true)
                        section("Active", board.active, false)
                    }
                    PinPreview(drag, line)
                }
                for (source in sources) key(source.id) {
                    val actions = source.sessions?.rowActions
                    if (actions?.failure != failure) RowFailure(actions)
                }
                val status = failure ?: message
                if (status.isNotEmpty())
                    Text(
                        status,
                        Modifier.padding(12.dp).semantics { liveRegion = LiveRegionMode.Polite },
                        color =
                            if (failure != null) MaterialTheme.colorScheme.error
                            else MaterialTheme.colorScheme.primary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                val last =
                    sources
                        .mapNotNull { it.sessions }
                        .filter {
                            it.rowActions.done?.action in listOf(RowAction.PIN, RowAction.UNPIN)
                        }
                        .maxByOrNull { it.rowActions.done?.order ?: 0 }
                val done = last?.rowActions?.done
                if (last != null && done != null)
                    TextButton(
                        onClick = {
                            val row = board.rows["${last.machineId}/${done.row.id}"]
                            if (row != null)
                                changed = PinChange(row, done.action == RowAction.UNPIN)
                            message = ""
                            last.rowActions.undo()
                        },
                        modifier = Modifier.testTag("arrange-undo"),
                        enabled = last.connection === done.connection,
                    ) {
                        Text("Undo")
                    }
            }
        }
    }
}

@Composable
private fun PinRow(
    row: HomeRow,
    computer: String,
    focus: Boolean,
    actions: Map<String, () -> Unit>,
    focused: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    val requester = remember { FocusRequester() }
    if (focus)
        LaunchedEffect(Unit) {
            requester.requestFocus()
            focused()
        }
    Box {
        Row(
            Modifier.fillMaxWidth()
                .height(60.dp)
                .testTag("arrange-${row.key}")
                .focusRequester(requester)
                .clickable(onClickLabel = "Actions") { menu = true }
                .semantics {
                    customActions = actions.map { (name, act) ->
                        CustomAccessibilityAction(name) {
                            act()
                            true
                        }
                    }
                }
                .padding(start = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(row.row.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    "${row.row.project} · $computer",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Box(
                Modifier.size(pinHandleSize).testTag("handle-${row.key}"),
                contentAlignment = Alignment.Center,
            ) {
                Icon(LineIcons.gripVertical, null)
            }
        }
        RoundMenu(menu, { menu = false }) {
            for ((name, act) in actions) DropdownMenuItem(
                text = { Text(name) },
                onClick = {
                    menu = false
                    act()
                },
            )
        }
    }
}
