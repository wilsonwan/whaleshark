package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.CornerSize
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.SecureFlagPolicy
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlin.math.roundToInt

private val dismissDistance = 96.dp
private val dismissVelocity = 800.dp

/**
 * A [tall] sheet takes the whole height. In a wide window it keeps to the right half, so that
 * nothing lies on a fold in the middle.
 */
@Composable
internal fun Sheet(
    title: String,
    dismiss: () -> Unit,
    tall: Boolean = false,
    heading: Boolean = true,
    secure: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    CoverConversation()
    val close by rememberUpdatedState(dismiss)
    Dialog(
        onDismissRequest = dismiss,
        properties =
            DialogProperties(
                usePlatformDefaultWidth = false,
                decorFitsSystemWindows = false,
                securePolicy = if (secure) SecureFlagPolicy.SecureOn else SecureFlagPolicy.Inherit,
            ),
    ) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect { window?.setWindowAnimations(R.style.SheetMotion) }
        BoxWithConstraints(
            Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { close() } }
        ) {
            val wide = maxWidth >= 600.dp
            val density = LocalDensity.current
            var offset by remember { mutableFloatStateOf(0f) }
            val drag = rememberDraggableState { offset = (offset + it).coerceAtLeast(0f) }
            Surface(
                Modifier.align(if (wide) Alignment.BottomEnd else Alignment.BottomCenter)
                    .width(if (wide) maxWidth / 2 else maxWidth)
                    .then(if (tall) Modifier.fillMaxHeight() else Modifier)
                    .windowInsetsPadding(WindowInsets.statusBars)
                    .padding(top = 16.dp)
                    .offset { IntOffset(0, offset.roundToInt()) }
                    .pointerInput(Unit) { detectTapGestures {} }
                    .semantics {
                        paneTitle = title
                        dismiss {
                            close()
                            true
                        }
                    },
                shape =
                    MaterialTheme.shapes.extraLarge.copy(
                        bottomStart = CornerSize(0.dp),
                        bottomEnd = CornerSize(0.dp),
                    ),
                color = MaterialTheme.colorScheme.surfaceContainerLow,
            ) {
                OnSheet {
                    Column(Modifier.imePadding().navigationBarsPadding()) {
                        Column(
                            Modifier.fillMaxWidth()
                                .draggable(
                                    drag,
                                    Orientation.Vertical,
                                    onDragStopped = { velocity ->
                                        val far = with(density) { dismissDistance.toPx() }
                                        val fast = with(density) { dismissVelocity.toPx() }
                                        if (offset > far || velocity > fast) close()
                                        else offset = 0f
                                    },
                                )
                        ) {
                            Box(
                                Modifier.align(Alignment.CenterHorizontally)
                                    .padding(vertical = 14.dp)
                                    .size(32.dp, 4.dp)
                                    .background(
                                        MaterialTheme.colorScheme.outlineVariant,
                                        CircleShape,
                                    )
                            )
                            if (heading)
                                Text(
                                    title,
                                    Modifier.padding(horizontal = 16.dp).semantics { heading() },
                                    style = MaterialTheme.typography.titleLarge,
                                )
                        }
                        content()
                    }
                }
            }
        }
    }
}

/** A search over the list of a sheet, which owns its text. */
@Composable
internal fun SheetSearch(field: TextFieldState, label: String, tag: String) {
    val colors = MaterialTheme.colorScheme
    Surface(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        CircleShape,
        fillColor(),
        colors.onSurface,
    ) {
        Row(
            Modifier.padding(start = 16.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                LineIcons.search,
                contentDescription = null,
                Modifier.size(20.dp),
                tint = colors.onSurfaceVariant,
            )
            BasicTextField(
                field,
                Modifier.weight(1f).heightIn(min = touchTarget).testTag(tag).semantics {
                    contentDescription = label
                },
                textStyle =
                    MaterialTheme.typography.bodyLarge.copy(color = LocalContentColor.current),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                lineLimits = TextFieldLineLimits.SingleLine,
                cursorBrush = SolidColor(colors.primary),
                decorator = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (field.text.isEmpty())
                            Text(
                                label,
                                color = colors.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodyLarge,
                            )
                        inner()
                    }
                },
            )
            if (field.text.isNotEmpty())
                IconAction(LineIcons.x, "Clear", "$tag-clear") { field.clearText() }
        }
    }
}
