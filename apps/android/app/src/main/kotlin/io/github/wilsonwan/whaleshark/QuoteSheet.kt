package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.cardCorner

internal const val QUOTE_PART = "Quote a part"
private const val ADDED_WORDS = "Words you added"

/** Opens the sheet where a person chooses one part of an answer to quote. */
internal val LocalQuoteParts = staticCompositionLocalOf<((List<MarkdownBlock>) -> Unit)?> { null }

/** The words at [index] of a message box, while their sheet is open. */
internal class OpenedExcerpt(val index: Int, private val excerpt: Excerpt) {
    /** As it is typed, where the excerpt has it without the space around it. */
    var comment by mutableStateOf(excerpt.comment.orEmpty())

    fun excerptIn(excerpts: List<Excerpt>) =
        excerpts.getOrNull(index)?.takeIf { it.sameWords(excerpt) }
}

/** What a person can quote of an answer. [ask] takes the words, their item and the comment. */
internal class PartChoice(
    val parts: List<AnswerPart>,
    val ask: (String, String?, String) -> Unit,
) {
    var chosen by mutableStateOf(parts.singleOrNull())
    var comment by mutableStateOf("")
}

/** The sheets for quotes in a message box, whose words can be [changeable] and take [more]. */
@Composable
internal fun QuoteSheets(
    owner: Dictated,
    changeable: Boolean,
    more: Boolean,
    focus: FocusRequester,
) {
    val input = owner.input
    val keyboard = LocalSoftwareKeyboardController.current
    input.opened?.let { opened ->
        val excerpt = opened.excerptIn(input.draft.excerpts)
        if (excerpt != null) ExcerptSheet(owner, opened, excerpt, changeable)
        else LaunchedEffect(opened) { input.closeExcerpt() }
    }
    input.choosing?.let { choice ->
        val box =
            remember(owner, choice) {
                CommentBox(
                    owner.machine,
                    choice.comment,
                    { input.choosing === choice },
                    { owner.place.takeIf { owner.shown && !owner.sending && !owner.reserved } },
                ) {
                    choice.comment = it
                }
            }
        PartSheet(
            choice,
            box,
            more,
            {
                box.cancel()
                input.choosing = null
            },
        ) {
            input.choosing = null
            choice.ask(it.text, it.item, choice.comment)
            focus.requestFocus()
            keyboard?.show()
        }
    }
}

private val excerptHeight = 200.dp

