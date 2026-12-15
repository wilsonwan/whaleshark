package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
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
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import io.github.wilsonwan.whaleshark.theme.LineIcons

private val boxShape = RoundedCornerShape(28.dp)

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

/** The [room] is the height of the pane the box stands in. */
@Composable
internal fun MessageBox(
    input: MessageInput,
    placeholder: String,
    room: Dp,
    enabled: Boolean,
    attachable: Boolean,
    readOnly: Boolean = false,
    busy: Boolean = false,
    actions: @Composable RowScope.() -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val window = LocalWindowInfo.current.containerSize.height
    val limit = with(LocalDensity.current) { window.toDp() } * WINDOW_SHARE
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(top = 8.dp),
        shape = boxShape,
        color = colors.surfaceContainer,
        border =
            BorderStroke(
                1.dp,
                if (input.draft.attempted != null) colors.error else colors.outlineVariant,
            ),
    ) {
        Column {
            DraftAttachments(input, input.draft, busy)
            Row(verticalAlignment = Alignment.Bottom) {
                Box(Modifier.padding(4.dp).zIndex(1f)) {
                    val target = input.attachmentTarget().takeUnless { busy }
                    if (target != null)
                        AttachButton(
                            target.agent.images,
                            target.agent.files,
                            target,
                            { input.current(target) },
                        ) { files, errors ->
                            input.attach(target, files, errors)
                        }
                    else if (attachable)
                        IconAction(LineIcons.plus, ATTACH, "attach-off", enabled = false) {}
                    else Spacer(Modifier.width(4.dp))
                }
                DraftField(
                    input,
                    Modifier.weight(1f)
                        .heightIn(max = minOf(limit, room * PANE_SHARE))
                        .widen(12.dp),
                    enabled,
                    placeholder,
                    readOnly,
                )
                Row(Modifier.padding(4.dp).zIndex(1f), content = actions)
            }
        }
    }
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

@Composable
internal fun DraftField(
    input: MessageInput,
    modifier: Modifier,
    enabled: Boolean,
    placeholder: String,
    readOnly: Boolean = false,
) {
    DisposableEffect(input) { onDispose { input.focus(false) } }
    SideEffect { input.validate() }
    CompositionLocalProvider(LocalSaveableStateRegistry provides null) {
        TextField(
            value = input.value,
            onValueChange = input::change,
            readOnly = readOnly,
            enabled = enabled,
            modifier =
                modifier
                    .testTag("message")
                    .onFocusChanged { input.focus(it.isFocused) }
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
                Text(placeholder, maxLines = 1, overflow = TextOverflow.Ellipsis)
            },
            colors =
                TextFieldDefaults.colors(
                    focusedContainerColor = Color.Transparent,
                    unfocusedContainerColor = Color.Transparent,
                    disabledContainerColor = Color.Transparent,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                    disabledIndicatorColor = Color.Transparent,
                ),
        )
    }
    BackHandler(enabled = input.suggestions != null) { input.dismiss() }
}

internal class Alternative(val label: String, val act: () -> Unit)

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
            Disc(enabled) {
                Icon(LineIcons.arrowUp, contentDescription = null, Modifier.size(20.dp))
            }
        }
        DropdownMenu(expanded = open && offered.isNotEmpty(), onDismissRequest = { open = false }) {
            CoverConversation()
            for (item in offered) DropdownMenuItem(
                text = { Text(item.label) },
                onClick = {
                    open = false
                    item.act()
                },
            )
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
        Disc(enabled) { StopMark() }
    }
}

@Composable
internal fun StopMark() =
    Box(Modifier.size(13.dp).background(LocalContentColor.current, RoundedCornerShape(3.dp)))
