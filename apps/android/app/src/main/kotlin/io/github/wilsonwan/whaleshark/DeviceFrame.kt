package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.AndroidExternalSurface
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import io.github.wilsonwan.whaleshark.protocol.DeviceImage
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

private val bezel = 8.dp
private val corner = 26.dp
private val haloGap = 4.dp
private val haloLine = 5.dp
private val edgeColor = Color.White.copy(alpha = 0.3f)
private val dimText = Color.White.copy(alpha = 0.7f)
private const val SLOW = 700L
private const val BAR_STAYS = 3000L

/** The shape of a common phone, until the device tells its own. */
private val usualSize = DeviceImage.Size(1080, 2400)

/** Gives a screen of this [size] all the room there is, less an edge [around] it. */
private fun Modifier.fits(size: DeviceImage.Size, around: Dp) = layout { child, room ->
    val edges = 2 * around.roundToPx()
    val width = (room.maxWidth - edges).coerceAtLeast(1)
    val height = (room.maxHeight - edges).coerceAtLeast(1)
    val scale = minOf(width.toFloat() / size.width, height.toFloat() / size.height)
    val placed =
        child.measure(
            Constraints.fixed(
                (size.width * scale).roundToInt() + edges,
                (size.height * scale).roundToInt() + edges,
            )
        )
    layout(placed.width, placed.height) { placed.place(0, 0) }
}

/** Covers the corners of what is inside, as a surface has none that are round. */
private fun Modifier.ring() = drawWithContent {
    drawContent()
    val whole = Rect(0f, 0f, size.width, size.height)
    val ring = Path()
    ring.fillType = PathFillType.EvenOdd
    ring.addRoundRect(RoundRect(whole, CornerRadius(corner.toPx())))
    ring.addRoundRect(RoundRect(whole.deflate(bezel.toPx()), CornerRadius((corner - bezel).toPx())))
    drawPath(ring, Color.Black)
}

/** A line around what is inside, with a gap and outside of its bounds. */
private fun Modifier.halo(color: Color) = drawBehind {
    val out = (haloGap + haloLine / 2).toPx()
    drawRoundRect(
        color,
        Offset(-out, -out),
        Size(size.width + 2 * out, size.height + 2 * out),
        CornerRadius(corner.toPx() + out),
        Stroke(haloLine.toPx()),
    )
}

/** The screen of a device in a dark frame, as large as fits. */
@Composable
internal fun DeviceInFrame(
    shown: ShownDevice,
    name: String,
    isAsleep: Boolean,
    act: ((ByteArray) -> Unit)?,
    modifier: Modifier,
) {
    val outer = RoundedCornerShape(corner)
    val held = MaterialTheme.colorScheme.primary
    Box(modifier, contentAlignment = Alignment.Center) {
        Box(
            Modifier.fits(shown.size ?: usualSize, bezel)
                .then(if (act != null) Modifier.halo(held) else Modifier)
                .shadow(10.dp, outer, clip = false)
                .border(1.dp, edgeColor, outer)
                .ring()
                .padding(bezel)
        ) {
            DevicePicture(shown, name, turned = false, isAsleep, act)
        }
    }
}

