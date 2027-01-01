package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.text
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.RequestDetails

/** The one question that a press on a choice answers in a project. */
internal val RequestDetails?.single
    get() = (this as? RequestDetails.Questions)?.questions?.singleOrNull()?.takeIf { !it.multiple }

/** The answer without a choice, which only a press gives to a [single] question. */
internal fun Response.withoutChoice() = copy(selected = emptySet())

/** Whether the field for own words stands below the choices of the [single] question. */
internal fun PendingRequest.takesWords(question: Question) =
    question.written &&
        (writes ||
            question.piDialog?.method == "input" ||
            question.options.isEmpty() ||
            responses.singleOrNull()?.written?.empty == false)

private const val ADVICE = "(recommended)"
private const val NOT_SENT = "Not sent"

internal fun Modifier.markUnsent(unsent: Boolean) =
    if (unsent) semantics { stateDescription = NOT_SENT } else this

/** What an app shows of the [label] of a choice, and whether the agent advises that choice. */
internal class ChoiceWords(val label: String, val advised: Boolean) {
    /** What a screen reader says of it before the explanation. */
    val spoken = revealHidden(label).text + if (advised) "\nRecommended" else ""
}

/** Takes the advice of the agent out of the end of a [label]. The answer needs the whole label. */
internal fun choiceWords(label: String): ChoiceWords {
    val end = label.trimEnd()
    val words = if (end.endsWith(ADVICE, true)) end.dropLast(ADVICE.length).trimEnd() else ""
    return if (words.isEmpty()) ChoiceWords(label, false) else ChoiceWords(words, true)
}

/** What a choice says, with the mark of an advised one beside it, or below it without room. */
@Composable
internal fun ChoiceLabel(
    words: ChoiceWords,
    color: Color = Color.Unspecified,
    fill: Color = fillColor(),
) {
    val shown = remember(words.label) { revealHidden(words.label) }
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            shown,
            Modifier.clearAndSetSemantics { text = shown },
            color = color,
            inlineContent = marks,
        )
        if (words.advised)
            Text(
                "Recommended",
                Modifier.background(fill, CircleShape)
                    .padding(horizontal = 8.dp, vertical = 2.dp)
                    .testTag("recommended"),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelSmall,
            )
    }
}

/** One answer in a row of its own, which a press gives. */
@Composable
internal fun Choice(
    label: String,
    description: String?,
    tag: String,
    enabled: Boolean,
    sending: Boolean,
    /** Whether it was chosen, but could not be sent. */
    unsent: Boolean = false,
    choose: () -> Unit,
) {
    val words = remember(label) { choiceWords(label) }
    val more = remember(description) { description?.let(::revealHidden) }
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = touchTarget)
            .clip(MaterialTheme.shapes.small)
            .clickable(enabled, role = Role.Button, onClick = choose)
            .testTag(tag)
            .semantics(mergeDescendants = true) {
                contentDescription = listOfNotNull(words.spoken, more?.text).joinToString("\n")
                if (sending) stateDescription = "Sending the answer."
                else if (unsent) stateDescription = NOT_SENT
            }
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).clearAndSetSemantics {}) {
            ChoiceLabel(
                words,
                if (enabled || sending) colors.onSurface else colors.onSurfaceVariant,
            )
            if (more != null)
                Text(
                    more,
                    color = colors.onSurfaceVariant,
                    inlineContent = marks,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
        if (sending) RunningMark(Modifier.testTag("sending"))
        else if (unsent)
            Text(
                NOT_SENT,
                Modifier.testTag("not-sent").clearAndSetSemantics {},
                color = colors.error,
                style = quietText,
            )
    }
}

/**
 * The answers to the [single] question of a request, which a press sends. Without [live] nothing
 * can be pressed. Once the person wants own words, [place] gets the field for them.
 */
@Composable
internal fun SingleChoices(
    question: Question,
    request: PendingRequest?,
    live: Connected?,
    place: @Composable (field: @Composable (Modifier) -> Unit) -> Unit,
) = Column {
    val response = request?.responses?.singleOrNull()
    val enabled = live != null && request?.able == true && response != null
    for ((index, option) in question.options.withIndex()) {
        if (index > 0) HorizontalDivider()
        val sending = request?.picked == option.label
        val unsent = request?.unsent == option.label
        Choice(option.label, option.description, "pick-$index", enabled, sending, unsent) {
            if (request != null && live != null) request.pick(live, option.label)
        }
    }
    if (!question.written) return@Column
    if (question.options.isNotEmpty()) HorizontalDivider()
    var wanted by remember { mutableStateOf(false) }
    if (question.options.isNotEmpty() && request?.takesWords(question) != true)
        return@Column Choice(
            "Write another answer",
            null,
            "write-answer",
            enabled,
            sending = false,
        ) {
            request?.writes = true
            wanted = true
        }
    if (request == null || response == null || live == null) return@Column
    if (!response.written.empty) SideEffect { request.writes = true }
    val focus = remember { FocusRequester() }
    LaunchedEffect(wanted) {
        if (!wanted) return@LaunchedEffect
        withFrameNanos {}
        focus.requestFocus()
        wanted = false
    }
    place { modifier ->
        Column(modifier) {
            WrittenPart(
                request,
                question,
                0,
                response,
                enabled,
                Modifier.focusRequester(focus),
            ) {
                request.update(0, it)
            }
        }
    }
}
