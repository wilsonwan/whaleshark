package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

internal val undoTime = 8.seconds

@Composable
internal fun ForgetsRemoved(comments: ReviewComments) {
    val removed = comments.removed ?: return
    LaunchedEffect(removed) {
        delay(undoTime)
        comments.forgetRemoved()
    }
}

@Composable
private fun CommentField(
    comments: ReviewComments,
    open: OpenComment,
    missing: Boolean,
    done: () -> Unit,
) {
    val focus = remember(open) { FocusRequester() }
    val box = remember(comments, open) { comments.box(open) }
    LaunchedEffect(open) { focus.requestFocus() }
    val whole = remember { BringIntoViewRequester() }
    val keyboard = WindowInsets.ime
    val density = LocalDensity.current
    LaunchedEffect(open, keyboard, density) {
        snapshotFlow { keyboard.getBottom(density) }
            .collectLatest {
                withFrameNanos {}
                whole.bringIntoView()
            }
    }
    Column(
        Modifier.bringIntoViewRequester(whole)
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
    ) {
        Caption(fileLabel("${open.path}, ${open.place.name}").text)
        if (missing) Caption("Original lines unavailable or changed. Showing the saved passage.")
        Text(
            remember(open) {
                open.place.code
                    .split('\n')
                    .mapIndexed { index, line ->
                        if (open.place.line < 1) line else "${open.place.first + index}  $line"
                    }
                    .joinToString("\n")
            },
            Modifier.fillMaxWidth().heightIn(max = 104.dp).verticalScroll(rememberScrollState()),
            style = codeStyle(),
        )
        CommentEditor(
            box,
            !comments.busy,
            "comment-field",
            "Comment on ${open.place.name}",
            lines = 8,
            focus = focus,
        )
        FlowRow(
            Modifier.fillMaxWidth().padding(top = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
        ) {
            if (!missing && open.changes == null && open.text.isBlank() && !box.dictating)
                QuietAction("Quote", "range-quote") { comments.quote(open.path, open.place, done) }
            open.changes?.let {
                QuietAction("Remove", "comment-remove") { comments.remove(it) }
            }
            QuietAction("Cancel", "comment-cancel", comments::cancel)
            Action(
                if (open.changes == null) "Add" else "Save",
                "comment-add",
                enabled =
                    !comments.busy &&
                        !box.sendsWhenWritten &&
                        box.draft.attempted == null &&
                        (box.dictating || open.text.isNotBlank()),
                look = Look.FILLED,
                onClick = comments::save,
            )
        }
    }
}

/** A comment that was not sent yet. Tapping it opens it again. */
@Composable
internal fun WaitingComment(
    comments: ReviewComments,
    comment: LineComment,
    named: Boolean = false,
) {
    var folded by remember(comment.id) { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f)
                .heightIn(min = touchTarget)
                .testTag("comment-${comment.id}")
                .clickable(enabled = !comments.busy, onClickLabel = "Change") {
                    comments.edit(comment)
                }
                .semantics(mergeDescendants = true) {}
                .padding(horizontal = reviewSide, vertical = 10.dp),
            Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                LineIcons.messageSquare,
                contentDescription = "Your comment",
                Modifier.padding(top = 2.dp).size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Column(Modifier.weight(1f)) {
                if (named) Caption(fileLabel("${comment.path}, ${comment.place.name}").text)
                else Caption(comment.place.name)
                if (!folded) Revealed(comment.text)
            }
        }
        IconAction(
            if (folded) LineIcons.chevronRight else LineIcons.chevronDown,
            if (folded) "Show comment" else "Fold comment",
            "comment-fold-${comment.id}",
        ) {
            folded = !folded
        }
    }
}

/** Comments whose line is not in the changes any more. They are still sent. */
@Composable
internal fun LostComments(comments: ReviewComments, lost: List<LineComment>) {
    if (lost.isEmpty()) return
    Column {
        Caption("Original lines unavailable or changed. These comments keep the saved code.")
        for (comment in lost) if (comments.open?.changes?.id != comment.id)
            WaitingComment(comments, comment, named = true)
    }
}