/** The picture of a device, a quarter clockwise with [turned]. With [act] it takes touches. */
@Composable
private fun DevicePicture(
    shown: ShownDevice,
    name: String,
    turned: Boolean,
    isAsleep: Boolean,
    act: ((ByteArray) -> Unit)?,
) {
    var slow by remember(shown) { mutableStateOf(false) }
    LaunchedEffect(shown, shown.showing) {
        slow = false
        if (shown.showing) return@LaunchedEffect
        delay(SLOW)
        slow = true
    }
    Box(
        Modifier.fillMaxSize()
            .testTag("device-screen")
            .semantics { contentDescription = "Screen of $name" }
            .then(if (act == null) Modifier else Modifier.touchesDevice(turned, act)),
        contentAlignment = Alignment.Center,
    ) {
        val pixels = shown.size?.let { IntSize(it.width, it.height) } ?: IntSize.Zero
        key(shown, turned) {
            AndroidExternalSurface(
                Modifier.fillMaxSize(),
                surfaceSize = if (turned) IntSize(pixels.height, pixels.width) else pixels,
            ) {
                onSurface { surface, _, _ ->
                    surface.onDestroyed { shown.hide(this) }
                    shown.show(surface, turned)
                }
            }
        }
        val still = shown.still
        when {
            still != null && !shown.paused ->
                Image(
                    remember(still) { still.asImageBitmap() },
                    contentDescription = null,
                    if (turned) Modifier.quarterTurned() else Modifier.fillMaxSize(),
                    contentScale = ContentScale.Fit,
                )
            shown.paused || !shown.showing ->
                Box(Modifier.fillMaxSize().background(Color.Black), Alignment.Center) {
                    if (shown.paused || slow && !isAsleep)
                        Text(
                            "Waiting for the picture…",
                            color = dimText,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                }
        }
        if (isAsleep && !shown.paused)
            Box(if (turned) Modifier.quarterTurned() else Modifier, Alignment.Center) {
                Text(
                    if (act == null) "The screen is off."
                    else "The screen is off. Touch it to turn it on.",
                    Modifier.padding(24.dp).semantics { liveRegion = LiveRegionMode.Polite },
                    color = dimText,
                    textAlign = TextAlign.Center,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
    }
}

/** Lays the content out for the room on its side, and turns it a quarter clockwise into it. */
private fun Modifier.quarterTurned() = layout { child, room ->
    val placed = child.measure(Constraints.fixed(room.maxHeight, room.maxWidth))
    layout(room.maxWidth, room.maxHeight) {
        placed.place((room.maxWidth - placed.width) / 2, (room.maxHeight - placed.height) / 2)
    }
}
    .rotate(90f)

/**
 * A device that is held sideways, over the whole window. With [turned] it is drawn for a person who
 * turns the phone too.
 */
@Composable
internal fun DeviceOverWindow(
    shown: ShownDevice,
    name: String,
    turned: Boolean,
    isAsleep: Boolean,
    hold: DeviceHold?,
    status: @Composable () -> Unit,
    modifier: Modifier,
    back: () -> Unit,
) {
    val held = hold?.takeIf { it.isHeld }
    BackHandler(onBack = back)
    HideSystemBars()
    val size = shown.size ?: return
    var bar by remember { mutableStateOf(true) }
    val stays =
        LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
            BAR_STAYS,
            containsText = true,
            containsControls = true,
        ) ?: BAR_STAYS
    LaunchedEffect(bar, stays, held != null) {
        if (held != null) bar = true
        if (!bar || held != null) return@LaunchedEffect
        delay(stays)
        bar = false
    }
    Box(
        modifier
            .fillMaxSize()
            .background(Color.Black)
            .then(if (turned) Modifier else Modifier.imePadding())
            .testTag("device-over-window")
            .semantics { paneTitle = name }
            .then(
                if (held != null) Modifier
                else
                    Modifier.clickable(
                        interactionSource = null,
                        indication = null,
                        onClickLabel = if (bar) "Hide the name" else "Show the name",
                        role = Role.Button,
                    ) {
                        bar = !bar
                    }
            ),
        contentAlignment = Alignment.Center,
    ) {
        val strip = if (held == null) 0.dp else stripWidth()
        Box(
            Modifier.fillMaxSize()
                .padding(
                    end = if (turned) 0.dp else strip,
                    bottom = if (turned) strip else 0.dp,
                ),
            Alignment.Center,
        ) {
            Box(
                Modifier.fits(
                    if (turned) DeviceImage.Size(size.height, size.width) else size,
                    around = 0.dp,
                )
            ) {
                DevicePicture(shown, name, turned, isAsleep, held?.typing?.let { it::act })
            }
        }
        Box(if (turned) Modifier.quarterTurned() else Modifier.fillMaxSize()) {
            if (held != null)
                DeviceStrip(
                    held,
                    status,
                    hasKeyboard = !turned,
                    Modifier.align(Alignment.CenterEnd),
                )
            AnimatedVisibility(bar && held == null, enter = fadeIn(), exit = fadeOut()) {
                Row(
                    Modifier.fillMaxWidth().padding(cutout(turned)).padding(12.dp),
                    Arrangement.spacedBy(12.dp),
                    Alignment.CenterVertically,
                ) {
                    RoundAction(LineIcons.arrowLeft, "Back", "leave-device", onClick = back)
                    Box(Modifier.weight(1f)) {
                        Text(
                            name,
                            Modifier.background(
                                    Color.Black.copy(alpha = 0.6f),
                                    MaterialTheme.shapes.small,
                                )
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                            color = Color.White,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                    if (hold != null) TakeControl(hold)
                }
            }
        }
    }
}

@Composable
private fun cutout(turned: Boolean): PaddingValues {
    val upright = WindowInsets.displayCutout.asPaddingValues()
    return if (turned) PaddingValues(start = upright.calculateTopPadding()) else upright
}

/** They come back for a moment with a swipe from the edge. */
@Composable
internal fun HideSystemBars() {
    val window = LocalActivity.current?.window ?: return
    DisposableEffect(window) {
        val bars = WindowCompat.getInsetsController(window, window.decorView)
        val before = bars.systemBarsBehavior
        bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        bars.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            bars.show(WindowInsetsCompat.Type.systemBars())
            bars.systemBarsBehavior = before
        }
    }
}
