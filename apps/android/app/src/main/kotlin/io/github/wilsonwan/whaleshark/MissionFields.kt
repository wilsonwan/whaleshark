package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay

private const val EXAMPLE_MS = 4_000L
private const val EXAMPLE_FADE_MS = 300

private val goalExamples =
    listOf(
        "The start page opens in under a second on an old phone.",
        "All photos are sorted by year, and nothing is there twice.",
        "Every Monday I get a short list of the new errors that people reported.",
    )

/** Asks for the keyboard in the field that [MissionDraft.writes] names, and remembers it there. */
internal class MissionFocus(private val draft: MissionDraft) {
    private val fields =
        listOf(MissionField.TITLE, MissionField.GOAL).associateWith {
            FocusRequester()
        }

    fun of(field: MissionField): FocusRequester = fields.getValue(field)

    fun entered(field: MissionField) {
        draft.writes = field
    }

    fun go() {
        draft.writes?.let(fields::get)?.requestFocus()
    }
}

/** Makes this the place where [focus] finds [field]. */
private fun Modifier.found(focus: MissionFocus, field: MissionField): Modifier =
    focusRequester(focus.of(field)).onFocusChanged { if (it.isFocused) focus.entered(field) }

/**
 * Brings the keyboard back to the page when it opens again and when [covered] ends, unless the
 * person had closed it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun rememberMissionFocus(draft: MissionDraft, covered: Boolean): MissionFocus {
    val focus = remember(draft) { MissionFocus(draft) }
    LaunchedEffect(focus, covered) { if (!covered) focus.go() }
    val keyboard by rememberUpdatedState(WindowInsets.isImeVisible)
    val under by rememberUpdatedState(covered)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(draft, lifecycle) {
        var before = false
        snapshotFlow { keyboard }
            .collect { up ->
                val here = !under && lifecycle.currentState == Lifecycle.State.RESUMED
                if (before && !up && here) draft.writes = null
                before = up
            }
    }
    return focus
}

/** What a field is called, which stands above it. */
@Composable
internal fun FieldName(name: String, optional: Boolean) =
    FlowRow(
        missionSide.padding(top = 16.dp, bottom = 6.dp).clearAndSetSemantics {},
        Arrangement.spacedBy(8.dp),
    ) {
        Text(name, style = MaterialTheme.typography.labelLarge)
        if (optional)
            Text(
                "Optional",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelLarge,
            )
    }

private fun spoken(name: String, optional: Boolean) = if (optional) "$name, optional" else name

@Composable
internal fun NameField(
    draft: MissionDraft,
    looks: MissionLooks,
    focus: MissionFocus,
    wrong: Boolean,
    enabled: Boolean,
) =
    OutlinedTextField(
        draft.title,
        { draft.title = it.oneLine() },
        missionSide
            .fillMaxWidth()
            .found(focus, MissionField.TITLE)
            .testTag("project-title")
            .semantics { contentDescription = "Name" },
        enabled = enabled,
        placeholder = { Text("Name", Modifier.clearAndSetSemantics {}) },
        leadingIcon = {
            Box(
                Modifier.padding(start = 4.dp)
                    .size(touchTarget)
                    .clip(CircleShape)
                    .clickable(enabled, role = Role.Button) { draft.choosesLook = true }
                    .testTag("project-look")
                    .semantics { contentDescription = looks.words },
                Alignment.Center,
            ) {
                MissionMark(looks.icon, looks.color, 24.dp)
            }
        },
        isError = wrong,
        keyboardOptions =
            KeyboardOptions(KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
        singleLine = true,
    )

private val MissionLooks.words
    get() =
        listOfNotNull(
                "Icon",
                missionPicture(icon)?.label ?: icon.ifEmpty { null },
                color?.label,
            )
            .joinToString()

@Composable
internal fun GoalField(
    draft: MissionDraft,
    focus: MissionFocus,
    optional: Boolean,
    wrong: Boolean,
    enabled: Boolean,
) =
    OutlinedTextField(
        draft.goal,
        {
            draft.goal = it
            if (it.isNotEmpty()) draft.examples = goalExamples.size
        },
        missionSide
            .fillMaxWidth()
            .found(focus, MissionField.GOAL)
            .testTag("project-goal")
            .semantics { contentDescription = spoken("Goal", optional) },
        enabled = enabled,
        placeholder = { GoalExamples(draft) },
        isError = wrong,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        minLines = 3,
    )

/** Shows each example once, and then the first one for good. */
@Composable
private fun GoalExamples(draft: MissionDraft) {
    val moves = remember { ValueAnimator.areAnimatorsEnabled() }
    LaunchedEffect(draft) {
        if (!moves) draft.examples = goalExamples.size
        while (draft.examples < goalExamples.size) {
            delay(EXAMPLE_MS)
            draft.examples++
        }
    }
    val shown = goalExamples[draft.examples % goalExamples.size]
    Box(Modifier.clearAndSetSemantics {}) {
        Crossfade(shown, animationSpec = tween(EXAMPLE_FADE_MS), label = "example") {
            Text(it, Modifier.testTag("goal-example"))
        }
    }
}
