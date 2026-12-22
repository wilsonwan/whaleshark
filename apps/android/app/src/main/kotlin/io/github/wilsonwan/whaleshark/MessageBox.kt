package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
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
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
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
 * dictates, the row holds the recording. A [prediction] takes the place of the [placeholder]. The
 * line of a [waiting] request stands above the text.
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
    permissions: Permissions? = null,
    waiting: (@Composable () -> Unit)? = null,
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
                DraftAttachments(input, input.draft, busy || recording)
                Layout({
                    DraftField(
                        input,
                        Modifier.heightIn(max = minOf(limit, room * PANE_SHARE))
                            .then(if (grown) Modifier else Modifier.widen(12.dp)),
                        enabled,
                        if (recording) owner.listening() else placeholder,
                        recording || (launcher && busy),
                        focus,
                        left,
                        prediction.takeUnless { recording },
                        activate,
                        launcher,
                    )
                    Box(Modifier.padding(messageControlPadding).zIndex(1f)) {
                        if (recording) CancelDictation(owner)
                        else
                            Plus(input, attachable, busy, permissions, activate.takeIf { launcher })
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
                        if (!recording) actions()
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
    permissions: Permissions?,
    activate: (() -> Unit)?,
) {
    var requested by remember(input) { mutableStateOf(false) }
    val target = input.attachmentTarget().takeUnless { busy }
    val offers = attachable || permissions != null
    if (activate != null && !busy && offers)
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
            requested,
            { requested = false },
            permissions,
        ) { files, errors ->
            input.attach(target, files, errors)
        }
    else if (permissions != null && !busy) {
        var menu by remember { mutableStateOf(false) }
        LaunchedEffect(requested) {
            if (requested) menu = true
            requested = false
        }
        PlusMenu(menu, { menu = it }, permissions = permissions)
    } else PlusButton("attach-off", enabled = false) {}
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
) {
    val focus = LocalFocusManager.current
    val windowWidth = LocalWindowInfo.current.containerSize.width
    var placed by remember { mutableStateOf<LayoutCoordinates?>(null) }
    val shown by rememberUpdatedState(prediction)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val typing = retain(input) { mutableStateOf(false) }
    LaunchedEffect(typing, requester) { if (typing.value) requester.requestFocus() }
    DisposableEffect(input) { onDispose { input.focus(false) } }
    SideEffect { input.validate() }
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
                        val list = input.suggestions ?: return@onPreviewKeyEvent false
                        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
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

internal class Alternative(
    val label: String,
    val detail: String? = null,
    val icon: ImageVector? = null,
    val act: () -> Unit,
)

/**
 * The [disabled] text says why the button cannot be used. The alternatives open on a long press.
 */
@Composable
internal fun SendButton(
    label: String,
    tag: String,
    disabled: String?,
    alternatives: List<Alternative> = emptyList(),
    send: () -> Unit,
) {
    val enabled = disabled == null
    val offered = alternatives.takeIf { enabled }.orEmpty()
    var open by remember(enabled) { mutableStateOf(false) }
    Box {
        Box(
            Modifier.size(touchTarget)
                .clip(CircleShape)
                .testTag(tag)
                .semantics {
                    contentDescription = label
                    if (disabled != null) stateDescription = disabled
                    if (offered.isNotEmpty())
                        customActions = offered.map {
                            CustomAccessibilityAction(it.label) {
                                it.act()
                                true
                            }
                        }
                }
                .combinedClickable(
                    enabled = enabled,
                    role = Role.Button,
                    onLongClickLabel = "More".takeIf { offered.isNotEmpty() },
                    onLongClick = { open = true }.takeIf { offered.isNotEmpty() },
                    onClick = send,
                ),
            contentAlignment = Alignment.Center,
        ) {
            Disc(enabled, size = 40.dp) {
                Icon(LineIcons.arrowUp, contentDescription = null, Modifier.size(20.dp))
            }
        }
        RoundMenu(open && offered.isNotEmpty(), { open = false }) {
            for (item in offered) MenuItem(
                item.label,
                item.icon,
                "send-${item.label}",
                item.detail,
            ) {
                open = false
                item.act()
            }
        }
    }
}

@Composable
internal fun StopButton(enabled: Boolean, stop: () -> Unit) {
    Box(
        Modifier.size(touchTarget)
            .clip(CircleShape)
            .testTag("stop")
            .semantics { contentDescription = "Stop" }
            .combinedClickable(enabled = enabled, role = Role.Button, onClick = stop),
        contentAlignment = Alignment.Center,
    ) {
        val color = LocalContentColor.current.copy(alpha = if (enabled) 1f else DISABLED_ALPHA)
        QuietDisc {
            Box(Modifier.size(15.dp).border(2.dp, color, RoundedCornerShape(4.dp)))
        }
    }
}
