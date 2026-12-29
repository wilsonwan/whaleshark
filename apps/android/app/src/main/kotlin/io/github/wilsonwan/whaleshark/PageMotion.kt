package io.github.wilsonwan.whaleshark

import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.navigation3.ui.LocalNavAnimatedContentScope

private const val PAGE_IN = 200
private const val PAGE_OUT = 150
internal val pageSlide = 24.dp

/** How one page takes the place of another. */
internal enum class Move {
    CUT,
    FADE,
    SLIDE,
}

internal val tabRoots = Place.entries.map { "$it" } + "home"

/**
 * The move between two pages, by their routes. A tab fades to a tab, a session cuts to a session.
 * In a [wide] window the list of projects stays in place as a chat opens beside it.
 */
internal fun moveBetween(from: Any, to: Any, wide: Boolean = false): Move {
    fun session(route: Any) =
        route is String && (route.startsWith("session/") || route.startsWith(PROJECT_STARTING))
    return when {
        from in tabRoots && to in tabRoots -> Move.FADE
        session(to) && (session(from) || wide && from == "${Place.MISSIONS}") -> Move.CUT
        else -> Move.SLIDE
    }
}

/** The move that goes on in the window, or the last one there was. */
@Stable
internal class PageMotion {
    private var move by mutableStateOf(Move.CUT)
    private var forward by mutableStateOf(true)
    private var held by mutableStateOf(false)

    val millis
        get() = if (forward) PAGE_IN else PAGE_OUT

    /**
     * One of the two pages stays opaque under the other, so that what both share does not blink.
     */
    fun start(from: Any, to: Any, forward: Boolean, wide: Boolean = false): ContentTransform {
        move = moveBetween(from, to, wide)
        this.forward = forward
        held = false
        return when {
            move == Move.CUT -> EnterTransition.None togetherWith ExitTransition.None
            forward -> fadeIn(tween(PAGE_IN)) togetherWith fadeOut(tween(1, delayMillis = PAGE_IN))
            else -> EnterTransition.None togetherWith fadeOut(tween(PAGE_OUT))
        }
    }

    /** The page goes back under a finger that can stop anywhere, so it moves out as a whole. */
    fun follow(from: Any, to: Any, rightEdge: Boolean): ContentTransform {
        move = moveBetween(from, to)
        forward = false
        held = true
        return EnterTransition.None togetherWith
            if (move == Move.CUT) ExitTransition.None
            else
                slideOutHorizontally(tween(PAGE_OUT, easing = LinearEasing)) { width ->
                    if (rightEdge) -width else width
                }
    }

    fun shift(state: EnterExitState): Float {
        if (move != Move.SLIDE || held) return 0f
        val side = if (forward) 1f else -1f
        return when (state) {
            EnterExitState.PreEnter -> side
            EnterExitState.Visible -> 0f
            EnterExitState.PostExit -> -side
        }
    }
}

/** Null where pages do not move, such as the list beside a page. */
internal val LocalPageMotion = staticCompositionLocalOf<PageMotion?> { null }

/** Slides a part of a page while the page comes or goes. The parts that stay go without it. */
@Composable
internal fun Modifier.slidesWithPage(): Modifier {
    val motion = LocalPageMotion.current ?: return this
    val shift =
        LocalNavAnimatedContentScope.current.transition.animateFloat(
            { tween(motion.millis) },
            "page slide",
        ) {
            motion.shift(it)
        }
    val side = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1 else 1
    return graphicsLayer { translationX = shift.value * side * pageSlide.toPx() }
}
