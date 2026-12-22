package io.github.wilsonwan.whaleshark

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.pageTitle
import io.github.wilsonwan.whaleshark.theme.smallTitleSize
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal val barSide = 14.dp
private val barTop = 6.dp
private val barBottom = 12.dp
private val titleSide = 16.dp
private val titleGap = 10.dp
private val titleTop = 2.dp
private val titleBottom = 18.dp
private val lowWindow = 480.dp
private const val SETTLE = 150
private const val THIN_FROM = 0.6f
private val titleScale = smallTitleSize.value / pageTitle.fontSize.value

/** Where the title of a page is on its way from under the buttons to beside them. */
@Stable
internal class TitleState(collapsed: Boolean = false) {
    /** 0 under the buttons and 1 beside them. */
    var fraction by mutableFloatStateOf(if (collapsed) 1f else 0f)
        private set

    /** In a window that is too low for a large title, it stays beside the buttons. */
    var still by mutableStateOf(false)

    val shown
        get() = if (still) 1f else fraction

    /** The end where the title last came to rest. */
    var collapsed by mutableStateOf(collapsed)
        private set

    /** The way of the sheet in pixels. */
    var travel = 0f

    private var settling: Job? = null

    /** Moves the title by a drag and returns the part of [pixels] that it used. */
    fun drag(pixels: Float): Float {
        if (still || travel == 0f) return 0f
        settling?.cancel()
        val before = fraction
        fraction = (before - pixels / travel).coerceIn(0f, 1f)
        if (fraction == 0f || fraction == 1f) collapsed = fraction == 1f
        return (before - fraction) * travel
    }

    /** Goes on to the nearer end. */
    fun settle(scope: CoroutineScope) {
        val end = if (fraction > 0.5f) 1f else 0f
        if (fraction == end) return
        settling?.cancel()
        settling = scope.launch {
            animate(fraction, end, animationSpec = tween(SETTLE)) { value, _ -> fraction = value }
            collapsed = end == 1f
        }
    }

    fun expand() {
        settling?.cancel()
        fraction = 0f
        collapsed = false
    }

    companion object {
        val saver = Saver<TitleState, Boolean>({ it.collapsed }, { TitleState(it) })
    }
}

@Composable
internal fun rememberTitleState() = rememberSaveable(saver = TitleState.saver) { TitleState() }

/** Gives a drag on the list of a page first to a pull that goes on, then to the title. */
private class TopScroll(
    private val title: TitleState?,
    private val pull: PullState,
    private val scope: CoroutineScope,
    private val refresh: () -> Refresh?,
) : NestedScrollConnection {
    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (available.y >= 0) return Offset.Zero
        val pushed = pull.push(available.y)
        val moved = title?.drag(available.y - pushed) ?: 0f
        return Offset(0f, pushed + moved)
    }

    override fun onPostScroll(
        consumed: Offset,
        available: Offset,
        source: NestedScrollSource,
    ): Offset {
        if (available.y <= 0) return Offset.Zero
        val moved = title?.drag(available.y) ?: 0f
        val left = available.y - moved
        val refresh = refresh()
        if (left <= 0 || source != NestedScrollSource.UserInput || refresh?.going != false)
            return Offset(0f, moved)
        pull.pull(left)
        return available.copy(x = 0f)
    }

    override suspend fun onPreFling(available: Velocity) =
        if (pull.release { refresh()?.start() }) available else Velocity.Zero

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        title?.settle(scope)
        return Velocity.Zero
    }
}

/** Lets the list in [content] move the [title] and be pulled down for a [refresh]. */
@Composable
internal fun Modifier.topScroll(
    title: TitleState?,
    pull: PullState,
    refresh: Refresh?,
): Modifier {
    val scope = rememberCoroutineScope()
    val current = rememberUpdatedState(refresh)
    val scroll = remember(title, pull, scope) { TopScroll(title, pull, scope) { current.value } }
    return nestedScroll(scroll)
}

/**
 * A page of a tab in a narrow window: its buttons, its [title] and one sheet. The title and the
 * sheet move while the [content] scrolls, in the layout alone, so that nothing is composed again.
 *
 * While there is a [search] it takes the place of the buttons and the title. The [bottom] stays
 * where it is while pages change, and is given the height it may grow to.
 */
