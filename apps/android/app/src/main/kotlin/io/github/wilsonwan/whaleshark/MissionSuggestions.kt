package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

private val cardWidth = 480.dp
private val cardSide = 18.dp

/** The words of a row keep at least this width, which grows with the size of the text. */
private val wordsWidth = 120.dp
private const val COVERS_CARD = "Another app covers this card. Close it to press here."

internal const val NEWER_HAS_OTHERS = "The others are in a newer card below."
internal const val NEWER_HAS_ALL = "Replaced by a newer card below."

/** How many more lines large text gets for the same words. */
@Composable
internal fun linesFor(lines: Int) =
    if (LocalDensity.current.fontScale > LARGE_TEXT) lines + 1 else lines

@Composable
internal fun LazyListState.suggestionAtFoot(buttonHeight: Int): Boolean {
    val overlaps by
        remember(this, buttonHeight) {
            derivedStateOf {
                val info = layoutInfo
                val foot = info.viewportEndOffset - info.afterContentPadding
                info.visibleItemsInfo.any {
                    it.contentType == RowPart.SUGGESTED &&
                        it.offset < foot &&
                        it.offset + it.size > foot - buttonHeight
                }
            }
        }
    return overlaps
}

/** The threads that the coordinator suggested at this place of the chat. */
@Composable
internal fun SuggestionCard(row: ConversationRow) {
    val suggestions = LocalSuggestions.current ?: return
    val scrolls = LocalChatCards.current?.scrolls ?: { false }
    val card = row.item.id
    val since = row.item.time
    val later = row.later ?: LaterCards()
    val threads = remember(row.item) { row.suggested.distinctBy { it.id } }
    val faces =
        remember(suggestions, threads, later, card, since) {
            threads.map { thread ->
                derivedStateOf { suggestions.face(thread, card, later, since) }
            }
        }
    val rest = remember(suggestions, card) { suggestions.rest(card) }
    rest.Settles()
    Box(
        Modifier.fillMaxWidth()
            .onGloballyPositioned {
                val top = it.positionInWindow().y
                rest.placed(top, top + it.size.height, scrolls())
            }
            .keepHeightOnStart(faces)
            .testTag("item-$card")
            .guarded(rest.guard)
            .semantics { isTraversalGroup = true }
    ) {
        Surface(
            Modifier.padding(vertical = 8.dp).widthIn(max = cardWidth).fillMaxWidth(),
            boxShape,
            LocalLookColors.current.box,
            border = BorderStroke(1.dp, LocalLookColors.current.boxLine),
        ) {
            OnBox { CardContent(suggestions, threads, faces, rest) }
        }
    }
}

@Composable
private fun Modifier.keepHeightOnStart(faces: List<State<SuggestionFace>>): Modifier =
    then(
        remember(faces, LocalDensity.current) {
            val starting by derivedStateOf {
                faces.count {
                    val face = it.value
                    face.act == SuggestionAct.CHANGE ||
                        face.stand == SuggestionStand.STARTING ||
                        face.stand == SuggestionStand.IN_LINE ||
                        face.stand == SuggestionStand.STARTED
                }
            }
            var previous = IntSize.Zero
            var count = 0
            var kept = 0
            Modifier.layout { measurable, constraints ->
                val now = starting
                if (constraints.maxWidth != previous.width || now == 0) kept = 0
                else if (now > count) kept = previous.height
                count = now
                val minimum = kept.coerceIn(constraints.minHeight, constraints.maxHeight)
                val child = measurable.measure(constraints.copy(minHeight = minimum))
                previous = IntSize(child.width, child.height)
                layout(child.width, child.height) { child.place(0, 0) }
            }
        }
    )

