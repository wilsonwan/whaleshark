package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The pictures of one message, one at a time over the whole window. */
@Composable
internal fun PictureViewer(store: PictureStore, viewing: Viewing) {
    CoverConversation()
    val close = { store.viewing = null }
    Dialog(
        close,
        DialogProperties(
            dismissOnClickOutside = false,
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
        ),
    ) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        SideEffect {
            if (window == null) return@SideEffect
            WindowCompat.getInsetsController(window, window.decorView).run {
                isAppearanceLightStatusBars = false
                isAppearanceLightNavigationBars = false
            }
        }
        val pager = rememberPagerState(viewing.index) { viewing.pictures.size }
        LaunchedEffect(pager) { snapshotFlow { pager.settledPage }.collect { viewing.index = it } }
        val picture = viewing.pictures[pager.currentPage]
        var zoomed by remember { mutableStateOf(false) }
        CompositionLocalProvider(LocalContentColor provides Color.White) {
            Column(
                Modifier.fillMaxSize()
                    .background(Color.Black)
                    .testTag("picture-screen")
                    .semantics { paneTitle = "Picture" }
                    .safeDrawingPadding()
            ) {
                PictureBar(store, picture, pager.currentPage, viewing.pictures.size, close)
                HorizontalPager(
                    pager,
                    Modifier.weight(1f).fillMaxWidth().testTag("picture-pager"),
                    userScrollEnabled = !zoomed,
                    pageSpacing = 16.dp,
                ) { index ->
                    WholePicture(store, viewing.pictures[index], index == pager.currentPage) {
                        zoomed = it
                    }
                }
            }
        }
    }
}

@Composable
private fun PictureBar(
    store: PictureStore,
    picture: Picture,
    index: Int,
    count: Int,
    close: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember(picture) { mutableStateOf(false) }
    var saved by remember(picture) { mutableStateOf(false) }
    var problem by remember(picture) { mutableStateOf<String?>(null) }
    fun CoroutineScope.with(work: suspend (PictureFile) -> String?) = launch {
        busy = true
        problem =
            when (val read = store.export(picture)) {
                is PictureRead.Failed -> read.words
                is PictureRead.Ready -> work(read.file)
            }
        busy = false
    }
    Row(
        Modifier.padding(horizontal = 6.dp, vertical = 8.dp),
        Arrangement.spacedBy(6.dp),
        Alignment.CenterVertically,
    ) {
        IconAction(LineIcons.x, "Close", "picture-close", onClick = close)
        Column(Modifier.weight(1f)) {
            Text(
                remember(picture) { revealHidden(picture.name) },
                Modifier.semantics { heading() },
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.titleMedium,
            )
            if (count > 1)
                Text(
                    "${index + 1} of $count",
                    Modifier.testTag("picture-place"),
                    style = MaterialTheme.typography.bodySmall,
                )
        }
        IconAction(LineIcons.share2, "Share", "picture-share", enabled = !busy) {
            scope.with { file ->
                val folder = (context.applicationContext as WhalesharkApp).captures.await()
                context.sharePicture(folder, picture.name, file)
            }
        }
        var copied by remember(picture) { mutableStateOf(false) }
        LaunchedEffect(copied) {
            if (copied) {
                delay(2000)
                copied = false
            }
        }
        IconAction(
            if (copied) LineIcons.check else LineIcons.copy,
            if (copied) "Picture copied" else "Copy picture",
            "picture-copy",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            enabled = !busy,
        ) {
            scope.with { file ->
                context.copyPicture(picture.name, file).also { copied = it == null }
            }
        }
        IconAction(
            if (saved) LineIcons.check else LineIcons.download,
            if (saved) "Saved" else "Save to the phone",
            "picture-save",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            enabled = !busy && !saved,
        ) {
            scope.with { file ->
                context.savePicture(picture.name, file).also { saved = it == null }
            }
        }
    }
    problem?.let {
        Text(
            it,
            Modifier.padding(horizontal = 18.dp, vertical = 8.dp).semantics {
                liveRegion = LiveRegionMode.Polite
            },
        )
    }
}

