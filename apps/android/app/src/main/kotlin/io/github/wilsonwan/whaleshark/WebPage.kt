package io.github.wilsonwan.whaleshark

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.net.http.SslError
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.createBitmap
import androidx.core.graphics.withScale
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.webkit.ProfileStore
import androidx.webkit.ProxyConfig
import androidx.webkit.ProxyController
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.connection.PageProblem
import io.github.wilsonwan.whaleshark.connection.PageProxy
import io.github.wilsonwan.whaleshark.protocol.PortStream
import java.io.File
import kotlin.coroutines.resume
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private const val LONGEST_PICTURE = 2000
private const val LONGEST_HOST = 100

private const val DESKTOP_AGENT =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36"

private const val DESKTOP_WIDTH = 1280

/** Finds the first address outside the page's own that it wanted something from. */
private const val FIND_REFUSED =
    """
    performance.getEntriesByType("resource").map((entry) => new URL(entry.name))
      .find((url) => /^http/.test(url.protocol) && url.origin !== location.origin)?.host ?? ""
    """

/** Whether the WebView of this phone can give a page a storage and a way out of its own. */
internal fun keepsPagesApart() =
    supported() &&
        listOf(
                WebViewFeature.PROXY_OVERRIDE,
                WebViewFeature.MULTI_PROFILE,
                WebViewFeature.DELETE_BROWSING_DATA,
            )
            .all(WebViewFeature::isFeatureSupported)

private const val PROFILE = "page"

private fun missing() = UnsupportedOperationException("This WebView cannot keep a page apart")

private fun profileStorage(): WebStorage =
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE))
        ProfileStore.getInstance().getOrCreateProfile(PROFILE).webStorage
    else throw missing()

private fun empty(storage: WebStorage, done: () -> Unit) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA))
        WebStorageCompat.deleteBrowsingData(storage, Runnable::run) { done() }
    else throw missing()
}

/** Android sends loopback addresses past a proxy unless that rule is removed. */
private fun rulesFor(port: Int) =
    ProxyConfig.Builder().addProxyRule("http://127.0.0.1:$port").removeImplicitRules().build()

private object AppWebViews : WebViewGround {
    override suspend fun route(port: Int) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            val controller = ProxyController.getInstance()
            suspendCancellableCoroutine<Unit> { done ->
                controller.setProxyOverride(rulesFor(port), Runnable::run) { done.resume(Unit) }
            }
        } else throw missing()
    }

    override suspend fun unroute() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            val controller = ProxyController.getInstance()
            suspendCancellableCoroutine<Unit> { done ->
                controller.clearProxyOverride(Runnable::run) { done.resume(Unit) }
            }
        } else throw missing()
    }

    override suspend fun empty() = suspendCancellableCoroutine { done ->
        empty(profileStorage()) { done.resume(Unit) }
    }
}

/**
 * Opens each page in a WebView profile that nothing else in the app uses and that is empty before
 * and after, with a [PageProxy] as its only way out. WebView of version 162 crashes when a page
 * opens after a profile was deleted, so the profile stays. The file that [mark] gives exists while
 * something may be in it.
 */
internal class WebPages(
    private val context: Context,
    private val scope: CoroutineScope,
    private val mark: () -> File,
) : PageViews {
    private val turn = Mutex()

    override val needs by lazy(::browserNeeds)

    /** Deletes what a page left when the app ended while it was open. */
    suspend fun clean() = turn.withLock {
        val left = withContext(Dispatchers.IO) { mark().exists() }
        if (left && keepsPagesApart()) {
            AppWebViews.empty()
            withContext(Dispatchers.IO) { mark().delete() }
        }
    }

    override suspend fun open(
        origin: PageOrigin,
        stream: suspend () -> PortStream,
        leaving: (url: String) -> Unit,
    ): PageView = turn.withLock {
        val facts = PageFacts()
        fun interrupted() {
            scope.launch(Dispatchers.Main) { facts.problem = PageProblem.AWAY }
        }
        PageRoom.enter(
            AppWebViews,
            mark,
            { PageProxy(origin, scope, documentInterrupted = ::interrupted, open = stream) },
        ) { room ->
            WebPage(context, room.proxy, facts, leaving) { turn.withLock { room.leave() } }
        }
    }
}

