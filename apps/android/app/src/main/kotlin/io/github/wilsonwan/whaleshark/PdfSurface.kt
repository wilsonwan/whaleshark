package io.github.wilsonwan.whaleshark

import android.content.Context
import android.webkit.*
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import java.io.IOException
import kotlinx.coroutines.launch

private const val ORIGIN = "https://pdf.invalid"
private const val READER = "$ORIGIN/reader.html"

@Composable
internal fun PdfSurface(reading: PdfReading) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val client = remember {
        PdfClient(context, reading) { message -> scope.launch { reading.receive(message) } }
    }
    val frame = remember { PageFrame(context) }
    DisposableEffect(frame) {
        frame.loadPdf(client) {
            reading.problem = if (it == PageStop.UPDATE) PdfProblem.UPDATE else PdfProblem.BROKEN
        }
        onDispose { frame.release() }
    }
    AndroidView({ frame }, Modifier.fillMaxSize().testTag("pdf-pages"))
}

internal class PdfClient(
    private val context: Context,
    private val reading: PdfReading,
    private val receive: (String) -> Unit,
) : WebViewClient() {
    val address = READER
    private var local: WebMessagePort? = null
    private var closed = false

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

    override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
    ): WebResourceResponse {
        val name = request.url.lastPathSegment
        if (name != null && request.url.toString() == "$ORIGIN/$name") {
            try {
                val stream =
                    context.assets.openPdfAsset(name)
                        ?: return WebResourceResponse("text/plain", "utf-8", null)
                if (name.endsWith(".bcmap"))
                    return WebResourceResponse("application/octet-stream", null, stream)
                val mime = if (name == "reader.html") "text/html" else "text/javascript"
                return WebResourceResponse(mime, "utf-8", stream)
            } catch (_: IOException) {
                view.post { if (!closed) reading.problem = PdfProblem.BROKEN }
            }
        }
        return WebResourceResponse("text/plain", "utf-8", null)
    }

    override fun onPageFinished(view: WebView, url: String) {
        if (closed || url != READER || local != null) return
        val (here, there) = view.createWebMessageChannel()
        local = here
        reading.post = { here.postMessage(WebMessage(it)) }
        here.setWebMessageCallback(
            object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage) {
                    if (!closed) message.data?.let(receive)
                }
            }
        )
        view.postWebMessage(WebMessage("open", arrayOf(there)), ORIGIN.toUri())
    }

    override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError?,
    ) {
        if (!closed && request.isForMainFrame) reading.problem = PdfProblem.BROKEN
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
        if (!closed) reading.problem = PdfProblem.BROKEN
        close()
        return true
    }

    fun close() {
        closed = true
        reading.post = null
        local?.close()
        local = null
    }
}
