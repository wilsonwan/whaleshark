package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.LINKED_FILE_READ
import io.github.wilsonwan.whaleshark.protocol.MEDIA
import io.github.wilsonwan.whaleshark.protocol.MediaSource
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** False when Android does not take the text, such as one that is too long for it. */
internal fun Context.copyText(text: String) =
    try {
        getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("Text", text))
        true
    } catch (_: RuntimeException) {
        false
    }

/** Opens [url] in the browser. Says so and gives false when the phone has none. */
internal fun Context.openPage(url: String) =
    try {
        startActivity(
            Intent(Intent.ACTION_VIEW, url.toUri()).addCategory(Intent.CATEGORY_BROWSABLE)
        )
        true
    } catch (_: ActivityNotFoundException) {
        Toast.makeText(this, "No browser available.", Toast.LENGTH_SHORT).show()
        false
    }

@Composable
internal fun Copyable(
    text: String,
    prompt: Boolean = false,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val keeper = LocalPromptKeeper.current.takeIf { prompt }
    var show by remember { mutableStateOf(false) }
    Box(
        Modifier.pointerInput(Unit) { detectTapGestures(onLongPress = { show = true }) }
            .semantics {
                onLongClick("Copy") {
                    show = true
                    true
                }
            }
    ) {
        content()
        DropdownMenu(show, { show = false }) {
            CoverConversation()
            DropdownMenuItem(
                text = { Text("Copy") },
                onClick = {
                    context.copyText(text)
                    show = false
                },
            )
            if (keeper != null)
                DropdownMenuItem(
                    text = { Text("Save as prompt") },
                    onClick = {
                        show = false
                        keeper.keep(text)
                    },
                    modifier = Modifier.testTag("keep-prompt"),
                )
        }
    }
}

private const val PROSE_CHUNK_SIZE = 2048

private fun String.chunkEnd(start: Int, size: Int): Int {
    val end = minOf(start + size, length)
    return if (end < length && this[end].isLowSurrogate() && this[end - 1].isHighSurrogate())
        end - 1
    else end
}

internal fun lineChunks(text: String): List<String> = buildList {
    var start = 0
    do {
        val end = text.chunkEnd(start, 1024)
        add(text.substring(start, end))
        start = end
    } while (start < text.length)
}

internal fun wrappedChunks(text: String): List<String> = buildList {
    var start = 0
    do {
        var end = text.chunkEnd(start, PROSE_CHUNK_SIZE)
        var next = end
        val line = if (end < text.length) text.lastIndexOf('\n', end - 1) else -1
        if (line > start) {
            end = line
            next = line + 1
        }
        add(text.substring(start, end))
        start = next
    } while (start < text.length)
}

/**
 * Monospace text that breaks at the edge, so that all of it can be read without scrolling aside.
 */
@Composable
internal fun Wrapped(text: String) {
    Surface(
        Modifier.fillMaxWidth(),
        MaterialTheme.shapes.medium,
        MaterialTheme.colorScheme.surfaceContainerHighest,
    ) {
        Column(Modifier.padding(12.dp)) {
            for (piece in remember(text) { wrappedChunks(text) }) Text(
                remember(piece) { revealHidden(piece) },
                inlineContent = marks,
                style = codeStyle(MaterialTheme.typography.bodyMedium),
            )
        }
    }
}

@Composable
internal fun Monospace(text: String, reveal: Boolean = true) {
    Monospace(remember(text) { AnnotatedString(text) }, reveal)
}

