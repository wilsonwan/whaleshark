package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

@Composable
internal fun MarkPageScreen(browser: SessionBrowser, marks: PageMarks, placed: () -> Unit) {
    val leave = browser::leaveMarks
    BackHandler(onBack = leave)
    val colors = markColors()
    Page("Mark page", leave, Modifier.testTag("browser")) {
        BoxWithConstraints(Modifier.fillMaxSize().padding(8.dp)) {
            val panelWidth = minOf(300.dp, maxWidth / 2)
            val panelHeight = maxHeight * 0.6f
            val controls =
                @Composable {
                    Column(
                        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(4.dp),
                        Arrangement.spacedBy(4.dp),
                    ) {
                        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
                            Action(
                                if (marks.erasing) "Mark" else "Erase",
                                "mark-erase",
                                Modifier.weight(1f),
                                enabled = !browser.drawing,
                            ) {
                                marks.erasing = !marks.erasing
                            }
                            Action(
                                "Undo",
                                "mark-undo",
                                Modifier.weight(1f),
                                enabled = marks.canUndo && !browser.drawing,
                                onClick = marks::undo,
                            )
                        }
                        OutlinedTextField(
                            value = marks.words,
                            onValueChange = { marks.words = it },
                            modifier = Modifier.fillMaxWidth().testTag("mark-note"),
                            label = { Text("What should be different here?") },
                            enabled = !browser.drawing,
                            maxLines = 3,
                        )
                        browser.notice?.let { MessageLine(it.marked()) }
                        Action(
                            "Add to message",
                            "mark-add",
                            Modifier.fillMaxWidth(),
                            enabled =
                                !browser.drawing &&
                                    marks.words.isNotBlank() &&
                                    marks.marks.isNotEmpty(),
                            look = Look.FILLED,
                        ) {
                            browser.addMarks(colors, placed)
                        }
                        Action(
                            "Cancel",
                            "mark-cancel",
                            Modifier.fillMaxWidth(),
                            enabled = !browser.drawing,
                            onClick = browser::cancelMarks,
                        )
                    }
                }
            if (maxWidth > maxHeight && maxWidth >= 420.dp) {
                Row(Modifier.fillMaxSize()) {
                    MarkSurface(marks, colors, browser.drawing, Modifier.weight(1f).fillMaxHeight())
                    Box(Modifier.width(panelWidth)) { controls() }
                }
            } else {
                Column(Modifier.fillMaxSize()) {
                    MarkSurface(marks, colors, browser.drawing, Modifier.weight(1f).fillMaxWidth())
                    Box(Modifier.heightIn(max = panelHeight)) { controls() }
                }
            }
        }
    }
}

@Composable
private fun MarkSurface(marks: PageMarks, colors: MarkColors, busy: Boolean, modifier: Modifier) {
    var drag by remember { mutableStateOf<PageMark?>(null) }
    Box(modifier, contentAlignment = Alignment.Center) {
        Image(
            marks.bitmap.asImageBitmap(),
            if (marks.erasing) "Tap a mark to erase it" else "Tap to mark a point or drag a box",
            Modifier.aspectRatio(marks.bitmap.width.toFloat() / marks.bitmap.height)
                .testTag("mark-page")
                .drawWithContent {
                    drawContent()
                    marks.draw(
                        drawContext.canvas.nativeCanvas,
                        size.width,
                        size.height,
                        colors,
                        drag,
                    )
                }
                .pointerInput(marks, busy) {
                    if (busy) return@pointerInput
                    fun fraction(point: Offset) =
                        Offset(
                            (point.x / size.width).coerceIn(0f, 1f),
                            (point.y / size.height).coerceIn(0f, 1f),
                        )
                    val radius = 24.dp.toPx()
                    awaitEachGesture {
                        val first = awaitFirstDown()
                        first.consume()
                        val start = fraction(first.position)
                        try {
                            while (true) {
                                val event = awaitPointerEvent()
                                val change = event.changes.singleOrNull() ?: break
                                if (change.id != first.id || change.isConsumed) break
                                change.consume()
                                val end = fraction(change.position)
                                if (
                                    !marks.erasing &&
                                        (change.position - first.position).getDistance() >
                                            viewConfiguration.touchSlop &&
                                        start.x != end.x &&
                                        start.y != end.y
                                )
                                    drag = PageMark(start, end)
                                if (!change.pressed) {
                                    marks.change(
                                        drag ?: PageMark(start),
                                        radius / size.width,
                                        radius / size.height,
                                    )
                                    break
                                }
                            }
                        } finally {
                            drag = null
                        }
                    }
                },
        )
    }
}
