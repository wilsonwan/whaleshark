package io.github.wilsonwan.whaleshark

import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.PageRecord
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlin.math.roundToInt

private const val ARRIVAL = 240
private const val SWAP = 120
private val barWithSteps = 310.dp
private val fadeHeight = 104.dp

internal fun visualName(title: String) = "Visual: ${revealHidden(title).text}"

/**
 * A page of the agent as a part of the reply. The [keep] hears by how many pixels it grew, so that
 * what the person reads can stay in its place.
 */
@Composable
internal fun VisualItem(page: ItemContent.Page, visuals: Visuals?, keep: (Float) -> Unit) {
    val visual = visuals?.let { remember(it, page.page) { it.hold(page.page, page.title) } }
    val removed = if (visual == null) page.removed else visual.state == VisualState.REMOVED
    Column(
        Modifier.fillMaxWidth().testTag("visual-${page.page}").semantics {
            contentDescription = visualName(visual?.title ?: page.title)
            isTraversalGroup = true
        }
    ) {
        if (removed) VisualTitle(page.title, detail = VISUAL_REMOVED)
        else if (visual != null) {
            DisposableEffect(visual) {
                visuals.near(visual, true)
                onDispose {
                    visual.bounds = null
                    visuals.near(visual, false)
                }
            }
            val notice = visuals.notice(visual)
            if (notice != null) VisualNotice(notice) { visuals.again(visual) }
            else ReplyFrame(visuals, visual, keep)
            val muted = MaterialTheme.colorScheme.onSurfaceVariant
            VisualBar(
                visuals,
                visual,
                muted,
                title = { VisualTitle(visual.title, Modifier.weight(1f)) },
            ) {
                IconAction(
                    LineIcons.maximize2,
                    "Full screen",
                    "visual-full-${page.page}",
                    tint = muted,
                ) {
                    visuals.open(visual)
                }
                VisualMenu(visuals, visual, muted)
            }
            VisualProblem(visual)
        }
    }
}

/** The steps between versions go below the title when they would leave it no room. */
@Composable
internal fun VisualBar(
    visuals: Visuals,
    visual: Visual,
    tint: Color,
    modifier: Modifier = Modifier,
    gap: Dp = 0.dp,
    title: @Composable RowScope.() -> Unit,
    actions: @Composable RowScope.() -> Unit,
) {
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val beside = maxWidth >= barWithSteps * LocalDensity.current.fontScale
        Column(horizontalAlignment = Alignment.End) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(gap), Alignment.CenterVertically) {
                title()
                if (beside) VisualVersions(visuals, visual, tint)
                actions()
            }
            if (!beside) VisualVersions(visuals, visual, tint)
        }
    }
}

/** Steps through the versions of a visual that has more than one. */
@Composable
private fun VisualVersions(visuals: Visuals, visual: Visual, tint: Color) {
    if (visual.versions < 2 || visual.state == VisualState.REMOVED) return
    val connected = visuals.connection() != null
    val place = visual.place
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconAction(
            LineIcons.chevronLeft,
            "Earlier version",
            "visual-earlier-${visual.id}",
            enabled = connected && place > 1,
            tint = tint,
        ) {
            visuals.step(visual, -1)
        }
        Text(
            "$place of ${visual.versions}",
            Modifier.testTag("visual-versions-${visual.id}").semantics {
                liveRegion = LiveRegionMode.Polite
            },
            color = tint,
            softWrap = false,
            style = quietText.copy(fontFeatureSettings = "tnum"),
        )
        IconAction(
            LineIcons.chevronRight,
            "Later version",
            "visual-later-${visual.id}",
            enabled = connected && place < visual.versions,
            tint = tint,
        ) {
            visuals.step(visual, 1)
        }
    }
}

@Composable
internal fun VisualProblem(visual: Visual, modifier: Modifier = Modifier) {
    val problem = visual.problem ?: return
    Text(
        remember(problem) { revealHidden("Could not go back to this one. $problem") },
        modifier.testTag("visual-problem").semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.error,
        inlineContent = marks,
        style = quietText,
    )
}

@Composable
private fun VisualTitle(title: String, modifier: Modifier = Modifier, detail: String? = null) =
    Text(
        remember(title, detail) {
            revealHidden(if (detail == null) title else "$title · $detail")
        },
        modifier,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        inlineContent = marks,
        maxLines = if (detail == null) lineLimit else Int.MAX_VALUE,
        overflow = TextOverflow.Ellipsis,
        style = quietText,
    )