@Composable
private fun CardContent(
    suggestions: ChatSuggestions,
    threads: List<ThreadMention>,
    faces: List<State<SuggestionFace>>,
    rest: CardRest,
) {
    val shown by
        remember(faces) {
            derivedStateOf {
                threads.indices.filter { faces[it].value.stand != SuggestionStand.TAKEN }
            }
        }
    SideEffect(shown) { rest.shows(shown) }
    Column(Modifier.padding(top = 12.dp, bottom = 8.dp)) {
        Row(
            Modifier.padding(horizontal = cardSide).padding(bottom = 4.dp),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            val quiet = MaterialTheme.colorScheme.onSurfaceVariant
            Icon(LineIcons.messageSquare, contentDescription = null, Modifier.size(16.dp), quiet)
            Text(
                "Suggested threads",
                Modifier.semantics { heading() },
                color = quiet,
                style = MaterialTheme.typography.labelLarge,
            )
        }
        for (index in shown) key(threads[index].id) {
            SuggestionRow(suggestions, threads[index], faces[index]) {
                suggestions.start(listOf(threads[index].id))
            }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = cardSide)) {
            UnderRows(suggestions, threads, faces, shown)
            if (rest.guard.covered) MessageLine(COVERS_CARD)
            StartAll(suggestions, threads, faces, Modifier.align(Alignment.End))
        }
    }
}

/** What the card says of all its rows, and why something on it had no effect. */
@Composable
private fun UnderRows(
    suggestions: ChatSuggestions,
    threads: List<ThreadMention>,
    faces: List<State<SuggestionFace>>,
    shown: List<Int>,
) {
    val startable by remember(faces) { derivedStateOf { faces.any { it.value.stand.startable } } }
    if (shown.size < threads.size)
        Text(
            if (startable) NEWER_HAS_OTHERS else NEWER_HAS_ALL,
            Modifier.padding(vertical = 8.dp).testTag("suggestions-replaced"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = quietText,
        )
    val here = remember(threads, shown) { shown.map { threads[it].id } }
    for (failure in suggestions.acts.failuresOf(here)) key(failure) {
        SuggestionProblem(suggestions, failure, named = threads.size > 1) { id ->
            faces[shown[here.indexOf(id)]].value.title
        }
    }
    if (suggestions.paused && suggestions.starts)
        ProjectPausedNote(suggestions.machine, suggestions.mission)
}

/** Why something the person pressed had no effect. It comes into view and can be dismissed. */
@Composable
internal fun SuggestionProblem(
    suggestions: ChatSuggestions,
    failure: SuggestionFailure,
    named: Boolean,
    title: (String) -> String,
) {
    val place = remember { BringIntoViewRequester() }
    LaunchedEffect(place) { place.bringIntoView() }
    val about =
        failure.threads.singleOrNull()?.let { revealHidden(title(it).oneLine()).text }
            ?: "${failure.threads.size} threads"
    Row(
        Modifier.fillMaxWidth().bringIntoViewRequester(place).testTag("suggestion-problem"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f)) {
            MessageLine(if (named) "$about: ${failure.words}" else failure.words)
        }
        IconAction(LineIcons.x, "Dismiss", "dismiss-suggestion-problem") {
            suggestions.acts.dismiss(failure)
        }
    }
}

@Composable
private fun StartAll(
    suggestions: ChatSuggestions,
    threads: List<ThreadMention>,
    faces: List<State<SuggestionFace>>,
    modifier: Modifier,
) {
    val startable by
        remember(faces) {
            derivedStateOf {
                threads.indices.filter { faces[it].value.ready }.map { threads[it].id }
            }
        }
    if (startable.size < 2 || !suggestions.starts) return
    Action(
        "Start ${startable.size} threads",
        "start-suggestions",
        modifier.padding(top = 4.dp),
        enabled = suggestions.able,
        look = Look.FILLED,
    ) {
        suggestions.start(startable)
    }
}

private val SuggestionFace.ready
    get() = stand.startable && act == null

private val SuggestionStand.opensTask
    get() =
        when (this) {
            SuggestionStand.SUGGESTED,
            SuggestionStand.FAILED,
            SuggestionStand.STARTING,
            SuggestionStand.IN_LINE,
            SuggestionStand.PUT_AWAY,
            SuggestionStand.UNKNOWN -> true
            else -> false
        }