@Composable
private fun ExcerptSheet(
    owner: Dictated,
    opened: OpenedExcerpt,
    excerpt: Excerpt,
    changeable: Boolean,
) {
    val input = owner.input
    val context = LocalContext.current
    val box =
        remember(owner, opened) {
            CommentBox(
                owner.machine,
                opened.comment,
                { input.opened === opened && opened.excerptIn(input.draft.excerpts) != null },
                { owner.place.takeIf { owner.shown && !owner.sending && !owner.reserved } },
            ) {
                input.write(it, opened)
            }
        }
    val close = { box.finish(input::closeExcerpt) }
    Sheet(ADDED_WORDS, close, heading = false, middle = true) {
        SheetHeader(ADDED_WORDS, LineIcons.x, "Close", "close-sheet", close)
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(start = sheetMargin, top = 8.dp, end = sheetMargin, bottom = 16.dp),
            Arrangement.spacedBy(16.dp),
        ) {
            Text(
                remember(excerpt.source) { revealHidden("From ${excerpt.source}") },
                inlineContent = marks,
                style = MaterialTheme.typography.bodyMedium,
            )
            MessageText {
                val pieces = remember(excerpt.text) { wrappedChunks(excerpt.text) }
                LazyColumn(
                    Modifier.fillMaxWidth()
                        .heightIn(max = excerptHeight)
                        .quoteLine()
                        .testTag("excerpt-words")
                ) {
                    items(pieces.size) {
                        Text(
                            revealHidden(pieces[it]),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            inlineContent = marks,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }
            if (excerpt.canHaveComment) CommentEditor(box, changeable)
            SheetGroup {
                val place = excerpt.place
                val go = input.go
                if (place != null && go != null)
                    SheetRow(
                        "Go to answer",
                        "go-to-excerpt",
                        opens(input.machine.connection != null) {
                            box.finish {
                                input.closeExcerpt()
                                go(place)
                            }
                        },
                        icon = { SheetIcon(LineIcons.arrowUp) },
                    )
                var copied by remember { mutableStateOf(false) }
                SheetRow(
                    if (copied) "Copied" else "Copy",
                    "copy-excerpt",
                    opens { copied = context.copyText(excerpt.text) },
                    icon = { SheetIcon(LineIcons.copy) },
                )
                SheetRow(
                    "Remove",
                    "remove-excerpt",
                    opens(changeable) {
                        box.cancel()
                        opened.excerptIn(input.draft.excerpts)?.let {
                            input.remove(input.draft, it)
                        }
                        input.closeExcerpt()
                    },
                    icon = { SheetIcon(LineIcons.trash) },
                )
            }
        }
    }
}

@Composable
private fun PartSheet(
    choice: PartChoice,
    box: CommentBox,
    enabled: Boolean,
    close: () -> Unit,
    add: (AnswerPart) -> Unit,
) =
    Sheet(QUOTE_PART, close, heading = false, middle = true) {
        SheetHeader(QUOTE_PART, LineIcons.x, "Close", "close-sheet", close)
        Parts(choice)
        val chosen = choice.chosen ?: return@Sheet
        Column(
            Modifier.verticalScroll(rememberScrollState())
                .padding(start = sheetMargin, end = sheetMargin, bottom = 12.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            CommentEditor(box, true)
            Action(
                "Add to message",
                "add-part",
                Modifier.fillMaxWidth(),
                enabled && !box.sendsWhenWritten,
                Look.FILLED,
            ) {
                box.finish { if (choice.chosen === chosen) add(chosen) }
            }
        }
    }

@Composable
private fun ColumnScope.Parts(choice: PartChoice) {
    val list = rememberLazyListState()
    LaunchedEffect(choice, list) {
        snapshotFlow { choice.chosen to list.layoutInfo.viewportSize }
            .collect { (chosen, _) ->
                val index = choice.parts.indexOf(chosen)
                if (index < 0) return@collect
                val layout = list.layoutInfo
                val shown = layout.visibleItemsInfo.find { it.index == index }
                if (
                    shown == null ||
                        shown.offset < layout.viewportStartOffset ||
                        shown.offset + shown.size > layout.viewportEndOffset
                )
                    list.scrollToItem(index)
            }
    }
    LazyColumn(
        Modifier.weight(1f, fill = false)
            .padding(start = sheetMargin, top = 8.dp, end = sheetMargin, bottom = 12.dp)
            .clip(RoundedCornerShape(cardCorner))
            .selectableGroup()
            .testTag("parts"),
        list,
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        itemsIndexed(choice.parts) { index, part ->
            PartRow(part, index, part === choice.chosen) { choice.chosen = part }
        }
    }
}

@Composable
private fun PartRow(part: AnswerPart, index: Int, chosen: Boolean, choose: () -> Unit) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    Row(
        Modifier.fillMaxWidth()
            .selectable(chosen, source, null, role = Role.RadioButton, onClick = choose)
            .testTag("part-$index")
            .rowFill(active = pressed || focused)
            .heightIn(min = touchTarget)
            .padding(horizontal = rowPadding, vertical = 10.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        MessageText {
            Row(Modifier.weight(1f)) {
                for (marker in part.markers) Text(
                    marker,
                    Modifier.padding(start = 6.dp, end = 12.dp),
                    style = conversationText,
                )
                PartWords(part)
            }
        }
        if (chosen)
            Icon(
                LineIcons.check,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = MaterialTheme.colorScheme.primary,
            )
        else Spacer(Modifier.width(iconSize))
    }
}

private const val PART_LINES = 4

/** More than four lines of a phone or a tablet have. */
private const val PART_LENGTH = 2000

@Composable
private fun PartWords(part: AnswerPart) {
    val block = part.block
    if (block is MarkdownBlock.Table) return PartRows(block)
    val words =
        remember(part) {
            part.words.subSequence(0, minOf(part.words.length, PART_LENGTH))
        }
    if (block is MarkdownBlock.Code)
        Surface(
            Modifier.fillMaxWidth(),
            MaterialTheme.shapes.medium,
            MaterialTheme.colorScheme.surfaceContainer,
        ) {
            CutWords(words, Modifier.padding(12.dp), codeStyle())
        }
    else
        CutWords(
            words,
            style = conversationText,
            weight = FontWeight.Bold.takeIf { block is MarkdownBlock.Prose && block.heading },
        )
}

@Composable
private fun CutWords(
    words: AnnotatedString,
    modifier: Modifier = Modifier,
    style: TextStyle,
    weight: FontWeight? = null,
) =
    Text(
        words,
        modifier,
        fontWeight = weight,
        overflow = TextOverflow.Ellipsis,
        maxLines = PART_LINES,
        style = style,
    )

@Composable
private fun PartRows(table: MarkdownBlock.Table) =
    Column(Modifier.horizontalScroll(rememberScrollState())) {
        table.rows.take(PART_LINES).forEachIndexed { index, cells ->
            Row {
                for (cell in cells) Text(
                    cell,
                    Modifier.width(144.dp).padding(top = 4.dp, end = 8.dp, bottom = 4.dp),
                    fontWeight = FontWeight.Bold.takeIf { index == 0 },
                    overflow = TextOverflow.Ellipsis,
                    maxLines = 1,
                    style = conversationText,
                )
            }
        }
        if (table.rows.size > PART_LINES) Text("…", style = conversationText)
    }