@Composable
private fun Monospace(text: AnnotatedString, reveal: Boolean) {
    val lines = remember(text) { if (text.length > 1024) text.text.lines() else emptyList() }
    @Composable
    fun piece(value: AnnotatedString) {
        Text(
            remember(value, reveal) { if (reveal) markedText(value) else value },
            softWrap = false,
            style = codeStyle(),
            inlineContent = marks,
        )
    }
    // Compose cannot measure an unbounded, megabyte-wide Text in a single layout.
    if (lines.any { it.length > 1024 }) {
        var after = 0
        for (line in lines) {
            val start = text.text.indexOf(line, after)
            after = start + line.length + 1
            val chunks =
                remember(text, start) {
                    var offset = start
                    lineChunks(line).map { chunk ->
                        text.subSequence(offset, offset + chunk.length).also {
                            offset += chunk.length
                        }
                    }
                }
            LazyRow(Modifier.fillMaxWidth().testTag("wide-line")) {
                items(chunks.size) { piece(chunks[it]) }
            }
        }
    } else {
        Box(Modifier.horizontalScroll(rememberScrollState())) { piece(text) }
    }
}

internal val LocalReadingPart = compositionLocalOf<Int?> { null }

@Composable
private fun AnnotatedString.withReadingMark(): AnnotatedString {
    val part = LocalReadingPart.current ?: return this
    val color = MaterialTheme.colorScheme.primaryContainer
    return remember(this, part, color) { markReading(part, color) }
}

internal class ParsedMarkdown(val source: MarkdownSource, val blocks: List<MarkdownBlock>)

@Composable
private fun rememberParsedBlocks(
    source: MarkdownSource,
    cache: MarkdownCache,
    initial: List<MarkdownBlock>?,
    onParsed: () -> Unit,
): ParsedMarkdown {
    val afterParsing by rememberUpdatedState(onParsed)
    val latest by rememberUpdatedState(source)
    var parsed by
        remember(cache, source.id) {
            mutableStateOf(ParsedMarkdown(source, initial.orEmpty()))
        }
    val first = remember(cache, source.id) { parsed.blocks }
    LaunchedEffect(cache, source.id) {
        snapshotFlow { latest }.collect { parsed = ParsedMarkdown(it, cache.read(it)) }
    }
    DisposableEffect(parsed.blocks) {
        if (parsed.blocks !== first) afterParsing()
        onDispose {}
    }
    return parsed
}

/** The blocks of the [source]. There are none until it is parsed for the first time. */
@Composable
internal fun rememberMarkdown(
    source: MarkdownSource,
    cache: MarkdownCache,
    onParsed: () -> Unit,
): ParsedMarkdown {
    val ready =
        remember(cache, source) {
            (source.plain ?: cache.cached(source))?.let { ParsedMarkdown(source, it) }
        }
    return if (ready != null && !source.streaming) ready
    else rememberParsedBlocks(source, cache, ready?.blocks, onParsed)
}

@Composable
internal fun Markdown(source: MarkdownSource, cache: MarkdownCache, onParsed: () -> Unit) =
    Markdown(rememberMarkdown(source, cache, onParsed))

private val LocalLinkedAnswer = compositionLocalOf<String?> { null }
private val LocalAnswerFiles = compositionLocalOf<NamedFiles?> { null }

@Composable
internal fun Markdown(parsed: ParsedMarkdown, agent: Boolean = false) {
    val source = parsed.source
    val blocks = parsed.blocks
    val folder = LocalSessionFolder.current
    val files = remember(folder, source.id, source.streaming) { folder.newFiles?.invoke() }
    if (files != null)
        LaunchedEffect(files, blocks) {
            files.locate(folder.names(blocks.fileWords(!source.streaming)))
        }
    val connection =
        if (agent && !source.streaming)
            files?.machine?.link?.state?.collectAsState()?.value as? Connected
        else null
    val answer = source.id.takeIf { LINKED_FILE_READ in connection?.features.orEmpty() }
    CompositionLocalProvider(LocalAnswerFiles provides files, LocalLinkedAnswer provides answer) {
        MarkdownBody(source, blocks)
    }
}

internal val LocalAnswerLink = compositionLocalOf<((String) -> Boolean)?> { null }

internal val replySpacing = Arrangement.spacedBy(12.dp)

