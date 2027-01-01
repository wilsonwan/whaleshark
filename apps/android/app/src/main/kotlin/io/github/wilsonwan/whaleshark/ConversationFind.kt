package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.selectAll
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

internal data class FindPlace(val hit: TimelineHit, val offset: Int, val moves: Int) {
    fun sameJump(other: FindPlace?) =
        other != null &&
            moves == other.moves &&
            hit.item == other.hit.item &&
            hit.seq == other.hit.seq &&
            offset == other.offset
}

internal fun TimelineHit.matches(item: TimelineItem, query: String, offset: Int = 0): Boolean {
    if (this.item != item.id || seq != item.seq || rev > item.rev) return false
    if (rev == item.rev) return offset < count
    return query.isNotEmpty() &&
        timelineWords(item).sumOf { occurrences(it, query).count() } > offset
}

internal class ConversationFind(val session: String, val writing: Boolean) {
    val field = TextFieldState()
    var query by mutableStateOf("")
        private set

    var focus by mutableIntStateOf(0)
    var attempt by mutableIntStateOf(0)
    var incomplete by mutableStateOf(false)
    var searching by mutableStateOf(false)
    var hits by mutableStateOf<List<TimelineHit>>(emptyList())
        private set

    var index by mutableIntStateOf(0)
        private set

    private var moves by mutableIntStateOf(0)
    val total by derivedStateOf { hits.sumOf { it.count } }
    val current by derivedStateOf {
        var i = index
        val hit = hits.firstOrNull {
            if (i < it.count) true
            else {
                i -= it.count
                false
            }
        }
        hit?.let { FindPlace(it, i, moves) }
    }

    fun selectQuery() {
        field.edit { selectAll() }
        focus++
    }

    fun edit(text: String) {
        if (text == query) return
        query = text
        hits = emptyList()
        index = 0
        incomplete = false
        searching = archiveQuery(text) != null && fitsArchiveQuery(text)
    }

    fun move(delta: Int) {
        if (total == 0) return
        index = (index + delta + total) % total
        moves++
    }

    suspend fun scan(machine: MachineSessions, connection: Connected, plan: List<PlanStep>) {
        val query = archiveQuery(this.query) ?: return
        if (!fitsArchiveQuery(query)) return
        delay(120)
        val pages = mutableListOf<List<TimelineHit>>()
        var before: Long? = null
        do {
            val reply = machine.actions.timelineFind(connection, session, query, before)
            val result = (reply as? SessionResult.Success)?.value
            val next = result?.before
            if (result == null || before != null && next != null && next >= before) {
                searching = false
                incomplete = true
                return
            }
            pages.add(result.matches)
            before = next
        } while (before != null)
        val found = pages.asReversed().flatten().toMutableList()
        plan.forEachIndexed { i, step ->
            val count = occurrences(step.text, query).count()
            if (count > 0) found.add(TimelineHit("", -i.toLong(), 0, count))
        }
        if (field.text.toString() != query || machine.connection !== connection) return
        val keep = current
        val at = found.indexOfFirst {
            keep != null &&
                keep.hit.item == it.item &&
                keep.hit.seq == it.seq &&
                keep.offset < it.count
        }
        hits = found
        index = if (at < 0) 0 else found.take(at).sumOf { it.count } + keep!!.offset
        searching = false
    }
}

@Composable
internal fun ConversationFindBar(find: ConversationFind, plan: List<PlanStep>, close: () -> Unit) {
    BackHandler(onBack = close)
    val focus = remember { FocusRequester() }
    LaunchedEffect(find, find.focus) { focus.requestFocus() }
    LaunchedEffect(find) { snapshotFlow { find.field.text.toString() }.collect { find.edit(it) } }
    fun move(delta: Int) {
        find.move(delta)
        focus.requestFocus()
    }
    val canMove = find.total > 0
    val query = find.query
    Row(
        Modifier.fillMaxWidth().padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicTextField(
            find.field,
            Modifier.weight(1f)
                .heightIn(min = 48.dp)
                .testTag("find-query")
                .semantics { contentDescription = "Find in conversation" }
                .focusRequester(focus)
                .onPreviewKeyEvent {
                    if (it.type != KeyEventType.KeyDown) false
                    else
                        when (it.key) {
                            Key.Enter -> {
                                move(if (it.isShiftPressed) -1 else 1)
                                true
                            }
                            Key.Escape -> {
                                close()
                                true
                            }
                            else -> false
                        }
                },
            lineLimits = TextFieldLineLimits.SingleLine,
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = LocalContentColor.current),
            cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            onKeyboardAction = { move(1) },
            decorator = { input ->
                Box(contentAlignment = Alignment.CenterStart) {
                    if (query.isEmpty())
                        Text("Find", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    input()
                }
            },
        )
        val number = if (canMove) find.index + 1 else 0
        Text(
            if (find.searching) "Searching…" else "$number/${find.total}",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            style = MaterialTheme.typography.labelMedium,
        )
        IconButton({ move(-1) }, Modifier.size(48.dp), enabled = canMove) {
            Icon(LineIcons.arrowUp, "Previous match")
        }
        IconButton({ move(1) }, Modifier.size(48.dp), enabled = canMove) {
            Icon(LineIcons.arrowDown, "Next match")
        }
        IconButton(close, Modifier.size(48.dp)) { Icon(LineIcons.x, "Close Find") }
    }
    if (!fitsArchiveQuery(query)) MessageLine("Enter at most 200 characters.")
    if (find.incomplete)
        Row(verticalAlignment = Alignment.CenterVertically) {
            MessageLine("Search incomplete.")
            TextButton({
                find.attempt++
                focus.requestFocus()
            }) {
                Text("Retry")
            }
        }
    val place = find.current ?: return
    if (place.hit.seq > 0) return
    val step = -place.hit.seq.toInt()
    val words = plan.getOrNull(step)?.text ?: return
    Column(
        Modifier.heightIn(max = 120.dp)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 12.dp)
    ) {
        Text("Plan · ${step + 1}", style = MaterialTheme.typography.labelSmall)
        key(step) { FoundWords(listOf(words), query, place) }
    }
}