/** Sends the comments that wait. It takes no room while there are none. */
@Composable
internal fun CommentPanel(comments: ReviewComments, sent: () -> Unit) {
    val waitForEnd = LocalPhoneSettings.current.waitForEnd
    val count = comments.waiting.size
    val removed = comments.removed != null
    if (count == 0 && !removed && !comments.unsaved) return
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        if (removed)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Comment removed",
                    Modifier.weight(1f).padding(start = 8.dp).semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                QuietAction("Undo", "comment-undo", comments::undo)
            }
        if (comments.unsaved) {
            MessageLine("Could not save comment changes on this device.")
            QuietAction("Retry saving", "comments-retry", comments::retrySave)
        }
        comments.failure?.let { MessageLine(it) }
        if (count > 0) {
            var listed by remember { mutableStateOf(false) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                QuietAction(if (listed) "Hide comments" else "Show comments", "comments-list") {
                    listed = !listed
                }
                Action("Add to message", "waiting-add", enabled = !comments.busy) {
                    comments.addToMessage(sent)
                }
            }
            if (listed) {
                for (comment in comments.waiting) Column(
                    Modifier.fillMaxWidth()
                        .heightIn(min = touchTarget)
                        .testTag("waiting-${comment.id}")
                        .clickable(enabled = !comments.busy, onClickLabel = "Edit comment") {
                            comments.edit(comment)
                        }
                        .padding(vertical = 6.dp)
                ) {
                    Caption(fileLabel("${comment.path}, ${comment.place.name}").text)
                    Revealed(comment.text)
                }
            }
            Action(
                when {
                    comments.saving -> "Saving…"
                    comments.sending -> "Sending…"
                    count == 1 -> "Send 1 comment"
                    else -> "Send $count comments"
                },
                "comments-send",
                Modifier.fillMaxWidth(),
                enabled = !comments.busy,
                look = Look.FILLED,
            ) {
                comments.send(waitForEnd, sent)
            }
        }
    }
}

@Composable
internal fun ReviewPanel(
    comments: ReviewComments,
    room: Dp,
    done: () -> Unit,
    /** Null when this view cannot check the passage yet. */
    matches: (String, LinePlace) -> Boolean?,
) {
    val selection = comments.selection
    val open = comments.open
    Column(
        Modifier.fillMaxWidth().heightIn(max = room * 0.7f).verticalScroll(rememberScrollState())
    ) {
        if (selection != null || open != null) comments.failure?.let { MessageLine(it) }
        when {
            open != null ->
                CommentField(comments, open, matches(open.path, open.place) == false, done)
            selection != null -> {
                val place = selection.place
                val current = matches(selection.path, place) != false
                Column(Modifier.padding(horizontal = reviewSide, vertical = 4.dp)) {
                    Text(
                        if (selection.choosingEnd) "Line ${place.line} · Tap the other end"
                        else if (place.startLine == null) "Line ${place.line}"
                        else
                            "Lines ${place.first}–${place.line} · ${place.line - place.first + 1} lines",
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                    if (!current) Caption("Original lines unavailable or changed. Select again.")
                    comments.problem?.let { MessageLine(it) }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (!selection.choosingEnd && current) {
                            Action("Quote", "range-quote", enabled = !comments.busy) {
                                comments.quote(selection.path, place, done)
                            }
                            Action("Comment", "range-comment", enabled = !comments.busy) {
                                comments.start(selection.path, place)
                            }
                        }
                        QuietAction("Clear", "range-clear", comments::clearSelection)
                    }
                }
            }
            else -> {
                if (
                    comments.waiting.any {
                        it.place.origin == "file" && matches(it.path, it.place) == false
                    }
                )
                    Caption(
                        "Original lines unavailable or changed. Review the saved code in comments."
                    )
                CommentPanel(comments, done)
            }
        }
    }
}
