package io.github.wilsonwan.whaleshark

import android.graphics.Color
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.withContext

private class HtmlText(val bytes: ByteArray, val leftOut: Boolean)

/**
 * An HTML file as a page that reaches nothing, and runs its own [scripts] only when it may. A
 * [note] stands above it in place of the words for what is left out. It is [side] wider than its
 * place on both sides. When the file changes, the page is drawn again from its top.
 */
@Composable
internal fun HtmlPage(
    files: FileReading,
    book: FileBook,
    side: Dp,
    scripts: Boolean = false,
    note: String? = null,
) {
    val connection = files.machine.pictures.connection
    LaunchedEffect(book.changed, files.visible, connection) { if (book.changed) files.reload() }
    LaunchedEffect(book.revision, files.loading) { files.nextPage() }
    if (!book.whole || book.changed) return
    val worker = files.machine.worker
    val text =
        produceState<HtmlText?>(null, book) {
                val html = book.contents.toString().removePrefix("\uFEFF")
                val bytes = withContext(worker) { html.encodeToByteArray() }
                value = HtmlText(bytes, leftOut = false)
                value = HtmlText(bytes, withContext(worker) { hasPartsLeftOut(html) })
            }
            .value
    var attempt by remember { mutableIntStateOf(0) }
    var stop by remember { mutableStateOf<PageStop?>(null) }
    var lost by remember { mutableStateOf(false) }
    // Android ends the process of a page that nobody sees when it needs the memory.
    LaunchedEffect(lost, files.visible) {
        if (lost && files.visible) {
            lost = false
            attempt++
        }
    }
    Column(Modifier.fillMaxSize()) {
        if (note != null || text?.leftOut == true && !scripts)
            Caption(
                note ?: "Scripts and linked files are left out.",
                Modifier.padding(bottom = 8.dp).testTag("page-left-out"),
            )
        when {
            stop == PageStop.UPDATE -> Text("Update Android System WebView to see this page.")
            stop != null -> {
                Text("This page could not be shown.")
                Action("Try again", "page-retry") {
                    stop = null
                    attempt++
                }
            }
            text == null || lost -> Loading()
            else ->
                key(attempt) {
                    DrawnPage(
                        text.bytes,
                        "Page ${fileLabel(book.path).text}",
                        scripts,
                        Modifier.weight(1f).bleed(side),
                    ) {
                        if (it == PageStop.GONE && !files.visible) lost = true else stop = it
                    }
                }
        }
    }
}

@Composable
private fun Loading(modifier: Modifier = Modifier) =
    Caption("Loading…", modifier.padding(8.dp).testTag("page-loading"))

/** A page is made for white paper, so it is told that the scheme is light. */
@Composable
private fun DrawnPage(
    bytes: ByteArray,
    name: String,
    scripts: Boolean,
    modifier: Modifier,
    stopped: (PageStop) -> Unit,
) {
    val context = LocalContext.current
    val frame = remember {
        PageFrame(context.themed(dark = false)).apply {
            whole = true
            setBackgroundColor(Color.WHITE)
        }
    }
    val zoom = visualZoom(LocalDensity.current)
    var ready by remember { mutableStateOf(false) }
    DisposableEffect(frame) {
        frame.finished = { ready = true }
        frame.load(bytes, { true }, stopped, scripts)
        onDispose { frame.release() }
    }
    Box(modifier) {
        AndroidView(
            { frame },
            Modifier.fillMaxSize()
                .alpha(if (ready) 1f else 0f)
                .semantics {
                    contentDescription = name
                    isTraversalGroup = true
                }
                .testTag("file-page"),
        ) {
            it.textZoom = zoom
        }
        if (!ready) Loading(Modifier.padding(horizontal = 12.dp))
    }
}
