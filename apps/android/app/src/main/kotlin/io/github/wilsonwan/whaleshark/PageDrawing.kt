package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.ui.graphics.toArgb
import io.github.wilsonwan.whaleshark.connection.CannotDrawException
import io.github.wilsonwan.whaleshark.connection.VisualDrawing
import io.github.wilsonwan.whaleshark.protocol.*
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** How long a page gets from its start to the end of its picture. */
internal val drawTime = 6.seconds
/** How long the other pages of an ended process may take to hear of it. */
private val endTime = 500.milliseconds

/**
 * Draws visuals and SVG pictures out of sight, with the protections and the style of a shown one. A
 * visual is painted on the main thread of its process, so [DrawingProcess] does that.
 */
internal class PageDrawing(
    private val context: Context,
    private val visible: StateFlow<Boolean>,
    private val locked: () -> Boolean,
    private val textZoom: () -> Int,
    private val worker: CoroutineDispatcher = Dispatchers.Default,
) : VisualDrawing {
    override val supportsMcpApps
        get() = canShowMcpApps()

    private val turn = Mutex()
    private val visuals = DrawingProcess(context, worker)
    private val visualTurn = Mutex()

    /** Whether a page runs here, which may then be what ended the process of every shown page. */
    var busy = false
        private set

    override suspend fun draw(wanted: VisualCheck, read: suspend () -> PageRead): VisualSeen =
        withContext(Dispatchers.Main.immediate) {
            val leaving = launch {
                visible.first { !it }
                throw CannotDrawException()
            }
            val seen = visualTurn.withLock {
                if (!visible.value || locked()) throw CannotDrawException()
                val page = read()
                if (page.page.id != wanted.page || page.page.removed || !supported())
                    throw CannotDrawException()
                val dark = wanted.dark ?: context.resources.configuration.isNightModeActive
                val background = visualColours(context).getValue("--bg")
                val start = visualStart(context)
                visuals.draw(
                    VisualOrder(
                        withContext(worker) { (start + page.html).encodeToByteArray() },
                        wanted.width,
                        wanted.pictureHeight,
                        dark,
                        textZoom(),
                        (if (dark) background.dark else background.light).toArgb(),
                    )
                )
            }
            leaving.cancel()
            seen
        }

    private class Drawn(val picture: DecodedPicture?)

    /**
     * Draws an SVG as large as it fits into [room], or gives null when it cannot be drawn in time.
     * While the app is not shown it waits, and then starts again.
     */
    suspend fun draw(svg: ByteArray, room: PictureRoom): DecodedPicture? =
        withContext(Dispatchers.Main.immediate) {
            val page = withContext(worker) { svgPage(svg, room) }
            var drawn: Drawn? = null
            while (drawn == null) {
                visible.first { it }
                drawn = coroutineScope {
                    val drawing = async { turn.withLock { Drawn(drawOnce(page)) } }
                    val leaving = async { visible.first { !it } }
                    select {
                        drawing.onAwait { it }
                        leaving.onAwait { null }
                    }
                        .also {
                            drawing.cancel()
                            leaving.cancel()
                        }
                }
            }
            drawn.picture
        }

    private suspend fun drawOnce(page: ByteArray): DecodedPicture? {
        busy = true
        val svg = SvgPage(context.themed(dark = false), worker)
        try {
            val picture = withTimeoutOrNull(drawTime) { svg.draw(page) }
            if (!svg.frame.answers()) {
                svg.frame.end()
                delay(endTime)
            }
            return picture
        } finally {
            svg.frame.release()
            busy = false
        }
    }
}