@Composable
private fun WholePicture(
    store: PictureStore,
    picture: Picture,
    current: Boolean,
    zooming: (Boolean) -> Unit,
) {
    var attempt by remember(picture) { mutableIntStateOf(0) }
    val drawing = store.drawing(picture, fullRoom, attempt)
    val zoom = remember(picture) { PictureZoom() }
    LaunchedEffect(current, zoom) {
        if (current) snapshotFlow { zoom.zoomed }.collect { zooming(it) } else zoom.reset()
    }
    Box(Modifier.fillMaxSize().clipToBounds(), Alignment.Center) {
        when (drawing) {
            Drawing.Waiting ->
                CircularProgressIndicator(
                    Modifier.testTag("picture-loading").semantics {
                        contentDescription = "Loading picture"
                    },
                    color = Color.White,
                )
            is Drawing.Missing ->
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(drawing.words, Modifier.padding(horizontal = 24.dp))
                    TextButton(
                        { attempt++ },
                        Modifier.heightIn(min = touchTarget).testTag("picture-retry"),
                        colors = ButtonDefaults.textButtonColors(contentColor = Color.White),
                    ) {
                        Text("Try again")
                    }
                }
            is Drawing.Shown -> {
                val label = remember(picture) { "Picture, ${revealHidden(picture.name).text}" }
                ZoomablePicture(
                    drawing.image,
                    drawing.size,
                    label,
                    zoom,
                    Modifier.testTag("picture-whole"),
                )
            }
        }
    }
}

@Composable
internal fun ZoomablePicture(
    image: ImageBitmap,
    pixels: IntSize,
    label: String,
    zoom: PictureZoom,
    modifier: Modifier,
) {
    Zoomable(pixels, label, zoom, modifier) {
        Image(image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
    }
}

/** Shows [content], of so many [pixels], as large as fits. It fills the room it gets. */
@Composable
internal fun Zoomable(
    pixels: IntSize,
    label: String,
    zoom: PictureZoom,
    modifier: Modifier,
    control: Modifier? = null,
    tap: (() -> Unit)? = null,
    content: @Composable BoxScope.() -> Unit,
) {
    val scope = rememberCoroutineScope()
    val latest by rememberUpdatedState(tap)
    BoxWithConstraints(Modifier.fillMaxSize().clipToBounds()) {
        val room = Size(constraints.maxWidth.toFloat(), constraints.maxHeight.toFloat())
        val size = pixels.toSize()
        val whole = minOf(room.width / size.width, room.height / size.height)
        SideEffect {
            zoom.room = room
            zoom.fitted = size * whole
            zoom.change(room.center, Offset.Zero, 1f)
        }
        val gestures =
            control
                ?: Modifier.semantics {
                        stateDescription = if (zoom.zoomed) "Zoomed in" else "Whole picture"
                        onClick(if (zoom.zoomed) "Show the whole picture" else "Zoom in") {
                            scope.launch { zoom.toggle() }
                            true
                        }
                    }
                    .pointerInput(zoom) {
                        detectTapGestures(
                            onDoubleTap = { scope.launch { zoom.toggle(it) } },
                            onTap = { latest?.invoke() },
                        )
                    }
                    .zooms(zoom)
        val fitted = with(LocalDensity.current) { (size * whole).toDpSize() }
        Box(
            modifier
                .fillMaxSize()
                .semantics {
                    contentDescription = label
                    role = Role.Image
                }
                .then(gestures)
                .graphicsLayer {
                    scaleX = zoom.scale
                    scaleY = zoom.scale
                    translationX = zoom.offset.x
                    translationY = zoom.offset.y
                },
            Alignment.Center,
        ) {
            Box(Modifier.requiredSize(fitted), content = content)
        }
    }
}