@Composable
private fun ReplyFrame(visuals: Visuals, visual: Visual, keep: (Float) -> Unit) {
    val density = LocalDensity.current
    val shown = visual.state == VisualState.SHOWN
    val height = remember(visual) { Animatable(visual.height, Dp.VectorConverter) }
    val kept by rememberUpdatedState(keep)
    var arrived by remember(visual) { mutableStateOf(shown) }
    LaunchedEffect(visual, visual.height, shown) {
        val from = height.value
        var last = from
        fun follow(value: Dp) {
            kept(with(density) { (value - last).toPx() })
            last = value
        }
        if (arrived) {
            height.snapTo(visual.height)
            follow(visual.height)
        } else if (shown) {
            arrived = true
            height.animateTo(visual.height, tween(ARRIVAL, easing = FastOutSlowInEasing)) {
                follow(value)
            }
        }
    }
    LaunchedEffect(shown) { if (!shown) arrived = false }
    Box(
        Modifier.fillMaxWidth()
            .height(height.value)
            .clipToBounds()
            .onGloballyPositioned { visual.bounds = it.boundsInWindow() }
            .testTag("visual-frame-${visual.id}")
    ) {
        LiveFrame(
            visual.frame.takeIf { visuals.full?.visual !== visual },
            Modifier.fillMaxWidth().wrapContentHeight(Alignment.Top, true),
            visual.title,
            LocalQuotes.current,
        )
        val away = visuals.full?.visual === visual
        VisualPicture(visual, away || visual.moving) { if (!away) visual.picture = null }
        Waiting(shown || away)
        if (shown && visual.cut) Cut(visual) { visuals.open(visual) }
    }
}

/** Lets the [visuals] run while the person can see the app. */
@Composable
internal fun ShowVisuals(visuals: Visuals?) {
    val context = LocalContext.current
    val phase by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val seen = phase.isAtLeast(Lifecycle.State.STARTED)
    if (visuals != null && seen)
        DisposableEffect(visuals, context) {
            visuals.enter(context)
            onDispose { visuals.leave(context) }
        }
}

/** The size of a visual's text in percent, so that it grows with the text around it. */
internal fun visualZoom(density: Density) =
    with(density) { VISUAL_TEXT_SIZE.sp.toPx() / VISUAL_TEXT_SIZE.dp.toPx() * 100 }.roundToInt()

/** Shows the running page. The view moves here from where it was before. */
internal class PageSelection(val title: String, val actions: QuoteActions)

@Composable
internal fun LiveFrame(
    frame: PageFrame?,
    modifier: Modifier,
    title: String,
    actions: QuoteActions?,
) {
    val zoom = visualZoom(LocalDensity.current)
    val context = LocalContext.current
    val css = remember(context, context.colourThemes()) { visualCss(context) }
    AndroidView(
        factory = { FrameLayout(it) },
        modifier = modifier.testTag("visual-content"),
        update = {
            frame?.style = css
            frame?.textZoom = zoom
            frame?.selection = actions?.let { PageSelection(title, it) }
            if (frame == null) it.removeAllViews()
            else if (frame.parent !== it) {
                (frame.parent as? ViewGroup)?.removeView(frame)
                it.removeAllViews()
                it.addView(frame)
            }
        },
        onRelease = FrameLayout::removeAllViews,
    )
}

/** Stands in for the page while it moves to another place, and then fades into it. */
@Composable
internal fun BoxScope.VisualPicture(visual: Visual, shown: Boolean, gone: () -> Unit = {}) {
    val alpha =
        animateFloatAsState(if (shown) 1f else 0f, tween(if (shown) 0 else SWAP)) {
            if (it == 0f) gone()
        }
    val picture = visual.picture ?: return
    Image(
        picture,
        contentDescription = null,
        Modifier.matchParentSize()
            .graphicsLayer { this.alpha = if (shown) 1f else alpha.value }
            .background(LocalLookColors.current.sheet),
        alignment = Alignment.TopStart,
        contentScale = ContentScale.FillWidth,
    )
}

/** The quiet place of a page that is not there yet, which clears away once it is. */
@Composable
internal fun BoxScope.Waiting(shown: Boolean) {
    val alpha = animateFloatAsState(if (shown) 0f else 1f, tween(if (shown) ARRIVAL else 0))
    val drawn by remember { derivedStateOf { alpha.value > 0f } }
    if (!drawn) return
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.matchParentSize()
            .graphicsLayer { this.alpha = alpha.value }
            .background(LocalLookColors.current.sheet)
            .background(colors.surfaceContainer, MaterialTheme.shapes.medium)
            .then(
                if (shown) Modifier
                else
                    Modifier.testTag("visual-loading").semantics {
                        contentDescription = "Loading visual"
                    }
            )
    )
}

