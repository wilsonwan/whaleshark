package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.ContextThemeWrapper
import android.view.View.MeasureSpec
import android.webkit.ConsoleMessage
import android.webkit.WebView
import androidx.compose.ui.graphics.toArgb
import androidx.core.graphics.createBitmap
import androidx.core.graphics.withScale
import io.github.wilsonwan.whaleshark.connection.CannotDrawException
import io.github.wilsonwan.whaleshark.connection.VisualDrawing
import io.github.wilsonwan.whaleshark.protocol.*
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** How long a page gets from its start to the end of its picture. */
private val drawTime = 6.seconds
/** How long a page gets after it loaded, for what it draws or moves at its start. */
private val settleTime = 1.seconds
/** How long a page that got its first height gets to draw itself in it. */
private val fillTime = 200.milliseconds
private val layoutEvery = 50.milliseconds
/** How long a page that ran out of time gets to show that it is only slow. */
private val answerTime = 500.milliseconds
/** How long the other pages of an ended process may take to hear of it. */
private val endTime = 500.milliseconds
/** JPEG qualities, tried until the picture is small enough. */
private val qualities = listOf(80, 50, 25)

private class DrawnPage(context: Context) : WebView(context) {
    val contentWidth
        get() = computeHorizontalScrollRange()
}

/** Draws visuals out of sight, one at a time, with the protections and the style of a shown one. */
internal class PageDrawing(
    private val context: Context,
    private val visible: StateFlow<Boolean>,
    private val locked: () -> Boolean,
    private val textZoom: () -> Int,
    private val worker: CoroutineDispatcher = Dispatchers.Default,
) : VisualDrawing {
    private val turn = Mutex()

    /** Whether a page runs here, which may then be what ended the process of every page. */
    var busy = false
        private set

    override suspend fun draw(wanted: VisualCheck, read: suspend () -> PageRead): VisualSeen =
        withContext(Dispatchers.Main.immediate) {
            val leaving = launch {
                visible.first { !it }
                throw CannotDrawException()
            }
            val seen = turn.withLock {
                if (!visible.value || locked()) throw CannotDrawException()
                val page = read()
                if (page.page.id != wanted.page || page.page.removed) throw CannotDrawException()
                draw(wanted, page.html)
            }
            leaving.cancel()
            seen
        }

    private suspend fun draw(wanted: VisualCheck, html: String): VisualSeen {
        val dark = wanted.dark ?: context.resources.configuration.isNightModeActive
        val night = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
        val themed = ContextThemeWrapper(context, R.style.Theme_Whaleshark)
        themed.applyOverrideConfiguration(Configuration().apply { uiMode = night })
        val start = visualStart(themed)
        val bytes = withContext(worker) { (start + html).encodeToByteArray() }
        busy = true
        val page = UnseenPage(themed, wanted, dark)
        try {
            page.load(bytes, textZoom())
            val fault = withTimeoutOrNull(drawTime) { page.draw() }
            val hangs = fault == null && page.drawn == null && !page.answers()
            if (hangs) page.frame.end()
            if (hangs || fault == VisualEnd.Fault.STOPPED) delay(endTime)
            val end = fault ?: page.drawn ?: VisualEnd.Fault.UNRESPONSIVE
            return VisualSeen(dark, page.errors.first, page.errors.more, end)
        } finally {
            page.frame.release()
            busy = false
        }
    }

    /**
     * A page that is in no window, so that Android does not compose it along with the app. Nothing
     * else lays it out then.
     */
    private inner class UnseenPage(
        private val context: Context,
        private val wanted: VisualCheck,
        private val dark: Boolean,
    ) {
        val frame = PageFrame(context, maxOf(wanted.pictureHeight, 1), slack = 0)
        val errors = PageErrors()
        var drawn: VisualEnd.Drawn? = null
            private set

        private val pixels = context.resources.displayMetrics.density
        private val finished = CompletableDeferred<Unit>()
        private val stopped = CompletableDeferred<VisualEnd.Fault>()
        private lateinit var view: DrawnPage

        fun load(bytes: ByteArray, textZoom: Int) {
            frame.textZoom = textZoom
            frame.logged = errors::add
            frame.finished = { finished.complete(Unit) }
            frame.load(bytes, { true }, { stopped.complete(it.fault) }) { context ->
                DrawnPage(context).also { view = it }
            }
            if (stopped.isCompleted) throw CannotDrawException()
        }

        private fun lay() {
            if (!frame.isLayoutRequested) return
            frame.measure(
                MeasureSpec.makeMeasureSpec(
                    (wanted.width * pixels).roundToInt(),
                    MeasureSpec.EXACTLY,
                ),
                MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED),
            )
            frame.layout(0, 0, frame.measuredWidth, frame.measuredHeight)
        }

        /** Returns null once [drawn] holds the page. */
        suspend fun draw(): VisualEnd.Fault? = coroutineScope {
            val layout = launch {
                while (true) {
                    lay()
                    delay(layoutEvery)
                }
            }
            val drawing = launch {
                finished.await()
                delay(settleTime)
                if (view.contentHeight == 0) {
                    frame.hold((FILLED_HEIGHT * pixels).toInt())
                    delay(fillTime)
                }
                val height =
                    view.contentHeight.takeIf { it > 0 } ?: (view.height / pixels).roundToInt()
                val width = (view.contentWidth / pixels).roundToInt()
                drawn = VisualEnd.Drawn(height, width, null)
                if (wanted.pictureHeight == 0) return@launch
                val picture = picture(height.coerceIn(1, wanted.pictureHeight))
                drawn = VisualEnd.Drawn(height, width, withContext(worker) { jpeg(picture) })
            }
            select {
                drawing.onJoin { null }
                stopped.onAwait { it }
            }
                .also {
                    layout.cancel()
                    drawing.cancel()
                }
        }

        /** The page as it looks on the app's own background, which it lets through. */
        private fun picture(height: Int): Bitmap {
            val background = visualColours(context).getValue("--bg")
            val picture = createBitmap(wanted.width, height)
            picture.eraseColor((if (dark) background.dark else background.light).toArgb())
            Canvas(picture).withScale(1 / pixels, 1 / pixels) { frame.draw(this) }
            return picture
        }

        suspend fun answers() =
            withTimeoutOrNull(answerTime) {
                suspendCancellableCoroutine { frame.ask { if (it.isActive) it.resume(true) } }
            } ?: false
    }
}

private fun jpeg(picture: Bitmap): ByteArray? = qualities.firstNotNullOfOrNull { quality ->
    ByteArrayOutputStream()
        .also { picture.compress(Bitmap.CompressFormat.JPEG, quality, it) }
        .toByteArray()
        .takeIf { it.size <= ProtocolLimits.MAX_PICTURE_BYTES }
}

private val PageStop.fault
    get() = if (this == PageStop.BLOCKED) VisualEnd.Fault.BLOCKED else VisualEnd.Fault.STOPPED

private class PageErrors {
    val first = mutableListOf<VisualError>()
    var more = 0
        private set

    fun add(message: ConsoleMessage) {
        if (message.messageLevel() != ConsoleMessage.MessageLevel.ERROR) return
        if (first.size == ProtocolLimits.MAX_PAGE_ERRORS) more++
        else first += VisualError(message.message(), message.lineNumber())
    }
}
