package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

internal val boxShape = RoundedCornerShape(28.dp)
private const val GROW_TIME = 260
private const val SHRINK_TIME = 160
private const val DISABLED_ALPHA = 0.38f
private val messageControlPadding = 4.dp

/** A text longer than this part of the window, or of the pane above the keyboard, scrolls. */
private const val WINDOW_SHARE = 1f / 3
private const val PANE_SHARE = 1f / 2
private val SUGGESTIONS_HEIGHT = 264.dp

/** What stands between the conversation and the message box. It scrolls when it is long. */
@Composable
internal fun Notices(room: Dp, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth()
            .heightIn(max = room * 0.3f)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
        Arrangement.spacedBy(4.dp),
        content = content,
    )
}

/**
 * The [room] is the height of the pane the box stands in. An [open] box has its controls in a row
 * under the text, with [middle] between them, and a closed one is a single row. While the owner
 * dictates, the row holds the recording and the [actions]. A [prediction] takes the place of the
 * [placeholder]. The line of a [waiting] request stands above the text, with what else goes [above]
 * it under that line. A [textOnly] box offers no attachments.
 */
@Composable
internal fun MessageBox(
    owner: Dictated,
    placeholder: String,
    room: Dp,
    enabled: Boolean,
    attachable: Boolean,
    open: Boolean,
    dictate: Connected?,
    modifier: Modifier = Modifier,
    busy: Boolean = false,
    focus: FocusRequester = remember { FocusRequester() },
    left: (() -> Unit)? = null,
    prediction: Prediction? = null,
    activate: (() -> Unit)? = null,
    launcher: Boolean = false,
    waiting: (@Composable () -> Unit)? = null,
    above: (@Composable () -> Unit)? = null,
    textOnly: Boolean = false,
    unattachable: String? = null,
    onReturn: (() -> Unit)? = null,
    middle: @Composable RowScope.() -> Unit = {},
    actions: @Composable RowScope.() -> Unit,
) {
    val input = owner.input
    val recording = owner.dictating
    val grown = open || recording
    val colors = MaterialTheme.colorScheme
    val window = LocalWindowInfo.current.containerSize.height
    val limit = with(LocalDensity.current) { window.toDp() } * WINDOW_SHARE
    val growth = rememberGrowth(grown, if (grown) GROW_TIME else SHRINK_TIME)
    Surface(
        modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        shape = boxShape,
        color = LocalLookColors.current.box,
        border =
            if (input.draft.attempted != null) BorderStroke(1.dp, colors.error)
            else if (waiting != null) BorderStroke(requestEdge, requestEdgeColor)
            else BorderStroke(1.dp, LocalLookColors.current.boxLine),
    ) {
        OnBox {
            Column {
                waiting?.invoke()
                above?.invoke()
                SuggestionList(input, minOf(SUGGESTIONS_HEIGHT, room * PANE_SHARE))
                DraftAttachments(input, input.draft, busy || recording)
                Layout({
                    DraftField(
                        input,
                        Modifier.heightIn(max = minOf(limit, room * PANE_SHARE))
                            .then(if (grown) Modifier else Modifier.widen(12.dp)),
                        enabled,
                        if (recording) owner.listening() else placeholder,
                        recording ||
                            (launcher && busy) ||
                            (owner is ComposerState && owner.savingDraft),
                        focus,
                        left,
                        prediction.takeUnless { recording },
                        activate,
                        launcher,
                        onReturn,
                    )
                    Box(Modifier.padding(messageControlPadding).zIndex(1f)) {
                        if (recording) CancelDictation(owner)
                        else if (!textOnly)
                            Plus(
                                input,
                                attachable,
                                busy,
                                activate.takeIf { launcher },
                                unattachable,
                                focus,
                            )
                    }
                    Row(
                        Modifier.padding(messageControlPadding).zIndex(1f),
                        Arrangement.End,
                        Alignment.CenterVertically,
                    ) {
                        if (recording) RecordingLevel(owner, Modifier.weight(1f))
                        else if (grown)
                            Row(
                                Modifier.weight(1f).graphicsLayer { alpha = growth.share },
                                verticalAlignment = Alignment.CenterVertically,
                                content = middle,
                            )
                        if (dictate != null) Dictate(owner, dictate, activate)
                        actions()
                    }
                }) { (field, start, end), constraints ->
                    val width = constraints.maxWidth
                    val loose = Constraints(maxWidth = width)
                    val lead = start.measure(loose)
                    if (grown) {
                        val text = field.measure(Constraints.fixedWidth(width))
                        val rest = end.measure(Constraints.fixedWidth(width - lead.width))
                        val row = maxOf(lead.height, rest.height)
                        val height = growth.height(text.height + row)
                        layout(width, height) {
                            text.placeRelative((lead.width * (1f - growth.share)).roundToInt(), 0)
                            lead.placeRelative(0, height - row)
                            rest.placeRelative(lead.width, height - row)
                        }
                    } else {
                        val rest = end.measure(loose)
                        val text =
                            field.measure(
                                Constraints.fixedWidth(
                                    (width - lead.width - rest.width).coerceAtLeast(0)
                                )
                            )
                        val height = growth.height(maxOf(text.height, lead.height, rest.height))
                        layout(width, height) {
                            lead.placeRelative(0, height - lead.height)
                            text.placeRelative((lead.width * growth.share).roundToInt(), 0)
                            rest.placeRelative(lead.width + text.width, height - rest.height)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Plus(
    input: MessageInput,
    attachable: Boolean,
    busy: Boolean,
    activate: (() -> Unit)?,
    unattachable: String?,
    focus: FocusRequester,
) {
    var requested by remember(input) { mutableStateOf(false) }
    var open by remember(input) { mutableStateOf(false) }
    var kept by remember(input) { mutableStateOf(false) }
    var prompts by remember(input) { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    fun write(act: MessageInput.() -> Unit) {
        input.act()
        focus.requestFocus()
        keyboard?.show()
    }
    val rows: @Composable ColumnScope.() -> Unit = {
        if (input.listsFiles)
            PlusRow("A file from the folder", "add-project-file", LineIcons.atSign) {
                open = false
                write { begin('@') }
            }
        if (input.listsSkills)
            PlusRow("Skills", "add-skill", LineIcons.wandSparkles) {
                open = false
                write { begin('/') }
            }
        if (input.offersLater) {
            val draft = input.draft
            if (draft.text.isNotEmpty() || draft.chips.isNotEmpty() || draft.excerpts.isNotEmpty())
                PlusRow("Keep for later", "keep-message", LineIcons.clock) {
                    open = false
                    write { exchange() }
                }
            if (input.kept.isNotEmpty() || input.removedKept.isNotEmpty())
                PlusRow("Kept messages (${input.kept.size})", "kept-messages", LineIcons.archive) {
                    open = false
                    kept = true
                }
        }
        PlusRow("Saved prompts", "add-prompt", LineIcons.bookBookmark) {
            open = false
            prompts = true
        }
    }
    val target = input.attachmentTarget()
    if (requested && activate == null)
        LaunchedEffect(Unit) {
            requested = false
            open = true
        }
    if (busy) PlusButton("attach-off", enabled = false) {}
    else if (activate != null)
        PlusButton("attach") {
            requested = true
            activate()
        }
    else if (target != null)
        AttachButton(
            target.agent.images,
            target.agent.files,
            target,
            { input.current(target) },
            open,
            { open = it },
            rows,
        ) { files, errors ->
            input.attach(target, files, errors)
        }
    else {
        val refuse = {
            open = false
            unattachable?.let(input::report)
            Unit
        }
        val sources =
            if (unattachable == null || !attachable) emptyList()
            else fileSources(true, refuse, refuse, refuse)
        PlusMenu(open, { open = it }, sources = sources, rows = rows)
    }
    if (kept) KeptSheet(input, { kept = false }) { write { exchange(it) } }
    if (prompts)
        PromptSheet(input.draft.text, { prompts = false }) { text -> write { putIn(text) } }
}

/** Gives what stands in the box fills that can be told from it in both themes. */
@Composable
internal fun OnBox(content: @Composable () -> Unit) {
    val quiet = LocalLookColors.current.quiet
    MaterialTheme(
        MaterialTheme.colorScheme.copy(surfaceContainer = quiet, surfaceContainerHighest = quiet),
        content = content,
    )
}

/** A round button of the box, with the full touch target around it. */
@Composable
internal fun QuietDisc(content: @Composable () -> Unit) =
    Box(
        Modifier.size(40.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }

/** Lets the fixed inner padding of a text field reach under what stands beside it. */
private fun Modifier.widen(by: Dp) = layout { measurable, constraints ->
    val extra = by.roundToPx()
    val field =
        measurable.measure(
            constraints.copy(
                minWidth = constraints.maxWidth + 2 * extra,
                maxWidth = constraints.maxWidth + 2 * extra,
            )
        )
    layout(constraints.maxWidth, field.height) { field.place(-extra, 0) }
}

/** Folding the phone also takes the keyboard away, shortly before it starts the activity anew. */
private const val FOLD_PAUSE = 250L

/** Calls [act] when the person puts the keyboard away, and not when something covers it. */
@Composable
private fun KeyboardAway(act: () -> Unit) {
    val window = LocalWindowInfo.current
    val insets by rememberUpdatedState(WindowInsets.ime.getBottom(LocalDensity.current) > 0)
    val current by rememberUpdatedState(act)
    LaunchedEffect(window) {
        var shown = false
        snapshotFlow { insets }
            .collectLatest { visible ->
                val closed = shown && !visible
                shown = visible
                if (closed) {
                    delay(FOLD_PAUSE)
                    if (window.isWindowFocused) current()
                }
            }
    }
}

@Composable
internal fun DraftField(
    input: MessageInput,
    modifier: Modifier,
    enabled: Boolean,
    placeholder: String,
    readOnly: Boolean = false,
    requester: FocusRequester = remember { FocusRequester() },
    left: (() -> Unit)? = null,
    prediction: Prediction? = null,
    activate: (() -> Unit)? = null,
    launcher: Boolean = false,
    onReturn: (() -> Unit)? = null,
) {
    val focus = LocalFocusManager.current
    val windowWidth = LocalWindowInfo.current.containerSize.width
    var placed by remember { mutableStateOf<LayoutCoordinates?>(null) }
    val shown by rememberUpdatedState(prediction)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val typing = retain(input) { mutableStateOf(false) }
    LaunchedEffect(typing, requester) { if (typing.value) requester.requestFocus() }
    DisposableEffect(input) { onDispose { input.focus(false) } }
    val prompts by LocalSharers.current.settings.prompts.all.collectAsState()
    SideEffect {
        input.prompts = prompts
        input.validate()
    }
    KeyboardAway {
        if (input.focused && !readOnly) left?.invoke() ?: focus.clearFocus()
    }
    CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
        TextField(
            value = input.value,
            onValueChange = input::type,
            readOnly = readOnly,
            enabled = enabled,
            modifier =
                modifier
                    .onGloballyPositioned { placed = it }
                    .predictionSwipes(windowWidth, { placed }) { shown }
                    .testTag(if (launcher) "new-session" else "message")
                    .semantics { if (launcher) contentDescription = placeholder }
                    .focusRequester(requester)
                    .onFocusChanged {
                        input.focus(it.isFocused)
                        if (it.isFocused) activate?.invoke()
                        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
                            typing.value = it.isFocused
                    }
                    .onPreviewKeyEvent { event ->
                        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                        val key = event.nativeKeyEvent
                        if (
                            onReturn != null &&
                                (event.key == Key.Enter || event.key == Key.NumPadEnter) &&
                                key.hasNoModifiers() &&
                                key.flags and android.view.KeyEvent.FLAG_SOFT_KEYBOARD == 0
                        ) {
                            if (key.repeatCount == 0) onReturn()
                            return@onPreviewKeyEvent true
                        }
                        val list = input.suggestions ?: return@onPreviewKeyEvent false
                        when (event.key) {
                            Key.DirectionUp -> list.move(-1)
                            Key.DirectionDown -> list.move(1)
                            Key.Tab -> {
                                if (!event.nativeKeyEvent.hasNoModifiers())
                                    return@onPreviewKeyEvent false
                                val row =
                                    list.rows.getOrNull(list.active)
                                        ?: return@onPreviewKeyEvent false
                                input.pick(list, row)
                                true
                            }
                            else -> false
                        }
                    },
            placeholder = {
                if (prediction == null)
                    Text(placeholder, maxLines = 1, overflow = TextOverflow.Ellipsis)
                else
                    Text(
                        revealHidden(prediction.text),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        inlineContent = marks,
                    )
            },
            trailingIcon =
                prediction?.let {
                    {
                        Chip("Use", "use-suggestion", label = "Use the suggestion") {
                            it.accept()
                            requester.requestFocus()
                        }
                    }
                },
            colors = clearField(),
        )
    }
    BackHandler(enabled = input.suggestions != null) { input.dismiss() }
    KeyPasteDialog(input)
}

/** A text field that draws nothing but its text, for one that stands in a box already. */
@Composable
internal fun clearField() =
    TextFieldDefaults.colors(
        focusedContainerColor = Color.Transparent,
        unfocusedContainerColor = Color.Transparent,
        disabledContainerColor = Color.Transparent,
        errorContainerColor = Color.Transparent,
        focusedIndicatorColor = Color.Transparent,
        unfocusedIndicatorColor = Color.Transparent,
        disabledIndicatorColor = Color.Transparent,
        errorIndicatorColor = Color.Transparent,
    )