@Composable
internal fun TopPage(
    title: String,
    state: TitleState,
    leading: @Composable () -> Unit,
    actions: @Composable () -> Unit,
    search: HeaderSearch?,
    modifier: Modifier = Modifier,
    bottom: (@Composable (room: Dp) -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val slide = Modifier.slidesWithPage()
    val searching = search != null
    Layout(
        contents =
            listOf(
                { Box(Modifier.sheet()) },
                {
                    Column(
                        slide
                            .clip(sheetShape)
                            .then(if (bottom == null) Modifier.bottomInset() else Modifier)
                    ) {
                        OnSheet { content() }
                    }
                },
                { if (bottom != null) PageBottom(bottom) },
                {
                    if (search != null) Box(slide) { SearchHeader(search) }
                    else Box(slide) { leading() }
                },
                { if (!searching) Box(slide) { actions() } },
                { if (!searching) TravellingTitle(title, state, slide) },
            ),
        modifier = modifier.fillMaxSize(),
    ) { parts, constraints ->
        val (back, body, foot, first, last) = parts
        val name = parts.last()
        val width = constraints.maxWidth
        val height = constraints.maxHeight
        val free = Constraints(maxWidth = width, maxHeight = height)
        val side = barSide.roundToPx()
        val start = first.first().measure(free)
        val end = last.firstOrNull()?.measure(free)
        val buttons = maxOf(start.height, end?.height ?: 0, touchTarget.roundToPx())
        val bar = if (searching) start.height else (barTop + barBottom).roundToPx() + buttons
        val beside = side + start.width + titleGap.roundToPx()
        val heading =
            name.firstOrNull()?.let {
                val space = width - beside - side - (end?.width ?: 0)
                val widest = minOf(width - 2 * titleSide.roundToPx(), (space / titleScale).toInt())
                it.measure(Constraints(maxWidth = widest.coerceAtLeast(0)))
            }
        state.still = height < lowWindow.roundToPx()
        val travel =
            if (heading == null || state.still) 0f
            else heading.height + (titleTop + titleBottom).roundToPx().toFloat()
        state.travel = travel
        val top = bar + (travel * (1 - state.fraction)).roundToInt()
        val rest = bar + if (state.collapsed) 0 else travel.roundToInt()
        val footer =
            foot
                .firstOrNull()
                ?.measure(Constraints(width, width, 0, (height - rest).coerceAtLeast(0)))
        val under = (height - top).coerceAtLeast(0)
        val sheet = back.first().measure(Constraints.fixed(width, under))
        val list =
            body
                .first()
                .measure(Constraints.fixed(width, (under - (footer?.height ?: 0)).coerceAtLeast(0)))
        layout(width, height) {
            sheet.place(0, top)
            list.place(0, top)
            footer?.place(0, height - footer.height)
            if (searching) start.place(0, 0)
            else {
                val row = barTop.roundToPx()
                start.placeRelative(side, row + (buttons - start.height) / 2)
                end?.placeRelative(width - side - end.width, row + (buttons - end.height) / 2)
            }
            heading?.let {
                val way = titleWay(state.shown, travel / TITLE_TRAVEL.toPx())
                val from = bar + titleTop.toPx() + it.height / 2f
                val to = barTop.toPx() + buttons / 2f
                val x = titleSide.toPx() + (beside - titleSide.toPx()) * way.across
                val y = from + (to - from) * way.up - it.height / 2f
                it.placeRelativeWithLayer(x.roundToInt(), y.roundToInt()) {
                    scaleX = 1 - (1 - titleScale) * state.shown
                    scaleY = scaleX
                    transformOrigin =
                        TransformOrigin(
                            if (layoutDirection == LayoutDirection.Rtl) 1f else 0f,
                            0.5f,
                        )
                }
            }
        }
    }
}

/** The way of the sheet with text of the usual size. */
internal val TITLE_TRAVEL = 56.dp

internal class TitleWay(val across: Float, val up: Float)

/**
 * How far the title has come across and up at [fraction] of its way. It goes across first, and
 * earlier the larger the text is, by [stretch], so that it passes beside the button and not over
 * it.
 */
internal fun titleWay(fraction: Float, stretch: Float) =
    TitleWay(1 - (1 - fraction).pow(2 * stretch.coerceAtLeast(1f)), fraction)

@Composable
private fun TravellingTitle(title: String, state: TitleState, modifier: Modifier) {
    fun thin() = ((state.shown - THIN_FROM) / (1 - THIN_FROM)).coerceIn(0f, 1f)
    val colors = MaterialTheme.colorScheme
    Box(modifier.testTag("page-title")) {
        Text(
            title,
            Modifier.graphicsLayer { alpha = 1 - thin() }.semantics { heading() },
            color = colors.onBackground,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = pageTitle,
        )
        Text(
            title,
            Modifier.graphicsLayer { alpha = thin() }.clearAndSetSemantics {},
            color = colors.onBackground,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = pageTitle,
        )
    }
}
