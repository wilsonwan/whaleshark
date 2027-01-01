package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.connection.PageProblem
import io.github.wilsonwan.whaleshark.protocol.PortStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** What the browser knows of the page it shows. */
internal class PageFacts {
    var title by mutableStateOf("")
    var address by mutableStateOf("")
    /** In percent, or null when nothing loads. */
    var progress by mutableStateOf<Int?>(null)
    var canGoBack by mutableStateOf(false)
    var canGoForward by mutableStateOf(false)
    /** Why the page did not load. */
    var problem by mutableStateOf<PageProblem?>(null)
    /** Whether the process that draws the page ended. */
    var ended by mutableStateOf(false)
    /** The first place that the page wanted something from and may not reach. */
    var refused by mutableStateOf<String?>(null)
}

/** A page with nothing but its own origin on the computer. All of it runs on the main thread. */
internal interface PageView {
    val facts: PageFacts

    fun load(url: String)

    fun reload()

    fun back()

    fun forward()

    /** Lays the page out as wide as on a desktop. The page loads again. */
    fun wide(wide: Boolean)

    /** What the page shows now, or null while it is not on the screen. */
    fun picture(): Bitmap?

    @Composable fun Show(modifier: Modifier)

    /** Ends the page and deletes everything it stored, also when the caller is cancelled. */
    suspend fun close()
}

internal interface PageViews {
    /** What this phone lacks to show pages at all, or null. */
    val needs: String?

    /**
     * Only for a phone that [needs] nothing. [stream] connects to the port of [origin], and
     * [leaving] hears of another address that the page wants to open. Leaves nothing behind when it
     * fails or is cancelled.
     */
    suspend fun open(
        origin: PageOrigin,
        stream: suspend () -> PortStream,
        leaving: (url: String) -> Unit,
    ): PageView
}

/** Keeps at most one page open in the whole app, since the way out of a page is set for the app. */
internal class Browsers(private val views: PageViews, private val scope: CoroutineScope) {
    private class Open(val view: PageView, val taken: () -> Unit)

    private val turn = Mutex()
    private var open: Open? = null

    val needs
        get() = views.needs

    /**
     * Closes the page that is open. [taken] hears when another page takes the place of this one.
     */
    suspend fun open(
        origin: PageOrigin,
        stream: suspend () -> PortStream,
        leaving: (url: String) -> Unit,
        taken: () -> Unit,
    ): PageView = turn.withLock {
        open?.let {
            open = null
            it.taken()
            withContext(NonCancellable) { it.view.close() }
        }
        views.open(origin, stream, leaving).also { open = Open(it, taken) }
    }

    fun close(view: PageView) {
        scope.launch {
            turn.withLock {
                if (open?.view !== view) return@withLock
                open = null
                view.close()
            }
        }
    }
}