@Composable
private fun MarkdownBody(source: MarkdownSource, blocks: List<MarkdownBlock>) {
    var address by remember { mutableStateOf<String?>(null) }
    val present = remember(source.id) { IntArray(1) { blocks.size } }
    val follow = LocalAnswerLink.current
    val open: (String) -> Unit =
        remember(follow) { { url -> if (follow?.invoke(url) != true) address = url } }
    Column(verticalArrangement = replySpacing) {
        val pictures = LocalSessionPictures.current
        val all =
            remember(blocks, pictures, source.id) {
                if (pictures == null) emptyMap()
                else blocks.pictures().associateWith { pictures.of(source, it) }
            }
        MarkdownBlocks(
            blocks,
            source.reveal,
            !source.streaming,
            if (source.streaming) present[0] else null,
            { block ->
                val picture = all[block]
                val text =
                    @Composable {
                        RichText(block.text, false, source.reveal, !source.streaming, open)
                    }
                if (pictures == null || picture == null) text()
                else
                    ReplyPicture(
                        pictures,
                        all.values.toList(),
                        picture,
                        block.alt,
                        source.streaming,
                        text,
                    )
            },
            open,
        )
    }
    SideEffect { if (present[0] == 0) present[0] = blocks.size }
    address?.let { url -> LinkDialog(url) { address = null } }
}

@Composable
internal fun LinkDialog(url: String, open: (() -> Unit)? = null, dismiss: () -> Unit) {
    val context = LocalContext.current
    CoverConversation()
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Open link?") },
        text = {
            Text(
                remember(url) { revealHidden(url) },
                modifier = Modifier.verticalScroll(rememberScrollState()),
            )
        },
        confirmButton = {
            Action("Open", "open-link", look = Look.FILLED) {
                dismiss()
                if (open != null) open() else context.openPage(url)
            }
        },
        dismissButton = { Action("Cancel", "cancel-link", onClick = dismiss) },
    )
}

/** Whether the lines of code break at the edge, for what is to be read and not only looked at. */
internal val LocalWrapsCode = staticCompositionLocalOf { false }