@Composable
private fun BoxScope.Cut(visual: Visual, open: () -> Unit) {
    val look = LocalLookColors.current
    Box(
        Modifier.fillMaxWidth()
            .height(fadeHeight)
            .align(Alignment.BottomCenter)
            .background(Brush.verticalGradient(listOf(look.sheet.copy(alpha = 0f), look.sheet)))
    )
    Surface(
        open,
        Modifier.align(Alignment.BottomCenter)
            .padding(bottom = 4.dp)
            .heightIn(min = touchTarget)
            .testTag("visual-all-${visual.id}")
            .semantics { role = Role.Button },
        shape = CircleShape,
        color = look.box,
        contentColor = MaterialTheme.colorScheme.onSurface,
        border = BorderStroke(1.dp, look.boxLine),
        shadowElevation = 2.dp,
    ) {
        Box(Modifier.padding(horizontal = 20.dp), contentAlignment = Alignment.Center) {
            Text("Show all", style = MaterialTheme.typography.labelLarge)
        }
    }
}

/** Why a page is not there, and whether trying again may help. */
internal class VisualNoticeWords(
    val text: String,
    /** What the button that loads the page says. */
    val again: String? = null,
    val old: MachineSessions? = null,
)

internal fun Visuals.notice(visual: Visual) =
    when (visual.state) {
        VisualState.IDLE,
        VisualState.LOADING,
        VisualState.SHOWN -> null
        VisualState.OFFLINE -> VisualNoticeWords("Not connected to $machineName.")
        VisualState.REMOVED -> VisualNoticeWords(VISUAL_REMOVED)
        VisualState.OLD_SERVER ->
            VisualNoticeWords("The server is too old to show visuals here.", old = machine)
        VisualState.OLD_WEBVIEW ->
            VisualNoticeWords("Update Android System WebView to see this visual.")
        VisualState.FAILED -> VisualNoticeWords("This visual did not load.", again = "Try again")
        VisualState.STOPPED ->
            VisualNoticeWords("This visual stopped the app last time.", again = "Show")
    }

@Composable
internal fun VisualNotice(
    notice: VisualNoticeWords,
    modifier: Modifier = Modifier,
    again: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    Surface(
        modifier.fillMaxWidth().testTag("visual-notice"),
        MaterialTheme.shapes.medium,
        colors.surfaceContainer,
        colors.onSurfaceVariant,
    ) {
        FlowRow(
            Modifier.heightIn(min = 64.dp).padding(horizontal = 16.dp, vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                Modifier.weight(1f).widthIn(min = 180.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                Icon(LineIcons.triangleAlert, contentDescription = null, Modifier.size(20.dp))
                Text(notice.text, style = quietText)
            }
            notice.again?.let { Action(it, "visual-again", onClick = again) }
            notice.old?.let { UpdateHere(it) }
        }
    }
}

@Composable
internal fun VisualMenu(
    visuals: Visuals,
    visual: Visual,
    tint: Color,
    upright: Boolean = false,
) {
    var open by remember { mutableStateOf(false) }
    var listing by remember { mutableStateOf(false) }
    val connection = visuals.connection()
    Box {
        IconAction(
            if (upright) LineIcons.ellipsisVertical else LineIcons.ellipsis,
            "More about this visual",
            "visual-menu-${visual.id}",
            tint = tint,
        ) {
            listing = false
            open = true
        }
        RoundMenu(open, { open = false }) {
            if (!listing || connection == null) {
                if (visual.earlier != null)
                    MenuItem(
                        "Go back to this one",
                        LineIcons.history,
                        "visual-go-back",
                        enabled = connection != null,
                    ) {
                        open = false
                        visuals.goBack(visual)
                    }
                MenuItem(
                    "Reload",
                    LineIcons.refreshCw,
                    "visual-reload",
                    enabled = connection != null,
                ) {
                    open = false
                    visuals.load(visual)
                }
                MenuItem(
                    "Other visuals",
                    LineIcons.images,
                    "visual-others",
                    enabled = connection != null,
                ) {
                    listing = true
                }
            } else
                key(connection) {
                    OtherVisuals(visuals, visual, connection) {
                        open = false
                        visuals.open(it)
                    }
                }
        }
    }
}

@Composable
private fun OtherVisuals(
    visuals: Visuals,
    visual: Visual,
    connection: Connected,
    choose: (PageRecord) -> Unit,
) {
    var result by remember { mutableStateOf<SessionResult<List<PageRecord>>?>(null) }
    val timeline by visuals.store.snapshot.collectAsState()
    LaunchedEffect(timeline.pages) {
        result = null
        result = visuals.pages(connection)
    }
    when (val list = result) {
        null -> MenuItem("Loading…", null, "visuals-loading", enabled = false) {}
        is SessionResult.Failure ->
            MenuItem(revealHidden(list.message).text, null, "visuals-failed", enabled = false) {}
        is SessionResult.Success -> {
            val others = list.value.filter { it.id != visual.id }
            if (others.isEmpty())
                MenuItem("No other visuals", null, "visuals-none", enabled = false) {}
            for (page in others) MenuItem(
                revealHidden(page.title).text,
                null,
                "visual-open-${page.id}",
                enabled = !page.removed,
            ) {
                if (visuals.accepts(connection)) choose(page)
            }
        }
    }
}
