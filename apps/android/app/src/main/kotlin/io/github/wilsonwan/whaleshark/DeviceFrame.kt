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
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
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

/** The screen of a device in a dark frame, as large as fits. */
@Composable
internal fun DeviceInFrame(shown: ShownDevice, name: String, modifier: Modifier) {
    val outer = RoundedCornerShape(corner)
    Box(modifier, contentAlignment = Alignment.Center) {
        Box(
            Modifier.fits(shown.size ?: usualSize, bezel)
                .shadow(10.dp, outer, clip = false)
                .border(1.dp, edgeColor, outer)
                .ring()
                .padding(bezel)
        ) {
            DevicePicture(shown, name, turned = false)
        }
    }
}

/** The picture of a device, a quarter clockwise with [turned]. */
@Composable
private fun DevicePicture(shown: ShownDevice, name: String, turned: Boolean) {
    var slow by remember(shown) { mutableStateOf(false) }
    LaunchedEffect(shown, shown.showing) {
        slow = false
        if (shown.showing) return@LaunchedEffect
        delay(SLOW)
        slow = true
    }
    Box(
        Modifier.fillMaxSize().testTag("device-screen").semantics {
            contentDescription = "Screen of $name"
        },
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
            still != null ->
                Image(
                    remember(still) { still.asImageBitmap() },
                    contentDescription = null,
                    if (turned) Modifier.quarterTurned() else Modifier.fillMaxSize(),
                    contentScale = ContentScale.Fit,
                )
            !shown.showing ->
                Box(Modifier.fillMaxSize().background(Color.Black), Alignment.Center) {
                    if (slow)
                        Text(
                            "Waiting for the picture…",
                            color = dimText,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                }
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
    modifier: Modifier,
    back: () -> Unit,
) {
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
    LaunchedEffect(bar, stays) {
        if (!bar) return@LaunchedEffect
        delay(stays)
        bar = false
    }
    Box(
        modifier
            .fillMaxSize()
            .background(Color.Black)
            .testTag("device-over-window")
            .semantics { paneTitle = name }
            .clickable(
                interactionSource = null,
                indication = null,
                onClickLabel = if (bar) "Hide the name" else "Show the name",
                role = Role.Button,
            ) {
                bar = !bar
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.fits(
                if (turned) DeviceImage.Size(size.height, size.width) else size,
                around = 0.dp,
            )
        ) {
            DevicePicture(shown, name, turned)
        }
        Box(if (turned) Modifier.quarterTurned() else Modifier.fillMaxSize()) {
            AnimatedVisibility(bar, enter = fadeIn(), exit = fadeOut()) {
                Row(
                    Modifier.padding(cutout(turned)).padding(12.dp),
                    Arrangement.spacedBy(12.dp),
                    Alignment.CenterVertically,
                ) {
                    RoundAction(LineIcons.arrowLeft, "Back", "leave-device", onClick = back)
                    Text(
                        name,
                        Modifier.background(
                                Color.Black.copy(alpha = 0.6f),
                                MaterialTheme.shapes.small,
                            )
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        color = Color.White,
                        style = MaterialTheme.typography.titleMedium,
                    )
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
private fun HideSystemBars() {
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
