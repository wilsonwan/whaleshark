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
import io.github.wilsonwan.whaleshark.protocol.*
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.*
import kotlinx.coroutines.selects.select

/** How long a page gets after it loaded, for what it draws or moves at its start. */
private val settleTime = 1.seconds
/** How long a page that gets another height has to lay itself out in it. */
private val fillTime = 200.milliseconds
private val layoutEvery = 50.milliseconds
/** The tallest page that is laid out whole, in dp. */
private const val WHOLE_HEIGHT = 4000
/** How long a page gets to show that it does not hang, before it is let go. */
internal val answerTime = 500.milliseconds
/** JPEG qualities, tried until the picture is small enough. */
private val qualities = listOf(80, 50, 25)

private class DrawnPage(context: Context) : WebView(context) {
    val pageWidth
        get() = computeHorizontalScrollRange()
}

/** What a page came to, and whether its process [answers] and can draw another. */
internal class Painted(val seen: VisualSeen, val answers: Boolean)

/**
 * Paints a visual on this thread, which has to be the main one, with the protections and the style
 * of a shown one. [measured] hears each time that more of it is known. Nothing here can stop a page
 * that takes long to paint.
 */
internal suspend fun paintVisual(
    context: Context,
    order: VisualOrder,
    worker: CoroutineDispatcher,
    measured: (VisualSeen) -> Unit,
): Painted {
    val themed = context.themed(order.dark)
    val start = visualStart(themed)
    val bytes = withContext(worker) { start.encodeToByteArray() + order.html }
    val page = UnseenPage(themed, order, worker, measured)
    try {
        page.load(bytes, order.textZoom)
        val fault = withTimeoutOrNull(drawTime) { page.draw() }
        val end = fault ?: page.drawn ?: VisualEnd.Fault.UNRESPONSIVE
        return Painted(page.seen(end), fault == null && page.frame.answers())
    } finally {
        page.frame.release()
    }
}

internal fun Context.themed(dark: Boolean): Context {
    val night = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
    return ContextThemeWrapper(this, R.style.Theme_Whaleshark).apply {
        applyOverrideConfiguration(Configuration().apply { uiMode = night })
    }
}

/**
 * A page that is in no window, so that Android does not compose it along with the app. Nothing else
 * lays it out then.
 */
private class UnseenPage(
    private val context: Context,
    private val order: VisualOrder,
    private val worker: CoroutineDispatcher,
    private val measured: (VisualSeen) -> Unit,
) {
    val frame = PageFrame(context).apply { cutAt(WHOLE_HEIGHT) }
    private val errors = PageErrors()
    var drawn: VisualEnd.Drawn? = null
        private set

    private val pixels = context.resources.displayMetrics.density
    private val finished = CompletableDeferred<Unit>()
    private val stopped = CompletableDeferred<VisualEnd.Fault>()
    private lateinit var view: DrawnPage

    fun seen(end: VisualEnd) = VisualSeen(order.dark, errors.first.toList(), errors.more, end)

    private fun measured(height: Int, width: Int) {
        val end = VisualEnd.Drawn(height, width, null)
        drawn = end
        measured(seen(end))
    }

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
                (order.width * pixels).roundToInt(),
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
            if (frame.height == 0) hold(FILLED_HEIGHT)
            val height = (frame.height / pixels).roundToInt()
            val width = (view.pageWidth / pixels).roundToInt()
            measured(height, width)
            val picture =
                if (order.pictureHeight == 0) null
                else picture(height.coerceIn(1, order.pictureHeight))
            val whole = if (height < WHOLE_HEIGHT) height else tallHeight()
            measured(whole, width)
            val jpeg = picture?.let { withContext(worker) { jpeg(it) } }
            drawn = VisualEnd.Drawn(whole, width, jpeg)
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

    private suspend fun hold(height: Int) {
        frame.hold((height * pixels).toInt())
        delay(fillTime)
    }

    /**
     * WebView says too much for a page that is wider than its view, by as much as it is wider,
     * unless the view is a lot lower than the page.
     */
    private suspend fun tallHeight(): Int {
        hold(CUT_HEIGHT)
        return view.contentHeight
    }

    /** The page as it looks on the app's own background, which it lets through. */
    private fun picture(height: Int): Bitmap {
        val background = visualColours(context).getValue("--bg")
        val picture = createBitmap(order.width, height)
        picture.eraseColor((if (order.dark) background.dark else background.light).toArgb())
        Canvas(picture).withScale(1 / pixels, 1 / pixels) { frame.draw(this) }
        return picture
    }
}

internal suspend fun PageFrame.answers() =
    withTimeoutOrNull(answerTime) {
        suspendCancellableCoroutine { ask("0") { _ -> if (it.isActive) it.resume(true) } }
    } ?: false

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
