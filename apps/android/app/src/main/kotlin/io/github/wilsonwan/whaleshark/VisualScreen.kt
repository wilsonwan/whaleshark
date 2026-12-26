package io.github.wilsonwan.whaleshark

import android.view.WindowManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

private const val GROW = 240
private val pageSide = 20.dp
private val widestPage = 1200.dp

private class RectShape(private val rect: Rect) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density) =
        Outline.Rectangle(rect)
}

/** Draws a layer as if its [page] lay over the [place] at first and in its own place at last. */
private fun Modifier.growsFrom(place: Rect?, page: () -> Rect?, progress: () -> Float) =
    graphicsLayer {
        val part = progress()
        if (part == 1f) return@graphicsLayer
        val to = page()
        if (place == null || place.isEmpty || to == null || to.isEmpty) {
            alpha = part
            return@graphicsLayer
        }
        val first = place.width / to.width
        val scale = lerp(first, 1f, part)
        transformOrigin = TransformOrigin(0f, 0f)
        scaleX = scale
        scaleY = scale
        translationX = lerp(place.left - to.left * first, 0f, part)
        translationY = lerp(place.top - to.top * first, 0f, part)
        val cut = Rect(to.left, to.top, to.right, to.top + place.height / first)
        shape = RectShape(lerp(cut, Rect(0f, 0f, size.width, size.height), part))
        clip = true
    }

/** One visual over the whole window. It is the same running page, moved here and back. */
@Composable
internal fun VisualScreen(visuals: Visuals, full: FullVisual) {
    CoverConversation()
    val visual = full.visual
    val progress = remember { Animatable(0f) }
    val travels by remember { derivedStateOf { progress.value < 1f } }
    val place = remember(full.closing) { visual.bounds }
    LaunchedEffect(full.closing) {
        progress.animateTo(if (full.closing) 0f else 1f, tween(GROW, easing = FastOutSlowInEasing))
        if (full.closing) visuals.closeFull()
    }
    Dialog(
        visuals::leaveFull,
        DialogProperties(
            dismissOnClickOutside = false,
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
        ),
    ) {
        val shell = (LocalView.current.parent as? DialogWindowProvider)?.window
        val light = !isSystemInDarkTheme()
        SideEffect {
            if (shell == null) return@SideEffect
            shell.setWindowAnimations(0)
            shell.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            WindowCompat.getInsetsController(shell, shell.decorView).run {
                isAppearanceLightStatusBars = light
                isAppearanceLightNavigationBars = light
            }
        }
        var layer by remember { mutableStateOf<LayoutCoordinates?>(null, neverEqualPolicy()) }
        var page by remember { mutableStateOf<Rect?>(null) }
        Column(
            Modifier.fillMaxSize()
                .growsFrom(place, { page }) { progress.value }
                .onGloballyPositioned { layer = it }
                .background(LocalLookColors.current.sheet)
                .testTag("visual-screen")
                .semantics { paneTitle = visualName(visual.title) }
                .safeDrawingPadding()
        ) {
            OnSheet {
                VisualBar(
                    visuals,
                    visual,
                    LocalContentColor.current,
                    Modifier.padding(horizontal = 6.dp, vertical = 8.dp),
                    gap = 6.dp,
                    title = {
                        IconAction(
                            LineIcons.x,
                            "Close",
                            "visual-close",
                            onClick = visuals::leaveFull,
                        )
                        Text(
                            remember(visual.title) { revealHidden(visual.title) },
                            Modifier.weight(1f).semantics { heading() },
                            inlineContent = marks,
                            maxLines = lineLimit,
                            overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.titleLarge,
                        )
                    },
                ) {
                    VisualMenu(visuals, visual, LocalContentColor.current, upright = true)
                }
                VisualProblem(visual, Modifier.padding(horizontal = pageSide))
                val notice = visuals.notice(visual)
                val room =
                    Modifier.align(Alignment.CenterHorizontally)
                        .widthIn(max = widestPage)
                        .padding(horizontal = pageSide)
                        .fillMaxWidth()
                if (notice != null) VisualNotice(notice, room) { visuals.again(visual) }
                else
                    MessageText {
                        Box(
                            room.weight(1f).padding(top = 8.dp).onGloballyPositioned {
                                page = layer?.localBoundingBoxOf(it, clipBounds = false)
                            }
                        ) {
                            LiveFrame(
                                visual.frame,
                                Modifier.fillMaxSize(),
                                visual.title,
                                visuals.machine.quoteActions(
                                    visuals.store.session,
                                    visuals::leaveFull,
                                ),
                            )
                            VisualPicture(visual, travels || visual.moving)
                            Waiting(visual.state == VisualState.SHOWN)
                        }
                    }
            }
        }
    }
}
