package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.core.graphics.createBitmap
import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.protocol.PortStream
import kotlinx.coroutines.Job

/** Pages without a WebView, which has no profiles and no proxy here. */
internal class ScriptedPages : PageViews {
    val made = mutableListOf<ScriptedPage>()

    /** Whether the phone's WebView is new enough. */
    var usable = true

    override var needs: String? = null

    override suspend fun open(
        origin: PageOrigin,
        stream: suspend () -> PortStream,
        leaving: (url: String) -> Unit,
    ) = if (usable) ScriptedPage(origin, stream, leaving).also { made += it } else null
}

internal class ScriptedPage(
    val origin: PageOrigin,
    val stream: suspend () -> PortStream,
    val leaving: (url: String) -> Unit,
) : PageView {
    override val facts = PageFacts()
    val did = mutableListOf<String>()
    var closed = false
        private set

    override fun load(url: String) {
        did += "load $url"
        facts.address = url
        facts.problem = null
    }

    override fun reload() {
        did += "reload"
        facts.problem = null
    }

    override fun back() {
        did += "back"
    }

    override fun forward() {
        did += "forward"
    }

    override fun wide(wide: Boolean) {
        did += if (wide) "wide" else "narrow"
    }

    override fun picture(): Bitmap = createBitmap(40, 60)

    @Composable
    override fun Show(modifier: Modifier) {
        Box(modifier)
    }

    /** Closing waits for this. */
    var mayClose: Job? = null

    override suspend fun close() {
        mayClose?.join()
        closed = true
    }
}