/** The line below the name, unless it is the one about the thread. */
internal val SuggestionStand.line
    get() =
        when (this) {
            SuggestionStand.IN_LINE -> STARTS_LATER
            SuggestionStand.PUT_AWAY -> PUT_AWAY_LINE
            SuggestionStand.RESOLVED -> "Resolved"
            SuggestionStand.GONE -> NOT_SUGGESTED
            else -> null
        }

internal const val PUT_AWAY_LINE = "Put away"
internal const val NOT_SUGGESTED = "No longer suggested"

@Composable
private fun SuggestionRow(
    suggestions: ChatSuggestions,
    thread: ThreadMention,
    state: State<SuggestionFace>,
    start: () -> Unit,
) {
    LocalChatThreads.current?.let { threads ->
        DisposableEffect(threads, thread.id) { onDispose(threads.show(thread.id)) }
    }
    val face by state
    val stand = face.stand
    val lastLine = remember(thread) { arrayOf(thread.about.orEmpty()) }
    if (stand != SuggestionStand.FAILED && face.about.isNotEmpty()) lastLine[0] = face.about
    val own = stand.line ?: if (stand == SuggestionStand.FAILED) face.about else lastLine[0]
    val line = listOfNotNull(face.place, own.ifBlank { null }).joinToString(" · ")
    val session = face.session
    val press: (() -> Unit)? =
        when {
            stand == SuggestionStand.STARTED -> session?.let { id -> { suggestions.open(id) } }
            stand.opensTask && suggestions.starts -> {
                {
                    suggestions.read(
                        thread.copy(title = face.title, about = lastLine[0].ifEmpty { null })
                    )
                }
            }
            else -> null
        }
    val label =
        remember(face.title, line, stand) {
            val lineSaysIt = stand.line != null
            listOfNotNull(
                    face.title.oneLine(),
                    line.oneLine().ifBlank { null },
                    stand.words.takeUnless { lineSaysIt },
                )
                .joinToString { revealHidden(it).text }
        }
    val canPutAway =
        suggestions.canPutAway &&
            face.act == null &&
            (stand.startable || stand == SuggestionStand.IN_LINE)
    val opens = if (stand == SuggestionStand.STARTED) "Open the thread" else "Read the task"
    BesideOrUnder(
        Modifier.fillMaxWidth()
            .then(
                if (press == null) Modifier
                else
                    Modifier.clickable(
                        role = Role.Button,
                        onClickLabel = opens,
                        onClick = press,
                    )
            )
            .testTag("suggestion-${thread.id}")
            .semantics(mergeDescendants = true) {
                contentDescription = label
                if (canPutAway)
                    customActions =
                        listOf(
                            CustomAccessibilityAction("Put away") {
                                suggestions.putAway(thread.id, true)
                                true
                            }
                        )
            }
            .heightIn(min = touchTarget)
            .keepHeightOnStart(remember(state) { listOf(state) })
            .padding(horizontal = cardSide, vertical = 4.dp),
        { Words(face.title, line, stand) },
        { SuggestionEnd(suggestions, thread, face, start) },
    )
}

@Composable
private fun Words(title: String, line: String, stand: SuggestionStand) {
    val colors = MaterialTheme.colorScheme
    val quiet =
        when (stand) {
            SuggestionStand.STARTED,
            SuggestionStand.PUT_AWAY,
            SuggestionStand.RESOLVED,
            SuggestionStand.GONE -> true
            else -> false
        }
    val failed = stand == SuggestionStand.FAILED
    val normalLines = linesFor(2)
    Column(Modifier.padding(vertical = 4.dp).clearAndSetSemantics {}) {
        Line(
            title,
            if (quiet) colors.onSurfaceVariant else colors.onSurface,
            normalLines,
            MaterialTheme.typography.bodyLarge,
        )
        if (stand == SuggestionStand.SUGGESTED)
            Layout({
                Line(line, colors.onSurfaceVariant, normalLines, quietText)
                Line(STARTS_LATER, colors.onSurfaceVariant, normalLines, quietText)
            }) { (about, waiting), constraints ->
                val words = about.measure(constraints)
                val room = waiting.measure(constraints).height
                layout(words.width, maxOf(words.height, room)) { words.place(0, 0) }
            }
        else if (failed || line.isNotBlank())
            Line(
                line,
                if (failed) colors.error else colors.onSurfaceVariant,
                if (failed) normalLines + 1 else normalLines,
                quietText,
                minLines = if (failed) normalLines else 1,
            )
    }
}

