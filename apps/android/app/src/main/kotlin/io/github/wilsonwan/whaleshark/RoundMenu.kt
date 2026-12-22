package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import io.github.wilsonwan.whaleshark.theme.menuCorner

private const val MENU_IN = 170
private const val MENU_OUT = 100
private const val MENU_START = 0.6f
private val shadowRoom = 12.dp

internal class MenuPlace(val offset: IntOffset, val origin: TransformOrigin)

/**
 * Puts a menu under its button, or over it where there is no room below, on the side that keeps it
 * in the window. It grows from the corner at the button. The [size] has [margin] pixels around it
 * for the shadow.
 */
internal fun menuPlace(
    anchor: IntRect,
    window: IntSize,
    direction: LayoutDirection,
    size: IntSize,
    margin: Int,
): MenuPlace {
    val fromLeft = anchor.left - margin
    val fromRight = anchor.right - size.width + margin
    fun fits(x: Int) = x + margin >= 0 && x + size.width - margin <= window.width
    val left =
        if (direction == LayoutDirection.Ltr) fits(fromLeft) || !fits(fromRight)
        else !fits(fromRight)
    val below = anchor.bottom - margin
    val above = anchor.top - size.height + margin
    val under = below + size.height - margin <= window.height || above + margin < 0
    val x =
        (if (left) fromLeft else fromRight).coerceIn(
            -margin,
            (window.width - size.width + margin).coerceAtLeast(-margin),
        )
    val y =
        (if (under) below else above).coerceIn(
            -margin,
            (window.height - size.height + margin).coerceAtLeast(-margin),
        )
    return MenuPlace(
        IntOffset(x, y),
        TransformOrigin(if (left) 0f else 1f, if (under) 0f else 1f),
    )
}

/** A menu that grows from the button whose box it is in. */
@Composable
internal fun RoundMenu(open: Boolean, dismiss: () -> Unit, content: @Composable () -> Unit) {
    val shown = remember { MutableTransitionState(false) }
    shown.targetState = open
    if (shown.isIdle && !shown.currentState) return
    val margin = with(LocalDensity.current) { shadowRoom.roundToPx() }
    var origin by remember { mutableStateOf(TransformOrigin(1f, 0f)) }
    val position =
        remember(margin) {
            object : PopupPositionProvider {
                override fun calculatePosition(
                    anchorBounds: IntRect,
                    windowSize: IntSize,
                    layoutDirection: LayoutDirection,
                    popupContentSize: IntSize,
                ) =
                    menuPlace(anchorBounds, windowSize, layoutDirection, popupContentSize, margin)
                        .also { origin = it.origin }
                        .offset
            }
        }
    Popup(position, dismiss, PopupProperties(focusable = true)) {
        CoverConversation()
        val grown =
            rememberTransition(shown).animateFloat({
                tween(if (targetState) MENU_IN else MENU_OUT)
            }) {
                if (it) 1f else 0f
            }
        val look = LocalLookColors.current
        Box(Modifier.pointerInput(Unit) { detectTapGestures { dismiss() } }.padding(shadowRoom)) {
            Surface(
                Modifier.graphicsLayer {
                    alpha = grown.value
                    scaleX = MENU_START + (1 - MENU_START) * grown.value
                    scaleY = scaleX
                    transformOrigin = origin
                },
                RoundedCornerShape(menuCorner),
                look.box,
                MaterialTheme.colorScheme.onSurface,
                shadowElevation = 6.dp,
                border = BorderStroke(1.dp, look.boxLine),
            ) {
                Column(
                    Modifier.width(IntrinsicSize.Max)
                        .widthIn(180.dp, 320.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(vertical = 8.dp)
                ) {
                    content()
                }
            }
        }
    }
}