@Composable
internal fun Modifier.findCard(active: Boolean): Modifier {
    val colors = LocalWhalesharkColors.current
    return border(
        if (active) 3.dp else 2.dp,
        colors[if (active) ColorTokens.mark else ColorTokens.findYellow],
    )
}

@Composable
internal fun FoundWords(parts: List<String>, query: String, place: FindPlace?) {
    val offset = place?.offset ?: -1
    val colors = LocalWhalesharkColors.current
    val yellow = colors[ColorTokens.findYellow]
    val orange = colors[ColorTokens.mark]
    val ink = colors[ColorTokens.markFg]
    val (marked, start) =
        remember(parts, query, offset, yellow, orange, ink) {
            var index = 0
            var selected = -1
            val text = buildAnnotatedString {
                parts.forEachIndexed { part, words ->
                    if (part > 0) append("\n")
                    val base = length
                    append(words)
                    for (match in occurrences(words, query)) {
                        val current = index++ == offset
                        val at = base + match
                        if (current) selected = at
                        addStyle(
                            SpanStyle(color = ink, background = if (current) orange else yellow),
                            at,
                            at + query.length,
                        )
                    }
                }
            }
            text to selected
        }
    val reveal = remember { BringIntoViewRequester() }
    var layout by remember(marked) { mutableStateOf<TextLayoutResult?>(null) }
    val outline = MaterialTheme.colorScheme.onSurface
    Text(
        marked,
        Modifier.fillMaxWidth().bringIntoViewRequester(reveal).drawWithContent {
            drawContent()
            if (start >= 0)
                layout?.let {
                    drawPath(
                        it.getPathForRange(start, start + query.length),
                        outline,
                        style = Stroke(1.dp.toPx()),
                    )
                }
        },
        onTextLayout = { layout = it },
    )
    val target by rememberUpdatedState(if (start >= 0) layout?.getBoundingBox(start) else null)
    LaunchedEffect(query, offset, place?.moves) {
        if (offset >= 0) reveal.bringIntoView(snapshotFlow { target }.filterNotNull().first())
    }
}

internal fun List<ConversationRow>.withMatches(
    items: List<TimelineItem>,
    hits: List<TimelineHit>,
    query: String,
): List<ConversationRow> {
    if (hits.isEmpty()) return this
    val byId = hits.associateBy { it.item }
    val found = items.filter { byId[it.id]?.matches(it, query) == true }
    val ids = found.mapTo(mutableSetOf()) { it.id }
    val indexed = items.associateBy { it.id }
    val rows = mutableListOf<ConversationRow>()
    var next = 0
    fun insert(until: Long) {
        while (next < found.size && found[next].seq <= until) {
            val item = found[next++]
            rows.add(ConversationRow(item, key = "find-${item.id}"))
        }
    }
    for (row in this) {
        val parts = row.markdown?.revisions.orEmpty()
        if (parts.size > 1 && parts.any { it.first in ids }) {
            for ((id, rev) in parts) {
                val item = indexed[id] ?: continue
                insert(item.seq)
                if (id in ids) continue
                val agent = item.content as? ItemContent.Agent ?: continue
                val source = MarkdownSource(id, listOf(id to rev), agent.text, agent.streaming)
                rows.add(ConversationRow(item, source))
            }
            continue
        }
        insert(row.item.seq)
        if (row.part == RowPart.ITEM && row.item.id in ids) continue
        if (row.steps.none { it.id in ids }) rows.add(row)
        else {
            val rest = row.steps.filterNot { it.id in ids }
            if (rest.isNotEmpty()) rows.add(row.copy(item = rest.first(), steps = rest))
        }
    }
    insert(Long.MAX_VALUE)
    return rows
}
