package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.GitEntry
import io.github.wilsonwan.whaleshark.protocol.GitEntryKind
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.protocol.LineKind
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal val reviewSide = 20.dp

private fun GitEntry.what() =
    when {
        kind == GitEntryKind.CONFLICTED -> "Conflict"
        isNew -> "New"
        (staged == "deleted" && unstaged == null) || unstaged == "deleted" -> "Deleted"
        staged == "renamed" || unstaged == "renamed" -> "Renamed"
        staged == "copied" -> "Copied"
        else -> null
    }

/** The changed files, one under the other, each with a heading that stays while it is read. */
internal fun LazyListScope.review(
    changes: SessionChanges,
    entries: List<GitEntry>,
    choosing: Boolean,
    list: LazyListState,
) {
    val comments = changes.comments
    val paths = entries.readablePaths()
    val lost =
        comments.waiting.filter {
            it.place.origin == null && (it.path !in paths || it.path in changes.failures)
        }
    item("range-hint", "hint") {
        Caption(
            "Tap a line to comment. Hold to select a range.",
            Modifier.padding(horizontal = reviewSide),
        )
    }
    if (!changes.history && lost.isNotEmpty()) item("lost", "lost") { LostComments(comments, lost) }
    for ((index, entry) in entries.withIndex()) {
        val path = entry.path
        val file = changes.files[path]
        val folded = changes.folded(path)
        stickyHeader("file $path", "file") { at ->
            fun keepInView() {
                if (list.firstVisibleItemIndex > at) list.requestScrollToItem(at)
            }
            FileHeading(
                entry,
                index,
                file?.count,
                changes,
                choosing,
                folded,
                { seen -> if (seen) keepInView() },
            ) {
                changes.fold(path, !folded)
                keepInView()
            }
        }
        changes.failures[path]?.let { why ->
            item("failure $path", "failure") {
                Column(Modifier.padding(horizontal = reviewSide)) {
                    FailureLine(why, "change-retry") { changes.readAgain(entry) }
                }
            }
        }
        if (folded || file == null) continue
        val own =
            if (path in changes.failures) emptyList()
            else comments.waiting.filter { it.place.origin == null && it.path == path }
        val placed = placeComments(own, file.items)
        val active =
            comments.selection?.takeIf { it.path == path }?.place
                ?: comments.open?.takeIf { it.path == path }?.place
        val marked = active?.let(file::selectedRows).orEmpty()
        val gone = own - placed.values.flatten().toSet()
        if (!changes.history && gone.isNotEmpty())
            item("lost $path", "lost") { LostComments(comments, gone) }
        items(file.items, { "$path\n${it.key}" }, { it::class }) { item ->
            when (item) {
                is SideName -> SideHeading(item.side)
                is NoLines -> WithoutLines(changes, file, item)
                is ReviewLine ->
                    LineWithComments(comments, path, item, file, placed, item.key in marked)
            }
        }
    }
}

@Composable
internal fun ChangedLines(count: LineCounts, modifier: Modifier = Modifier) {
    val colors = LocalWhalesharkColors.current
    Row(
        modifier.semantics(mergeDescendants = true) {
            contentDescription = count.said().orEmpty()
        },
        Arrangement.spacedBy(6.dp),
    ) {
        @Composable
        fun Number(text: String, added: Boolean) =
            Text(
                text,
                color = colors[if (added) ColorTokens.diffAddFg else ColorTokens.diffDelFg],
                style = MaterialTheme.typography.bodyMedium,
            )
        if (count.added > 0) Number("+${count.added}", true)
        if (count.removed > 0) Number("−${count.removed}", false)
    }
}