@Composable
internal fun CodeBlock(
    block: MarkdownBlock.Code,
    reveal: Boolean = false,
    wrap: Boolean = false,
    copyLabel: String = "Copy code",
    tag: String = "code",
) {
    val context = LocalContext.current
    val palette = LocalWhalesharkColors.current
    val code =
        remember(block, palette) {
            val spans = fencedColours(block.language, block.text)
            if (spans.isEmpty()) block.words
            else
                buildAnnotatedString {
                    append(block.words)
                    for ((start, end, ink) in spans) addStyle(
                        SpanStyle(palette[ink.token]),
                        start,
                        end,
                    )
                }
        }
    var feedback by remember(block) { mutableStateOf<String?>(null) }
    val words = code.withReadingMark()
    Surface(
        Modifier.fillMaxWidth(),
        MaterialTheme.shapes.medium,
        MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column {
            Row(
                Modifier.padding(start = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.weight(1f)) {
                    ProvideTextStyle(MaterialTheme.typography.labelMedium) {
                        DisableSelection {
                            block.language?.let { if (reveal) Revealed(it) else Text(it) }
                        }
                    }
                }
                IconAction(
                    LineIcons.copy,
                    copyLabel,
                    "copy-$tag",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                ) {
                    feedback =
                        if (context.copyText(block.text)) "Code copied" else "Could not copy code"
                }
            }
            feedback?.let {
                DisableSelection {
                    Caption(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                }
                LaunchedEffect(it) {
                    kotlinx.coroutines.delay(2000)
                    feedback = null
                }
            }
            Box(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
                if (wrap)
                    Text(
                        remember(words, reveal) {
                            if (reveal) markedText(words) else words
                        },
                        Modifier.testTag(tag),
                        inlineContent = marks,
                        style = codeStyle(MaterialTheme.typography.bodyMedium),
                    )
                else Monospace(words, reveal = reveal)
            }
        }
    }
}

/** While text streams in, the first [present] blocks were there when it came into view. */
@Composable
internal fun MarkdownBlocks(
    blocks: List<MarkdownBlock>,
    reveal: Boolean,
    named: Boolean,
    present: Int? = null,
    picture: @Composable (MarkdownBlock.Picture) -> Unit,
    open: (String) -> Unit,
) {
    for ((index, block) in blocks.withIndex()) when (block) {
        is MarkdownBlock.Prose -> {
            val arrivals = remember {
                Arrivals(if (present != null && index >= present) 0 else null)
            }
            RichText(
                block.text,
                block.heading,
                reveal,
                named,
                open,
                arrivals.takeIf { present != null && index == blocks.lastIndex },
            )
        }
        is MarkdownBlock.Indented ->
            ThreadEntry(block) {
                Row {
                    DisableSelection {
                        Text(
                            if (reveal) revealHidden(block.marker)
                            else AnnotatedString(block.marker),
                            Modifier.padding(start = 6.dp, end = 12.dp),
                            inlineContent = marks,
                            style = conversationText,
                        )
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        MarkdownBlocks(block.body, reveal, named, picture = picture, open = open)
                    }
                }
            }
        MarkdownBlock.Rule -> HorizontalDivider()
        is MarkdownBlock.Picture -> picture(block)
        is MarkdownBlock.Code -> CodeBlock(block, reveal, LocalWrapsCode.current)
        is MarkdownBlock.Table ->
            Column(Modifier.testTag("markdown-table").horizontalScroll(rememberScrollState())) {
                val folder = LocalSessionFolder.current
                val connection =
                    LocalAnswerFiles.current?.machine?.link?.state?.collectAsState()?.value
                        as? Connected
                val wide = mutableSetOf<Int>()
                if (MEDIA in connection?.features.orEmpty()) {
                    for (row in block.rows) row.forEachIndexed { column, cell ->
                        if (folder.names(cell.fileWords(named)).any(::isMediaName)) wide.add(column)
                    }
                }
                val widths = columnWidths(block)
                block.rows.forEachIndexed { index, cells ->
                    Row {
                        cells.forEachIndexed { column, cell ->
                            val width = if (column in wide) 280.dp else widths[column]
                            Column(
                                Modifier.width(width).padding(top = 4.dp, end = 8.dp, bottom = 4.dp)
                            ) {
                                RichText(cell, index == 0, reveal, named, open)
                            }
                        }
                    }
                    HorizontalDivider()
                }
            }
    }
}

@Composable
private fun columnWidths(block: MarkdownBlock.Table): List<Dp> {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val body = conversationText
    return remember(block, measurer, density, body) {
        val header = body.copy(fontWeight = FontWeight.Bold)
        val widths = MutableList(block.rows.maxOfOrNull { it.size } ?: 0) { 40.dp }
        with(density) {
            block.rows.forEachIndexed { index, cells ->
                cells.forEachIndexed { column, cell ->
                    if (widths[column] < 280.dp) {
                        val width =
                            if (cell.length > 256) 280.dp
                            else
                                measurer
                                    .measure(
                                        cell,
                                        if (index == 0) header else body,
                                        softWrap = false,
                                    )
                                    .size
                                    .width
                                    .toDp() + 12.dp
                        widths[column] = maxOf(widths[column], width.coerceAtMost(280.dp))
                    }
                }
            }
        }
        widths
    }
}

private fun List<MarkdownBlock>.fileWords(named: Boolean): List<AnnotatedString.Range<String>> =
    flatMap { block ->
        when (block) {
            is MarkdownBlock.Prose -> block.text.fileWords(named)
            is MarkdownBlock.Picture -> block.text.fileWords(named)
            is MarkdownBlock.Indented -> block.body.fileWords(named)
            is MarkdownBlock.Table ->
                block.rows.flatMap { row -> row.flatMap { it.fileWords(named) } }
            is MarkdownBlock.Code,
            MarkdownBlock.Rule -> emptyList()
        }
    }

private fun AnnotatedString.fileWords(named: Boolean): List<AnnotatedString.Range<String>> {
    val links =
        getStringAnnotations(FILE, 0, length) + getStringAnnotations(CAPTION_FILE, 0, length)
    if (!named) return links
    val names = getStringAnnotations(NAME, 0, length)
    return links + names + getStringAnnotations(CAPTION_NAME, 0, length)
}

private fun AnnotatedString.withFileLinks(opened: Set<String>): AnnotatedString {
    val nested = getStringAnnotations(CAPTION_FILE, 0, length).filter { it.item in opened }
    val captions =
        (getStringAnnotations(FILE, 0, length) + nested)
            .filter { it.item in opened }
            .mapTo(HashSet()) {
                it.end
            }
    val paths = getStringAnnotations(TARGET, 0, length).filter { it.start in captions }
    if (paths.isEmpty() && nested.isEmpty()) return this
    return buildAnnotatedString {
        var at = 0
        for (path in paths.sortedBy { it.start }) {
            append(this@withFileLinks.subSequence(at, path.start))
            at = path.end
        }
        append(this@withFileLinks.subSequence(at, this@withFileLinks.length))
        for (file in nested.distinctBy { it.item }) {
            append("\n")
            val start = length
            append(file.item)
            addStringAnnotation(FILE, file.item, start, length)
        }
    }
}

/** The text with a link at each of the places, and what a tap on it does. */
internal fun AnnotatedString.withLinks(
    links: List<Pair<AnnotatedString.Range<String>, (String) -> Unit>>,
    color: Color,
    struck: Boolean = false,
): AnnotatedString =
    if (links.isEmpty()) this
    else
        buildAnnotatedString {
            append(this@withLinks)
            val lines =
                listOfNotNull(
                    TextDecoration.Underline,
                    TextDecoration.LineThrough.takeIf { struck },
                )
            val style =
                TextLinkStyles(SpanStyle(color, textDecoration = TextDecoration.combine(lines)))
            for ((link, follow) in links) addLink(
                LinkAnnotation.Clickable(link.item, style) { follow(link.item) },
                link.start,
                link.end,
            )
        }

@Composable
internal fun ReplyProse(
    words: AnnotatedString,
    title: Boolean,
    modifier: Modifier = Modifier,
    struck: Boolean = false,
    inlineContent: Map<String, InlineTextContent> = emptyMap(),
    onTextLayout: (TextLayoutResult) -> Unit = {},
) {
    val style =
        if (words.hasStringAnnotations(FORMULA, 0, words.length))
            conversationText.copy(
                lineHeightStyle =
                    LineHeightStyle(
                        alignment = LineHeightStyle.Alignment.Proportional,
                        trim = LineHeightStyle.Trim.Both,
                        mode = LineHeightStyle.Mode.PerLine,
                    )
            )
        else conversationText
    Text(
        words,
        when {
            title -> modifier.semantics { heading() }
            struck -> modifier.semantics { stateDescription = "Resolved" }
            else -> modifier
        },
        style =
            if (struck)
                style.copy(
                    MaterialTheme.colorScheme.onSurfaceVariant,
                    textDecoration = TextDecoration.LineThrough,
                )
            else style,
        fontWeight = if (title) FontWeight.Bold else null,
        onTextLayout = onTextLayout,
        inlineContent = inlineContent,
    )
}

@Composable
private fun RichText(
    original: AnnotatedString,
    title: Boolean,
    reveal: Boolean,
    named: Boolean,
    open: (String) -> Unit,
    arrivals: Arrivals? = null,
) {
    val folder = LocalSessionFolder.current
    val files = LocalAnswerFiles.current
    val answer = LocalLinkedAnswer.current
    val words = remember(original, named) { original.fileWords(named) }
    val places =
        words
            .mapNotNull { word ->
                val place =
                    if (word.tag == CAPTION_FILE) folder.place(word.item, true, files)
                    else folder.place(word.item, word.tag == FILE, files, answer)
                place?.let { word.item to it }
            }
            .toMap()
    val threads = LocalChatThreads.current
    val linked = rememberLinkedThreads(original, threads)
    val marked = original.withReadingMark()
    val text =
        remember(marked, reveal, places, linked) {
            marked
                .withFileLinks(places.filterValues { it.item == null }.keys)
                .let { if (reveal) markedText(it) else it }
                .withSigns(linked.keys)
        }
    val signs = rememberSigns(linked.keys, threads)
    val struck = LocalStruck.current
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val color = if (struck) quiet else MaterialTheme.colorScheme.primary
    val formatted =
        remember(text, color, open, folder, places, named, linked, struck) {
            val links =
                text.getStringAnnotations("address", 0, text.length).map { it to open } +
                    text.fileWords(named).mapNotNull { link ->
                        if (link.tag == CAPTION_FILE) return@mapNotNull null
                        val place = places[link.item] ?: return@mapNotNull null
                        val origin =
                            if (place.item == null) place
                            else if (link.tag == CAPTION_NAME) return@mapNotNull null
                            else {
                                val item =
                                    text
                                        .getStringAnnotations(ANSWER_PART, link.start, link.end)
                                        .firstOrNull()
                                        ?.item
                                place.copy(item = item ?: place.item)
                            }
                        link to { _: String -> folder.open?.invoke(origin) ?: Unit }
                    } +
                    text.getStringAnnotations(THREAD, 0, text.length).mapNotNull { link ->
                        val session = linked[link.item]?.session ?: return@mapNotNull null
                        link to { _: String -> threads?.open(session) ?: Unit }
                    }
            text.withLinks(links, color, struck)
        }
    @Composable
    fun piece(value: AnnotatedString) {
        val content = if (reveal) marks + signs else signs
        @Composable
        fun prose(
            words: AnnotatedString,
            inline: Map<String, InlineTextContent>,
            laidOut: ((TextLayoutResult) -> Unit)? = null,
        ) {
            val modifier =
                if (arrivals == null || value.length < formatted.length) Modifier
                else Modifier.fadesIn(arrivals, value.length)
            ReplyProse(
                words,
                title,
                if (words.text == value.text) modifier
                else modifier.semantics { this.text = value },
                struck,
                onTextLayout = {
                    arrivals?.layout = it
                    laidOut?.invoke(it)
                },
                inlineContent = inline,
            )
        }
        if (!value.hasStringAnnotations(FORMULA, 0, value.length)) prose(value, content)
        else
            BoxWithConstraints {
                val color = if (struck) quiet else LocalContentColor.current
                val formulas = formulaContent(value, maxWidth, color)
                val words = remember(value, formulas) { value.withFormulaPictures(formulas.keys) }
                var wrapped by remember(words, formulas, title) { mutableStateOf(words) }
                prose(wrapped, content + formulas) {
                    if (wrapped === words) wrapped = words.withFormulaLineEnds(it)
                }
            }
    }
    if (formatted.length <= PROSE_CHUNK_SIZE) piece(formatted)
    else
        Column {
            var start = 0
            while (start < formatted.length) {
                var end = formatted.text.chunkEnd(start, PROSE_CHUNK_SIZE)
                val across =
                    formatted.getStringAnnotations(FORMULA, end, end).firstOrNull { it.start < end }
                if (across != null && across.end - across.start <= PROSE_CHUNK_SIZE)
                    end = across.end
                piece(formatted.subSequence(start, end))
                start = end
            }
        }
    if (files != null)
        for (path in places.values.filter { it.item == null }.map { it.path }.distinct()) {
            if (isMediaName(path))
                MediaFile(files.machine, MediaSource.File(files.session, path), path)
        }
}
