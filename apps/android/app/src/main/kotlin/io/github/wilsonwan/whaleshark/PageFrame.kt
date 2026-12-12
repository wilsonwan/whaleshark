package io.github.wilsonwan.whaleshark

import android.content.Context
import android.net.Uri
import android.net.http.SslError
import android.os.Message
import android.webkit.*
import android.widget.FrameLayout
import androidx.core.view.isEmpty
import java.io.ByteArrayInputStream
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicReference

private val headers =
    mapOf(
        "Content-Security-Policy" to
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; sandbox",
        "Connection-Allowlist" to "()",
        "X-DNS-Prefetch-Control" to "off",
        "X-Content-Type-Options" to "nosniff",
        "Referrer-Policy" to "no-referrer",
        "Cache-Control" to "no-store",
    )

private fun supported(): Boolean {
    val version =
        try {
            WebView.getCurrentWebViewPackage()?.versionName
        } catch (_: RuntimeException) {
            null
        } ?: return false
    val major = version.substringBefore('.', "")
    return major.all { it in '0'..'9' } && (major.toIntOrNull() ?: 0) >= 152
}

internal enum class PageStop(val message: String) {
    UPDATE("Update Android System WebView to see this page."),
    BLOCKED("This page tried to open another address and was stopped."),
    STOPPED("This page stopped."),
}

internal class PageFrame(context: Context) : FrameLayout(context) {
    private var client: PageClient? = null

    fun load(
        bytes: ByteArray,
        current: () -> Boolean,
        stopped: (PageStop) -> Unit,
        create: (Context) -> WebView = { WebView(it) },
    ) {
        check(isEmpty())
        val view =
            try {
                if (supported()) create(context) else null
            } catch (_: RuntimeException) {
                null
            }
        if (view == null) {
            stopped(PageStop.UPDATE)
            return
        }
        if (!supported()) {
            view.destroy()
            stopped(PageStop.UPDATE)
            return
        }
        val page =
            PageClient(bytes, current) { reason ->
                release()
                stopped(reason)
            }
        client = page
        addView(view)
        view.isSaveEnabled = false
        view.isSaveFromParentEnabled = false
        view.importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        with(view.settings) {
            javaScriptEnabled = false
            blockNetworkLoads = true
            allowFileAccess = false
            allowContentAccess = false
            domStorageEnabled = false
            setGeolocationEnabled(false)
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = true
            cacheMode = WebSettings.LOAD_NO_CACHE
            safeBrowsingEnabled = false
            builtInZoomControls = true
            displayZoomControls = false
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.webViewClient = page
        view.webChromeClient = PageChrome()
        view.setDownloadListener { _, _, _, _, _ -> }
        view.loadUrl(page.address)
    }

    fun release() {
        client?.close()
        client = null
        val view = getChildAt(0) as? WebView ?: return
        removeView(view)
        view.destroy()
    }
}

private class PageClient(
    bytes: ByteArray,
    private val current: () -> Boolean,
    private var stopped: ((PageStop) -> Unit)?,
) : WebViewClient() {
    val address =
        "https://page.invalid/" +
            ByteArray(16).apply { SecureRandom().nextBytes(this) }.toHexString()
    private val pending = AtomicReference<ByteArray?>(bytes)

    fun close() {
        pending.set(null)
        stopped = null
    }

    override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
    ): WebResourceResponse? {
        if (request.url.scheme.equals("data", ignoreCase = true)) return null
        if (
            request.isForMainFrame &&
                request.method == "GET" &&
                !request.isRedirect &&
                request.url.toString() == address
        ) {
            val body = pending.getAndSet(null)
            if (body != null && current())
                return WebResourceResponse(
                    "text/html",
                    "utf-8",
                    200,
                    "OK",
                    headers,
                    ByteArrayInputStream(body),
                )
        }
        return WebResourceResponse(
            "text/plain",
            "utf-8",
            403,
            "Forbidden",
            emptyMap(),
            ByteArrayInputStream(byteArrayOf()),
        )
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

    private fun checkNavigation(request: WebResourceRequest) {
        if (request.isForMainFrame && request.url.toString() != address)
            stopped?.invoke(PageStop.BLOCKED)
    }

    override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError?,
    ) = checkNavigation(request)

    override fun onReceivedHttpError(
        view: WebView,
        request: WebResourceRequest,
        errorResponse: WebResourceResponse,
    ) = checkNavigation(request)

    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError?) =
        handler.cancel()

    override fun onReceivedHttpAuthRequest(
        view: WebView,
        handler: HttpAuthHandler,
        host: String,
        realm: String?,
    ) = handler.cancel()

    override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) =
        request.cancel()

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
        stopped?.invoke(PageStop.STOPPED)
        return true
    }
}

private class PageChrome : WebChromeClient() {
    override fun onPermissionRequest(request: PermissionRequest) = request.deny()

    override fun onGeolocationPermissionsShowPrompt(
        origin: String,
        callback: GeolocationPermissions.Callback,
    ) = callback.invoke(origin, false, false)

    override fun onCreateWindow(
        view: WebView,
        isDialog: Boolean,
        isUserGesture: Boolean,
        resultMsg: Message,
    ) = false

    override fun onShowFileChooser(
        view: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams?,
    ) = false

    private fun cancel(result: JsResult): Boolean {
        result.cancel()
        return true
    }

    override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult) =
        cancel(result)

    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult) =
        cancel(result)

    override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult) =
        cancel(result)

    override fun onJsPrompt(
        view: WebView,
        url: String,
        message: String,
        defaultValue: String?,
        result: JsPromptResult,
    ) = cancel(result)
}