@Composable
private fun Line(text: String, color: Color, maxLines: Int, style: TextStyle, minLines: Int = 1) =
    Text(
        remember(text) { revealHidden(text.oneLine()) },
        color = color,
        inlineContent = marks,
        minLines = minLines,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        style = style,
    )

/** The button of the row, or the sign of what came of it, which takes the same room. */
@Composable
private fun SuggestionEnd(
    suggestions: ChatSuggestions,
    thread: ThreadMention,
    face: SuggestionFace,
    start: () -> Unit,
) {
    val id = thread.id
    val enabled = suggestions.able && face.act == null
    when (face.stand) {
        SuggestionStand.SUGGESTED,
        SuggestionStand.FAILED ->
            if (suggestions.starts)
                Action(
                    if (face.stand == SuggestionStand.FAILED) "Try again" else START_ONE,
                    "start-$id",
                    enabled = enabled,
                    look = Look.TONAL,
                    onClick = start,
                )
        SuggestionStand.PUT_AWAY ->
            if (suggestions.putsAway)
                Action(
                    "Bring back",
                    "bring-back-$id",
                    enabled = suggestions.canPutAway && face.act == null,
                    look = Look.TONAL,
                ) {
                    suggestions.putAway(id, false)
                }
        SuggestionStand.STARTING ->
            InPlaceOfStart(Modifier.pointerInput(Unit) { detectTapGestures {} }) {
                ThreadSign(
                    ThreadState.WORKING,
                    still = !suggestions.connected,
                    Modifier.testTag("starting-$id"),
                )
            }
        SuggestionStand.IN_LINE ->
            InPlaceOfStart {
                ThreadSign(ThreadState.QUEUED, still = true, Modifier.testTag("in-line-$id"))
            }
        SuggestionStand.STARTED ->
            InPlaceOfStart {
                Icon(
                    LineIcons.check,
                    contentDescription = null,
                    Modifier.size(signSize).testTag("started-$id"),
                    MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        else -> Unit
    }
}

private const val START_ONE = "Start"

@Composable
private fun InPlaceOfStart(modifier: Modifier = Modifier, sign: @Composable () -> Unit) =
    Layout(
        {
            Action(START_ONE, "", enabled = false, look = Look.TONAL) {}
            Box { sign() }
        },
        modifier,
    ) { (action, icon), constraints ->
        val place = action.measure(constraints)
        val mark = icon.measure(constraints)
        layout(place.width, place.height) {
            mark.placeRelative((place.width - mark.width) / 2, (place.height - mark.height) / 2)
        }
    }

/** Puts the [end] at the end of the [words], or under them where these would get too narrow. */
@Composable
private fun BesideOrUnder(
    modifier: Modifier,
    words: @Composable () -> Unit,
    end: @Composable () -> Unit,
) =
    Layout(
        {
            Box { words() }
            Box { end() }
        },
        modifier,
    ) { (text, button), constraints ->
        val width = constraints.maxWidth
        val placedEnd = button.measure(Constraints(maxWidth = width))
        val taken = if (placedEnd.width == 0) 0 else placedEnd.width + 12.dp.roundToPx()
        val under =
            taken > 0 &&
                (fontScale > LARGE_TEXT || width - taken < (wordsWidth * fontScale).roundToPx())
        val placedWords = text.measure(Constraints(maxWidth = if (under) width else width - taken))
        val content =
            if (under) placedWords.height + placedEnd.height
            else maxOf(placedWords.height, placedEnd.height)
        val height = maxOf(content, constraints.minHeight)
        layout(width, height) {
            val top = (height - content) / 2
            placedWords.placeRelative(
                0,
                if (under) top else (height - placedWords.height) / 2,
            )
            placedEnd.placeRelative(
                width - placedEnd.width,
                if (under) top + placedWords.height else (height - placedEnd.height) / 2,
            )
        }
    }
