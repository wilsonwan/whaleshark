package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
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
internal fun CommentField(comments: ReviewComments, open: OpenComment) {
    val focus = remember(open) { FocusRequester() }
    var field by
        remember(open) { mutableStateOf(TextFieldValue(open.text, TextRange(open.text.length))) }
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
        OutlinedTextField(
            field,
            {
                field = it
                open.text = it.text
            },
            Modifier.fillMaxWidth().focusRequester(focus).testTag("comment-field"),
            label = { Text("Comment on ${open.place.name}") },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            maxLines = 8,
        )
        Row(
            Modifier.fillMaxWidth().padding(top = 4.dp),
            Arrangement.spacedBy(8.dp, Alignment.End),
            Alignment.CenterVertically,
        ) {
            open.changes?.let {
                QuietAction("Remove", "comment-remove") { comments.remove(it) }
            }
            QuietAction("Cancel", "comment-cancel", comments::cancel)
            Action(
                if (open.changes == null) "Add" else "Save",
                "comment-add",
                enabled = open.text.isNotBlank(),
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
) =
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = touchTarget)
            .testTag("comment-${comment.id}")
            .clickable(enabled = !comments.busy, onClickLabel = "Change") { comments.edit(comment) }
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
            Revealed(comment.text)
        }
    }

/** Comments whose line is not in the changes any more. They are still sent. */
@Composable
internal fun LostComments(comments: ReviewComments, lost: List<LineComment>) {
    val open = comments.open
    Column {
        for (comment in lost) if (open?.changes?.id == comment.id) CommentField(comments, open)
        else WaitingComment(comments, comment, named = true)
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
        if (count > 0)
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
