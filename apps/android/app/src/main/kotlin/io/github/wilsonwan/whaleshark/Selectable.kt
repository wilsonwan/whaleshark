package io.github.wilsonwan.whaleshark

import android.content.Context
import android.view.KeyEvent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.contextmenu.provider.LocalTextContextMenuToolbarProvider
import androidx.compose.foundation.text.contextmenu.provider.TextContextMenuDataProvider
import androidx.compose.foundation.text.contextmenu.provider.TextContextMenuProvider
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.text.selection.SelectionState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.neverEqualPolicy
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlin.math.roundToInt
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay

/** Puts words into the message box, or null where there is none to take them. */
internal val LocalAsk = staticCompositionLocalOf<((String, String?) -> Unit)?> { null }

internal class QuoteActions(val ask: (Excerpt) -> Unit, val aside: ((Excerpt) -> Unit)?)

@Composable
internal fun MachineSessions.quoteActions(id: String, close: () -> Unit = {}): QuoteActions? {
    val box = composer?.takeIf { it.id == id } ?: return null
    val session = box.session()?.takeIf { it.archivedAt == null } ?: return null
    val connected = connection ?: return null
    val side = connected.offersSideChat(session, agents.agent(connected, session.agent))
    return remember(box, side, close) {
        QuoteActions(
            {
                box.ask(it)
                close()
            },
            if (!side) null
            else
                { excerpt ->
                    askAside(id, excerpt)
                    close()
                },
        )
    }
}

internal val LocalQuotes = staticCompositionLocalOf<QuoteActions?> { null }

private class SelectionBarProvider : TextContextMenuProvider {
    var shown by mutableStateOf<TextContextMenuDataProvider?>(null)
        private set

    override suspend fun showTextContextMenu(dataProvider: TextContextMenuDataProvider) {
        shown = dataProvider
        try {
            awaitCancellation()
        } finally {
            if (shown === dataProvider) shown = null
        }
    }
}

