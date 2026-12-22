package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.sheetCorner

private const val WINDOW_SHARE = 0.87f
private val widest = 344.dp
private val fling = 400.dp
private const val PAGE_SHIFT = 0.09f
private const val PAGE_SHRINK = 0.06f
private const val DIM = 0.55f

/** The [position] is 0 while the sheet is away and 1 once it is open. */
@Stable
internal class SideSheetState(open: Boolean = false) {
    var open by mutableStateOf(open)
    var dragged by mutableStateOf(false)
        private set

    var position by mutableFloatStateOf(if (open) 1f else 0f)
        private set

    var velocity = 0f
        private set

    var releases by mutableIntStateOf(0)
        private set

    var width by mutableFloatStateOf(1f)

    val visible by derivedStateOf { this.open || dragged || position > 0f }

    fun start() {
        dragged = true
    }

    fun drag(pixels: Float) {
        position = (position + pixels / width).coerceIn(0f, 1f)
    }

    fun release(pixelsPerSecond: Float, fast: Float) {
        velocity = pixelsPerSecond / width
        open =
            when {
                pixelsPerSecond > fast -> true
                pixelsPerSecond < -fast -> false
                else -> position > 0.5f
            }
        dragged = false
        releases++
    }

    suspend fun settle() {
        animate(
            position,
            if (open) 1f else 0f,
            velocity,
            spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = 0.001f),
        ) { value, _ ->
            position = value.coerceIn(0f, 1f)
        }
        velocity = 0f
    }

    companion object {
        val saver = Saver<SideSheetState, Boolean>({ it.open }, { SideSheetState(it) })
    }
}

@Composable
internal fun rememberSideSheet() =
    rememberSaveable(saver = SideSheetState.saver) { SideSheetState() }

/**
 * Lets a sideways drag move the sheet. A child that scrolls sideways takes the drag first, and so
 * does the system at the edges of the window.
 */
@Composable
internal fun Modifier.opens(sheet: SideSheetState, swipeLeft: (() -> Unit)? = null): Modifier {
    val fast = with(LocalDensity.current) { fling.toPx() }
    val distance = with(LocalDensity.current) { 48.dp.toPx() }
    val mirrored = LocalLayoutDirection.current == LayoutDirection.Rtl
    var moved by remember { mutableFloatStateOf(0f) }
    return draggable(
        rememberDraggableState {
            moved += it
            sheet.drag(if (mirrored) -it else it)
        },
        Orientation.Horizontal,
        onDragStarted = {
            moved = 0f
            sheet.start()
        },
        onDragStopped = {
            val sign = if (mirrored) -1 else 1
            sheet.release(it * sign, fast)
            if (!sheet.open && moved * sign < -distance) swipeLeft?.invoke()
        },
    )
}

/** Holds a page, and over it a sheet from the left that the [state] opens. */
@Composable
internal fun SideSheet(
    state: SideSheetState,
    wide: Boolean,
    sheet: @Composable ColumnScope.() -> Unit,
    page: @Composable () -> Unit,
) {
    val moves = !wide && ValueAnimator.areAnimatorsEnabled()
    val width = minOf(LocalWindowInfo.current.containerDpSize.width * WINDOW_SHARE, widest)
    val pixels = with(LocalDensity.current) { width.toPx() }
    val side = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1 else 1
    SideEffect { state.width = pixels }
    LaunchedEffect(state.open, state.dragged, state.releases) { if (!state.dragged) state.settle() }
    Box(
        Modifier.fillMaxSize()
            .graphicsLayer {
                if (!moves || state.position == 0f) return@graphicsLayer
                transformOrigin = TransformOrigin(if (side == 1) 0f else 1f, 0.5f)
                translationX = side * size.width * PAGE_SHIFT * state.position
                val scale = 1 - PAGE_SHRINK * state.position
                scaleX = scale
                scaleY = scale
                shape = RoundedCornerShape(sheetCorner * state.position)
                clip = true
            }
            .then(
                if (state.open)
                    Modifier.clearAndSetSemantics {}
                        .focusProperties { onEnter = { cancelFocusChange() } }
                        .focusGroup()
                else Modifier
            )
    ) {
        page()
    }
    if (!state.visible) return
    CoverConversation()
    val focusManager = LocalFocusManager.current
    val focus = remember { FocusRequester() }
    LaunchedEffect(state.open) {
        if (state.open) {
            focusManager.clearFocus()
            focus.requestFocus()
        }
    }
    val colors = MaterialTheme.colorScheme
    Box(Modifier.fillMaxSize().opens(state)) {
        Box(
            Modifier.fillMaxSize()
                .graphicsLayer { alpha = DIM * state.position }
                .background(colors.scrim)
                .pointerInput(state) { detectTapGestures { state.open = false } }
        )
        Surface(
            Modifier.width(width)
                .fillMaxHeight()
                .graphicsLayer { translationX = side * (state.position - 1) * size.width }
                .testTag("side-sheet")
                .pointerInput(Unit) { detectTapGestures {} }
                .semantics {
                    paneTitle = "Menu"
                    isTraversalGroup = true
                    dismiss {
                        state.open = false
                        true
                    }
                }
                .focusRequester(focus)
                .focusGroup(),
            RoundedCornerShape(topEnd = sheetCorner, bottomEnd = sheetCorner),
            colors.surfaceBright,
            colors.onSurface,
        ) {
            Column(
                Modifier.windowInsetsPadding(
                    WindowInsets.safeDrawing.only(
                        WindowInsetsSides.Vertical + WindowInsetsSides.Start
                    )
                ),
                content = sheet,
            )
        }
    }
    BackHandler(state.open) { state.open = false }
}