@Composable
private fun FileHeading(
    entry: GitEntry,
    index: Int,
    count: LineCounts?,
    changes: SessionChanges,
    choosing: Boolean,
    folded: Boolean,
    marked: (seen: Boolean) -> Unit,
    fold: () -> Unit,
) {
    if (!changes.readsAll) LaunchedEffect(changes, entry, changes.reads) { changes.read(entry) }
    val name = remember(entry) { fileLabel(entry.path.substringAfterLast('/')) }
    val folder = entry.path.substringBeforeLast('/', "")
    val fresh = !changes.history && entry.path in changes.work.fresh
    val saved = changes.review?.files?.find { it.path == entry.path }
    val what =
        when {
            saved?.uncertain == true -> "${entry.what() ?: "Modified"} · Uncertain origin"
            saved != null -> entry.what() ?: "Modified"
            fresh -> "New since you chose"
            else -> entry.what()
        }
    val opens = entry.sides.isNotEmpty()
    val canMark =
        !choosing && entry.path !in changes.failures && changes.files[entry.path]?.stamp != null
    val spoken = buildString {
        append("${name.text}, ${what ?: "Changed"}")
        if (folder.isNotEmpty()) append(", in ${fileLabel(folder).text}")
        if (changes.history && entry.oldPath != null)
            append(", from ${fileLabel(entry.oldPath.orEmpty()).text}")
        count?.said()?.let { append(", $it") }
    }
    Row(
        Modifier.fillMaxWidth().background(LocalLookColors.current.sheet),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (choosing)
            if (entry.kind == GitEntryKind.CONFLICTED) Spacer(Modifier.width(touchTarget))
            else
                Checkbox(
                    changes.work.checked(entry),
                    {
                        changes.choosing = true
                        changes.work.choose(entry, it)
                    },
                    Modifier.size(touchTarget).testTag("choose-$index").semantics {
                        contentDescription = "Commit ${name.text}"
                    },
                    enabled = changes.work.running == null,
                )
        Row(
            Modifier.weight(1f)
                .heightIn(min = 56.dp)
                .testTag("change-$index")
                .clickable(enabled = opens, onClickLabel = if (folded) "Unfold" else "Fold") {
                    fold()
                }
                .semantics(mergeDescendants = true) {
                    heading()
                    contentDescription = spoken
                    if (opens) stateDescription = if (folded) "Folded" else "Unfolded"
                }
                .padding(
                    start = if (choosing) 0.dp else reviewSide,
                    end = if (canMark) 0.dp else reviewSide,
                )
                .padding(vertical = 8.dp),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                if (changes.history && entry.oldPath != null)
                    Caption(fileLabel("${entry.oldPath} → ${entry.path}").text)
                Text(
                    name,
                    fontWeight = FontWeight.Medium,
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val under = listOfNotNull(what, folder.ifEmpty { null }).joinToString(" · ")
                if (under.isNotEmpty())
                    Text(
                        fileLabel(under),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        inlineContent = marks,
                        maxLines = 1,
                        overflow = TextOverflow.MiddleEllipsis,
                        style = MaterialTheme.typography.bodySmall,
                    )
            }
            if (count != null) ChangedLines(count)
            if (opens)
                Icon(
                    LineIcons.chevronDown,
                    contentDescription = null,
                    Modifier.size(18.dp).rotate(if (folded) 0f else 180f),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
        }
        if (canMark)
            SeenToggle(name.text, changes.seen(entry.path), "seen-$index") {
                changes.see(entry.path, it)
                marked(it)
            }
    }
}

@Composable
private fun SideHeading(side: GitSide) =
    Text(
        if (side == GitSide.STAGED) "Staged" else "Not staged",
        Modifier.padding(horizontal = reviewSide, vertical = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.titleSmall,
    )

@Composable
private fun WithoutLines(changes: SessionChanges, file: ReviewedFile, item: NoLines) {
    val room = Modifier.fillMaxWidth().padding(horizontal = reviewSide, vertical = 8.dp)
    val pictures = changes.pictures
    if (
        !changes.reviewingTurn &&
            item.hidden == "binary" &&
            isPictureName(file.change.entry.path) &&
            pictures.offers(pictures.connection)
    )
        return ChangedPicture(pictures, changes.session, file.change, item.side, room)
    Caption(
        when (item.hidden) {
            null -> "No line changed."
            "binary" -> "Binary file"
            "not-utf8" -> "The diff is not UTF-8."
            else -> "The diff is too large to show."
        },
        room,
    )
}

@Composable
private fun LineWithComments(
    comments: ReviewComments,
    path: String,
    line: ReviewLine,
    file: ReviewedFile,
    placed: Map<String, List<LineComment>>,
    marked: Boolean,
) {
    Column {
        CodeLine(
            line,
            file.digits,
            marked,
            comments.busy,
            comments.selection?.choosingEnd == true,
            { comments.hold(path, line.place) },
        ) {
            comments.choose(path, line.place) { file.range(it, line) }
        }
        for (comment in placed[line.key].orEmpty()) if (comments.open?.changes?.id != comment.id)
            WaitingComment(comments, comment)
    }
}

private fun ReviewLine.spoken() = buildString {
    append(if (place.line > 0) "Line ${place.line}" else "Line")
    if (kind == LineKind.ADDED) append(", added")
    if (kind == LineKind.REMOVED) append(", removed")
    append(": ${place.code.take(shown.length).trim().ifEmpty { "empty" }}")
}

@Composable
private fun CodeLine(
    line: ReviewLine,
    digits: Int,
    marked: Boolean,
    busy: Boolean,
    choosing: Boolean,
    hold: () -> Unit,
    comment: () -> Unit,
) {
    val colors = LocalWhalesharkColors.current
    val muted = colors[ColorTokens.textMuted]
    val text =
        remember(line, colors) {
            val code = buildAnnotatedString {
                append(line.shown)
                for ((start, end, ink) in line.inked) addStyle(
                    ink.style(colors),
                    start,
                    end,
                )
                line.changed.mark(line.kind, colors) { style, start, end ->
                    addStyle(style, start, end)
                }
            }
            buildAnnotatedString {
                append(markedText(code))
                if (line.cut > 0) {
                    pushStyle(SpanStyle(muted))
                    append("… ${line.cut} more characters")
                }
            }
        }
    val (sign, ink, background) =
        when (line.kind) {
            LineKind.ADDED -> Triple("+", ColorTokens.diffAddFg, ColorTokens.diffAddBg)
            LineKind.REMOVED -> Triple("−", ColorTokens.diffDelFg, ColorTokens.diffDelBg)
            LineKind.CONTEXT -> Triple(" ", ColorTokens.textMuted, ColorTokens.bgFill)
        }
    val style = codeStyle()
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = touchTarget)
            .background(
                if (marked) MaterialTheme.colorScheme.primaryContainer else colors[background]
            )
            .combinedClickable(
                enabled = !busy,
                onClickLabel = if (choosing) "End range" else "Comment",
                onLongClickLabel = "Start range",
                onLongClick = hold.takeIf { line.place.line > 0 },
                onClick = comment,
            )
            .semantics(mergeDescendants = true) {
                contentDescription = line.spoken()
                selected = marked
            }
            .padding(start = 12.dp, end = 12.dp, top = 1.dp, bottom = 1.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        Text(
            line.place.line.takeIf { it > 0 }?.toString().orEmpty().padStart(digits),
            Modifier.clearAndSetSemantics {},
            color = muted,
            softWrap = false,
            style = style,
        )
        Text(
            sign,
            Modifier.clearAndSetSemantics {},
            color = colors[ink],
            softWrap = false,
            style = style,
        )
        Text(
            text,
            Modifier.weight(1f),
            color = colors[ColorTokens.textPrimary],
            inlineContent = marks,
            style = style,
        )
    }
}