/** Lets a person select words in the [content], with a bar for what to do with them. */
@Composable
internal fun Selectable(
    modifier: Modifier = Modifier,
    source: ((List<AnnotatedString>) -> String?)? = null,
    read: ((ReadingStart) -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    var feedback by remember { mutableStateOf<String?>(null) }
    if (feedback != null)
        LaunchedEffect(feedback) {
            delay(2000)
            feedback = null
        }
    val selection = remember { SelectionState() }
    val bar = remember { SelectionBarProvider() }
    val context = LocalContext.current
    var place by remember { mutableStateOf<LayoutCoordinates?>(null, neverEqualPolicy()) }
    CompositionLocalProvider(LocalTextContextMenuToolbarProvider provides bar) {
        Box(
            modifier
                .onPreviewKeyEvent {
                    selection.copyVerbatim(it.nativeKeyEvent, context) { feedback = it }
                }
                .onGloballyPositioned { place = it }
                .semantics {
                    feedback?.let {
                        liveRegion = LiveRegionMode.Polite
                        stateDescription = it
                    }
                }
        ) {
            SelectionContainer(selection) { content() }
            val shown = bar.shown
            val within = place?.takeIf { it.isAttached }
            if (shown != null && within != null)
                SelectionBar(shown.contentBounds(within), selection, source, read) {
                    feedback = it
                }
        }
    }
}

private fun SelectionState.copyVerbatim(
    key: KeyEvent,
    context: Context,
    report: (String) -> Unit,
): Boolean {
    val copy =
        when (key.keyCode) {
            KeyEvent.KEYCODE_C,
            KeyEvent.KEYCODE_INSERT -> key.hasModifiers(KeyEvent.META_CTRL_ON)
            KeyEvent.KEYCODE_COPY -> key.hasNoModifiers()
            else -> false
        }
    if (!copy) return false
    val text =
        if (selectedTexts.any { it.hasStringAnnotations(FORMULA, 0, it.length) })
            selectionText(selectedTexts) ?: return false
        else selectedTexts.singleOrNull()?.verbatim() ?: return false
    if (key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0 && !context.copyText(text))
        report("Could not copy text")
    return true
}

internal fun selectionText(parts: List<AnnotatedString>): String? =
    parts.singleOrNull()?.verbatim()
        ?: parts.joinToString("\n") { it.written() }.trim('\n').takeIf { it.isNotBlank() }

@Composable
private fun SelectionBar(
    words: Rect,
    selection: SelectionState,
    source: ((List<AnnotatedString>) -> String?)?,
    read: ((ReadingStart) -> Unit)?,
    report: (String) -> Unit,
) {
    val table =
        selection.selectedTexts
            .map { it.getStringAnnotations(TABLE_SOURCE, 0, it.length).firstOrNull()?.item }
            .distinct()
            .singleOrNull()
    val context = LocalContext.current
    val quotes = LocalQuotes.current
    val from = source?.invoke(selection.selectedTexts.toList())
    fun cite(action: ((Excerpt) -> Unit)?): ((String) -> Unit)? =
        if (from == null || action == null) null
        else { text -> action(Excerpt(ExcerptKind.CITED, from, text)) }
    val ask =
        if (source == null) LocalAsk.current
        else
            cite(quotes?.ask)?.let { action ->
                { text: String, _: String? -> action(text) }
            }
    val aside = if (source == null) LocalSideChat.current?.ask else cite(quotes?.aside)
    val gap = with(LocalDensity.current) { 8.dp.roundToPx() }
    fun take(use: (String) -> Unit) {
        val text = selectionText(selection.selectedTexts)
        selection.clear()
        if (text != null) use(text)
    }
    fun copyTable(value: String) {
        selection.clear()
        report(if (context.copyText(value)) "Table copied" else "Could not copy table")
    }
    Popup(remember(words, gap) { BesideWords(words, gap) }) {
        Surface(
            Modifier.testTag("selection-bar"),
            CircleShape,
            LocalLookColors.current.raised,
            shadowElevation = 6.dp,
        ) {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp)) {
                BarAction(LineIcons.copy, "Copy", "copy-selection") {
                    take { if (!context.copyText(it)) report("Could not copy text") }
                }
                val start = if (read == null) null else selectedStart(selection.selectedTexts)
                if (start != null && read != null)
                    BarAction(LineIcons.volume2, "Read from here", "read-selection") {
                        selection.clear()
                        read(start)
                    }
                if (table != null) {
                    BarAction(LineIcons.copy, "Copy table", "copy-table") {
                        copyTable(table)
                    }
                }
                if (ask != null)
                    BarAction(
                        LineIcons.messageCircleQuestionMark,
                        "Ask about this",
                        "ask-selection",
                        MaterialTheme.colorScheme.primary,
                    ) {
                        val first = selection.selectedTexts.firstOrNull()
                        val part =
                            first
                                ?.getStringAnnotations(ANSWER_PART, 0, first.length)
                                ?.firstOrNull()
                                ?.item
                        take { ask(it, part) }
                    }
                if (aside != null)
                    BarAction(
                        LineIcons.messagesSquare,
                        "Side chat",
                        "ask-aside",
                        MaterialTheme.colorScheme.primary,
                    ) {
                        take(aside)
                    }
                if (table != null) {
                    val first = selection.selectedTexts.first()
                    val cells =
                        first.getStringAnnotations(TABLE_CELLS, 0, first.length).firstOrNull()?.item
                    if (cells != null)
                        BarAction(LineIcons.copy, COPY_CELLS, "copy-table-cells") {
                            copyTable(cells)
                        }
                }
            }
        }
    }
}

@Composable
private fun BarAction(
    icon: ImageVector,
    label: String,
    tag: String,
    color: Color = MaterialTheme.colorScheme.onSurface,
    act: () -> Unit,
) {
    TextButton(act, Modifier.heightIn(min = touchTarget).testTag(tag)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, Modifier.size(20.dp), tint = color)
            Text(label, Modifier.padding(start = 8.dp), color = color, maxLines = 1)
        }
    }
}

/** Stands over the [words], or under them where there is no room, and always in the window. */
private class BesideWords(private val words: Rect, private val gap: Int) : PopupPositionProvider {
    override fun calculatePosition(
        anchorBounds: IntRect,
        windowSize: IntSize,
        layoutDirection: LayoutDirection,
        popupContentSize: IntSize,
    ): IntOffset {
        val above = anchorBounds.top + words.top.roundToInt() - popupContentSize.height - gap
        val below = anchorBounds.top + words.bottom.roundToInt() + gap
        val left = anchorBounds.left + words.center.x.roundToInt() - popupContentSize.width / 2
        fun within(value: Int, size: Int, room: Int) =
            value.coerceIn(gap, maxOf(gap, room - size - gap))
        return IntOffset(
            within(left, popupContentSize.width, windowSize.width),
            within(
                if (above >= gap) above else below,
                popupContentSize.height,
                windowSize.height,
            ),
        )
    }
}