private class WebPage(
    private val app: Context,
    private val proxy: PageProxy,
    override val facts: PageFacts,
    private val leaving: (url: String) -> Unit,
    private val leave: suspend () -> Unit,
) : PageView {

    /** What the page may show over the app, such as the choices of a list, needs the activity. */
    private val context = MutableContextWrapper(app)
    private val view = WebView(context)
    private val phoneAgent: String
    private var shown = false
    private var wide = false
    /** Whether the page loads again only to be [wide], which keeps the scale that it had. */
    private var widening = false

    init {
        useProfile()
        phoneAgent = view.settings.userAgentString
        protect()
        fit()
        view.webViewClient = Client()
        view.webChromeClient = Chrome()
        view.setDownloadListener { _, _, _, _, _ -> }
    }

    @SuppressLint("SetJavaScriptEnabled") // The page has only its own origin, through the proxy.
    private fun protect() {
        view.isSaveEnabled = false
        view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        with(view.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = true
            cacheMode = WebSettings.LOAD_NO_CACHE
            safeBrowsingEnabled = false
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
        }
    }

    private fun useProfile() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            WebViewCompat.setProfile(view, PROFILE)
            val profile = WebViewCompat.getProfile(view)
            profile.cookieManager.setAcceptThirdPartyCookies(view, false)
            with(profile.serviceWorkerController.serviceWorkerWebSettings) {
                allowFileAccess = false
                allowContentAccess = false
            }
        } else throw missing()
    }

    override fun load(url: String) {
        facts.problem = null
        view.loadUrl(url)
    }

    override fun reload() {
        facts.problem = null
        facts.refused = null
        view.reload()
    }

    override fun back() {
        facts.problem = null
        view.goBack()
    }

    override fun forward() {
        facts.problem = null
        view.goForward()
    }

    override fun wide(wide: Boolean) {
        this.wide = wide
        widening = wide && view.url != null
        fit()
        view.settings.userAgentString = if (wide) DESKTOP_AGENT else phoneAgent
        if (view.url != null) reload()
    }

    /**
     * Without a wide viewport, WebView lays a page out as wide as fits at the first scale, whatever
     * width the page asks for. The scale is in percent of the pixels, and 0 leaves it to WebView.
     */
    private fun fit() {
        view.settings.useWideViewPort = !wide
        view.setInitialScale(if (wide) 100 * view.width / DESKTOP_WIDTH else 0)
    }

    override fun picture(): Bitmap? {
        if (!shown || view.width == 0 || view.height == 0) return null
        val scale = minOf(1f, LONGEST_PICTURE.toFloat() / maxOf(view.width, view.height))
        val picture =
            createBitmap((view.width * scale).roundToInt(), (view.height * scale).roundToInt())
        Canvas(picture).withScale(scale, scale) {
            translate(-view.scrollX.toFloat(), -view.scrollY.toFloat())
            view.draw(this)
        }
        return picture
    }

    @Composable
    override fun Show(modifier: Modifier) {
        val activity = LocalContext.current
        AndroidView(
            {
                context.baseContext = activity
                (view.parent as? ViewGroup)?.removeView(view)
                view
            },
            modifier.onSizeChanged { if (wide) view.post(::fit) },
            onRelease = { if (context.baseContext === activity) context.baseContext = app },
        )
        LifecycleStartEffect(this) {
            shown = true
            view.onResume()
            onStopOrDispose {
                shown = false
                view.onPause()
            }
        }
    }

    override suspend fun close() {
        proxy.stop()
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
        withContext(NonCancellable) { leave() }
    }

    private fun isHere(url: Uri) =
        (webAddress(url.toString()) as? WebAddress.Here)?.origin == proxy.origin

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (isHere(request.url)) return false
            if (request.isForMainFrame) leaving(request.url.toString())
            return true
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            facts.address = url
            facts.canGoBack = view.canGoBack()
            facts.canGoForward = view.canGoForward()
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (widening) view.zoomBy(SMALLEST_ZOOM)
            widening = false
            view.evaluateJavascript(FIND_REFUSED) { answer ->
                facts.refused = answer.trim('"').take(LONGEST_HOST).ifEmpty { null }
            }
        }

        override fun onReceivedError(
            view: WebView,
            request: WebResourceRequest,
            error: WebResourceError,
        ) {
            when {
                isHere(request.url) ->
                    if (request.isForMainFrame)
                        facts.problem = proxy.problem.value ?: PageProblem.NOT_A_PAGE
                request.isForMainFrame -> leaving(request.url.toString())
            }
        }

        override fun onReceivedHttpError(
            view: WebView,
            request: WebResourceRequest,
            errorResponse: WebResourceResponse,
        ) {
            if (request.isForMainFrame) proxy.problem.value?.let { facts.problem = it }
        }

        override fun onReceivedHttpAuthRequest(
            view: WebView,
            handler: HttpAuthHandler,
            host: String,
            realm: String?,
        ) =
            if (host == "127.0.0.1" && realm == proxy.realm)
                handler.proceed(proxy.user, proxy.password)
            else handler.cancel()

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError?) =
            handler.cancel()

        override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) =
            request.cancel()

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail?): Boolean {
            (view.parent as? ViewGroup)?.removeView(view)
            facts.ended = true
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onReceivedTitle(view: WebView, title: String?) {
            facts.title = title.orEmpty().take(240)
        }

        override fun onProgressChanged(view: WebView, newProgress: Int) {
            facts.progress = newProgress.takeIf { it < 100 }
        }

        /** Keeps what a page writes to its console out of the log of the phone. */
        override fun onConsoleMessage(message: ConsoleMessage) = true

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

        /** A page that nobody sees asks nothing. */
        private fun answered(result: JsResult): Boolean {
            if (!shown) result.cancel()
            return !shown
        }

        override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult) =
            answered(result)

        override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult) =
            answered(result)

        override fun onJsBeforeUnload(
            view: WebView,
            url: String,
            message: String,
            result: JsResult,
        ) = answered(result)

        override fun onJsPrompt(
            view: WebView,
            url: String,
            message: String,
            defaultValue: String?,
            result: JsPromptResult,
        ) = answered(result)
    }
}
