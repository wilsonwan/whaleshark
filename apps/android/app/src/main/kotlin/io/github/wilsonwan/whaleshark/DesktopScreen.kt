package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.AndroidEmbeddedExternalSurface
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.roundToIntSize
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest

/** A pinch or a turn of the phone passes through many sizes. */
private const val SETTLE_TIME = 300L

@Composable
internal fun DesktopScreen(
    shown: ShownDevice,
    name: String,
    hold: DeviceHold?,
    obstacle: String?,
    stopped: Boolean,
    isEmpty: Boolean,
    devices: (() -> Unit)?,
    back: () -> Unit,
) {
    val control = shown.control
    val held = hold?.takeIf { it.isHeld }
    BackHandler(onBack = held?.giveBack ?: back)
    val window = LocalWindowInfo.current.containerDpSize
    val landscape = window.width > window.height
    if (landscape) HideSystemBars()
    val image = shown.still
    val size = shown.size
    val status = if (held == null) "Watching desktop" else "The agent waits"
    var keys by remember(held) { mutableStateOf(false) }
    val keyboard = typing()
    DisposableEffect(keyboard) {
        onDispose { if (keyboard) keys = false }
    }
    val awake = if (held != null) Modifier.keepScreenOn() else Modifier
    Column(
        awake
            .fillMaxSize()
            .background(Color.Black)
            .safeDrawingPadding()
            .testTag("device-over-window")
            .semantics { paneTitle = "Desktop of $name" },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val message =
            when {
                obstacle != null -> obstacle
                stopped -> "This desktop has stopped."
                shown.failure != null -> shown.failure
                else -> null
            }
        if (message != null || size == null) {
            Column(
                Modifier.weight(1f)
                    .widthIn(max = 480.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
                Alignment.CenterHorizontally,
            ) {
                Text(
                    message ?: "Waiting for the desktop…",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = Color.White,
                    textAlign = TextAlign.Center,
                )
                when {
                    obstacle == null && !stopped && shown.failure != null ->
                        Action(
                            "Try again",
                            "retry-device",
                            look = Look.FILLED,
                            onClick = shown::retry,
                        )
                    obstacle == null && stopped && devices != null ->
                        Action("Devices", "all-devices", look = Look.FILLED, onClick = devices)
                    else -> Action("Back", "leave-device", look = Look.FILLED, onClick = back)
                }
            }
            return@Column
        }
        val zoom = remember(size) { PictureZoom() }
        LaunchedEffect(shown, zoom) {
            snapshotFlow { zoom.shown.roundToIntSize() }
                .collectLatest {
                    delay(SETTLE_TIME)
                    if (it != IntSize.Zero) shown.showAt(it)
                }
        }
        val refusal = control?.message
        var bar by remember(held, landscape, refusal) { mutableStateOf(true) }
        val timeout =
            LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
                3000L,
                containsText = true,
                containsControls = true,
            ) ?: 3000L
        LaunchedEffect(bar, landscape, held, timeout, control?.pending, refusal) {
            if (bar && landscape && held == null && control?.pending != true) {
                delay(timeout)
                bar = false
            }
        }
        if (held != null && control == null)
            LaunchedEffect(shown) {
                while (true) {
                    delay(15000)
                    shown.act(DeviceInputs.arrive())
                }
            }
        @Composable
        fun Controls() {
            Row(
                Modifier.widthIn(max = 680.dp)
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surface, MaterialTheme.shapes.extraLarge)
                    .padding(horizontal = 8.dp, vertical = 4.dp),
                Arrangement.spacedBy(8.dp),
                Alignment.CenterVertically,
            ) {
                if (held != null) KeyboardButton(held.typing) { keys = it }
                else RoundAction(LineIcons.arrowLeft, "Back", "leave-device", onClick = back)
                Text(
                    status,
                    Modifier.weight(1f).testTag("device-control").semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    color = MaterialTheme.colorScheme.onSurface,
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (hold != null)
                    Action(
                        if (held == null) "Take over" else "Give back",
                        if (held == null) "take-control" else "give-back",
                        look = Look.FILLED,
                        enabled = control?.pending != true,
                        onClick = held?.giveBack ?: hold.take,
                    )
            }
        }
        Box(Modifier.fillMaxWidth().weight(1f), Alignment.TopCenter) {
            val pixels = IntSize(size.width, size.height)
            Zoomable(
                pixels,
                "Desktop of $name",
                zoom,
                Modifier.testTag("device-screen").semantics {
                    if (!bar) {
                        stateDescription = status
                        customActions =
                            listOf(
                                CustomAccessibilityAction("Show controls") {
                                    bar = true
                                    true
                                }
                            )
                    }
                },
                held?.let { Modifier.controlsDesktop(zoom, it.typing) },
                tap = { if (landscape) bar = !bar },
            ) {
                // It moves and grows with the picture, which a surface of its own window does not.
                AndroidEmbeddedExternalSurface(Modifier.fillMaxSize(), surfaceSize = pixels) {
                    onSurface { surface, _, _ ->
                        surface.onDestroyed { shown.hide(this) }
                        shown.show(surface, turned = false)
                    }
                }
                if (image != null)
                    Image(
                        remember(image) { image.asImageBitmap() },
                        contentDescription = null,
                        Modifier.fillMaxSize(),
                    )
            }
            if (bar && refusal != null)
                Text(
                    refusal,
                    Modifier.align(Alignment.BottomCenter)
                        .background(MaterialTheme.colorScheme.surface)
                        .padding(12.dp)
                        .semantics { liveRegion = LiveRegionMode.Polite },
                    color = MaterialTheme.colorScheme.onSurface,
                    textAlign = TextAlign.Center,
                )
            if (!shown.showing)
                Text(
                    "Waiting for the desktop…",
                    Modifier.align(Alignment.Center).semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    color = Color.White,
                )
            else if (isEmpty) EmptyDesktop(Modifier.align(Alignment.Center))
            if (landscape && held == null && bar) Box(Modifier.padding(8.dp)) { Controls() }
        }
        if (held != null || !landscape)
            BoxWithConstraints {
                Column(
                    Modifier.heightIn(max = maxHeight * 0.6f).verticalScroll(rememberScrollState()),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(Modifier.padding(8.dp)) { Controls() }
                    if (held != null && keys)
                        Box(
                            Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface),
                            Alignment.Center,
                        ) {
                            DesktopKeyRow(held.typing)
                        }
                }
            }
    }
}

@Composable
private fun EmptyDesktop(modifier: Modifier) =
    Column(
        modifier
            .padding(8.dp)
            .background(MaterialTheme.colorScheme.surface, MaterialTheme.shapes.large)
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            "Nothing is open on this desktop",
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodyMedium,
        )
        Text(
            "Ask the agent to open a program.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodySmall,
        )
    }
