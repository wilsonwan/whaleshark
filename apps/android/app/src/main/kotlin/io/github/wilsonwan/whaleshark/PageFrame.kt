package io.github.wilsonwan.whaleshark

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.PointF
import android.graphics.Rect
import android.net.Uri
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.view.ActionMode
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.*
import android.widget.FrameLayout
import androidx.core.graphics.createBitmap
import androidx.core.view.isEmpty
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlin.math.abs
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine

/** For a page without scripts. Everything else is as for a page with them. */
private val scriptless by lazy {
    val policy = "Content-Security-Policy"
    headers +
        (policy to
            headers
                .getValue(policy)
                .replace(" script-src 'unsafe-inline';", "")
                .replace("sandbox allow-scripts", "sandbox"))
}

private val headers =
    mapOf(
        "Content-Security-Policy" to
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
        "Connection-Allowlist" to "()",
        "Permissions-Policy" to
            "accelerometer=(), autoplay=(), camera=(), clipboard-read=(), clipboard-write=(), display-capture=(), encrypted-media=(), fullscreen=(), gamepad=(), geolocation=(), gyroscope=(), idle-detection=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), storage-access=(), window-management=()",
        "X-DNS-Prefetch-Control" to "off",
        "X-Content-Type-Options" to "nosniff",
        "Referrer-Policy" to "no-referrer",
        "Cache-Control" to "no-store",
    )

internal fun supported(): Boolean {
    val version =
        try {
            WebView.getCurrentWebViewPackage()?.versionName
        } catch (_: RuntimeException) {
            null
        } ?: return false
    val major = version.substringBefore('.', "")
    return major.all { it in '0'..'9' } && (major.toIntOrNull() ?: 0) >= 152
}

/** Near the least that WebView takes. It never goes under the page's own smallest zoom. */
internal const val SMALLEST_ZOOM = 0.02f

internal enum class PageStop {
    /** Android System WebView is too old. */
    UPDATE,
    /** The page tried to open another address. */
    BLOCKED,
    /** The process that draws the page is gone. */
    GONE,
}

/** How far a page is with a new place. */
private enum class NewPlace {
    NONE,
    STARTED,
    LAID_OUT,
    DRAWN;

    val unsettled
        get() = this == STARTED || this == LAID_OUT
}

/** Runs [done] once the page as it is now is ready to be drawn. */
private fun WebView.afterDrawing(done: () -> Unit) =
    postVisualStateCallback(
        0,
        object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) = done()
        },
    )

/**
 * Shows one page. In the reply it is as high as the page, up to a limit, and leaves drags up and
 * down to what is around it. A [whole] page takes the room it is given and scrolls by itself.
 */
internal class PageFrame(context: Context) : FrameLayout(context) {
    var selection: PageSelection? = null

    override fun startActionModeForChild(
        child: View,
        callback: ActionMode.Callback,
        type: Int,
    ): ActionMode? {
        val mode = super.startActionModeForChild(child, callback, type) ?: return null
        val page = selection ?: return mode
        fun action(label: String, take: (QuoteActions) -> ((Excerpt) -> Unit)?) {
            mode.menu.add(label).setOnMenuItemClickListener {
                ask(
                    "(() => {const s = String(window.getSelection()); return s.length <= 16384 ? s : null})()"
                ) {
                    val words = pageWords(it)
                    val selected = selection?.takeIf { it.title == page.title }
                    val use = selected?.let { current -> take(current.actions) }
                    if (words != null && use != null && isAttachedToWindow) {
                        mode.finish()
                        use(Excerpt(ExcerptKind.CITED, "the page “${page.title}”", words))
                    }
                }
                true
            }
        }
        action("Ask about this") { it.ask }
        if (page.actions.aside != null) action("Side chat") { it.aside }
        return mode
    }

    private var channel: McpChannel? = null
    private var pdf: PdfClient? = null
    private var client: PageClient? = null
    private val pixels = resources.displayMetrics.density
    private var reply = ReplyHeight((CUT_HEIGHT * pixels).toInt(), (CUT_SLACK * pixels).toInt())
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var touch: PointF? = null
    private var scrolled = 0
    private var waiting: String? = null
    private var move = NewPlace.NONE
    private var ready = false
    private val hasOwnHeight
        get() = ready && !move.unsettled

    private val view
        get() = getChildAt(0) as? WebView

    /** Hears the height in the reply in pixels, and whether that is only a part of the page. */
    var measured: (height: Int, cut: Boolean) -> Unit = { _, _ -> }

    /** Hears that the document is there and laid out. */
    var finished: () -> Unit = {}

    /** Hears that the page is drawn again after [whole] changed. */
    var settled: () -> Unit = {}

    /** Hears what the page writes to its console. */
    var logged: (ConsoleMessage) -> Unit = {}

    /** The size of text in percent. */
    var textZoom = 100
        set(value) {
            field = value
            view?.settings?.textZoom = value
        }

    var whole = false
        set(value) {
            if (field == value) return
            clearFocus()
            val page = view
            if (value) page?.scrollTo(0, scrolled)
            else if (page != null) {
                page.zoomBy(SMALLEST_ZOOM)
                scrolled = page.scrollY
                page.scrollTo(0, 0)
            }
            field = value
            if (page != null && waiting == null) move = NewPlace.STARTED
            page?.let(::arrange)
        }

    private fun arrange(view: WebView) {
        view.settings.setSupportZoom(whole)
        view.settings.builtInZoomControls = whole
        view.isVerticalScrollBarEnabled = whole
        view.overScrollMode = if (whole) OVER_SCROLL_IF_CONTENT_SCROLLS else OVER_SCROLL_NEVER
        val height =
            if (whole || channel != null) LayoutParams.MATCH_PARENT else reply.held ?: WRAP_CONTENT
        view.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, height)
    }

    /** Draws what the page shows now. */
    fun picture(background: Int = Color.TRANSPARENT): Bitmap? {
        val page = view?.takeIf { it.width > 0 && it.height > 0 } ?: return null
        val picture = createBitmap(page.width, page.height)
        picture.eraseColor(background)
        val canvas = Canvas(picture)
        canvas.translate(-page.scrollX.toFloat(), -page.scrollY.toFloat())
        page.draw(canvas)
        return picture
    }

    /** Until the page has drawn itself in its new size, its height is still the one from before. */
    private fun follow(page: WebView) {
        when (move) {
            NewPlace.STARTED -> {
                move = NewPlace.LAID_OUT
                page.afterDrawing {
                    if (page !== view || move != NewPlace.LAID_OUT) return@afterDrawing
                    move = NewPlace.DRAWN
                    requestLayout()
                }
            }
            NewPlace.DRAWN -> {
                move = NewPlace.NONE
                settled()
            }
            NewPlace.LAID_OUT,
            NewPlace.NONE -> Unit
        }
    }

    /** Shows up to [height] dp of a page in place of what a reply shows. Call it before [load]. */
    fun cutAt(height: Int) {
        check(isEmpty())
        reply = ReplyHeight((height * pixels).toInt(), slack = 0)
    }

    /** Gives a page a height of its own, for one that only fills what it gets. */
    fun hold(height: Int) {
        reply.hold(height)
        if (!whole) view?.let(::arrange)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val page = view
        if (whole || channel != null || page == null)
            return super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        val held = reply.held
        page.measure(
            widthMeasureSpec,
            if (held == null) MeasureSpec.makeMeasureSpec(reply.limit, MeasureSpec.AT_MOST)
            else MeasureSpec.makeMeasureSpec(held, MeasureSpec.EXACTLY),
        )
        if (hasOwnHeight) reply.measured(page.measuredHeight, SystemClock.uptimeMillis())
        if (held == null && reply.held != null) post { if (!whole) view?.let(::arrange) }
        val height = if (reply.frame == 0) page.measuredHeight else reply.frame
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), height)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        val page = view ?: return
        val address = waiting
        if (address != null && page.width > 0) {
            waiting = null
            page.loadUrl(address)
        }
        if (!whole && hasOwnHeight) measured(reply.frame, reply.isCut)
        follow(page)
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (!whole)
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    touch = PointF(event.x, event.y)
                    if (reply.touched()) view?.let(::arrange)
                }
                MotionEvent.ACTION_MOVE -> {
                    val across = touch?.let { abs(event.x - it.x) } ?: 0f
                    val along = touch?.let { abs(event.y - it.y) } ?: 0f
                    if (maxOf(across, along) > slop / 2) {
                        touch = null
                        if (across > along) super.requestDisallowInterceptTouchEvent(true)
                    }
                }
            }
        return super.dispatchTouchEvent(event)
    }

    /** WebView asks for the whole gesture as soon as it is touched. */
    override fun requestDisallowInterceptTouchEvent(disallow: Boolean) {
        if (whole || !disallow) super.requestDisallowInterceptTouchEvent(disallow)
    }

    var style: String? = null
        set(value) {
            if (value == field) return
            field = value
            if (ready) applyStyle()
        }

    private fun applyStyle() {
        val css = style ?: return
        ask(
            "document.getElementById('$VISUAL_STYLE_ID')?.replaceChildren(" +
                org.json.JSONObject.quote(css) +
                ")"
        ) {}
    }

    private fun drawn() {
        ready = true
        applyStyle()
        requestLayout()
        finished()
    }

    fun loadApp(app: McpChannel, current: () -> Boolean, stopped: (PageStop) -> Unit) {
        channel = app
        load(mcpDocument, current, stopped)
    }

    fun loadPdf(reader: PdfClient, stopped: (PageStop) -> Unit) {
        pdf = reader
        whole = true
        load(byteArrayOf(), { true }, stopped)
    }

    @SuppressLint("SetJavaScriptEnabled") // Network and storage are restricted for each page.
    fun load(
        bytes: ByteArray,
        current: () -> Boolean,
        stopped: (PageStop) -> Unit,
        scripts: Boolean = true,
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
        val app = channel
        val cookies =
            try {
                if (app == null) CookieManager.getInstance()
                else if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
                    WebViewCompat.setProfile(view, "mcp")
                    WebViewCompat.getProfile(view).cookieManager.apply { setAcceptCookie(false) }
                } else throw UnsupportedOperationException()
            } catch (_: RuntimeException) {
                view.destroy()
                stopped(PageStop.UPDATE)
                return
            }
        addView(view)
        view.isSaveEnabled = false
        view.isSaveFromParentEnabled = false
        view.importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        view.setBackgroundColor(Color.TRANSPARENT)
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, true)
        with(view.settings) {
            javaScriptEnabled = scripts
            blockNetworkLoads = app?.policy?.network != true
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
            displayZoomControls = false
            textZoom = this@PageFrame.textZoom
        }
        arrange(view)
        cookies.setAcceptThirdPartyCookies(view, false)
        view.webChromeClient = PageChrome { logged(it) }
        view.setDownloadListener { _, _, _, _, _ -> }
        val reader = pdf
        if (reader != null) {
            view.webViewClient = reader
            waiting = reader.address
            return
        }
        val page =
            PageClient(
                bytes,
                current,
                app?.policy,
                scripts,
                {
                    if (this.view === view) {
                        app?.start(view)
                        drawn()
                    }
                },
            ) { reason ->
                release()
                stopped(reason)
            }
        client = page
        view.webViewClient = page
        waiting = page.address
    }

    /**
     * Calls [answered] with the value of [script] as JSON once the page's own thread is free, so
     * never while the page hangs.
     */
    fun ask(script: String, answered: (String) -> Unit) {
        view?.evaluateJavascript(script) { answered(it) }
    }

    /** Returns once Android has drawn this where it can be seen. */
    suspend fun awaitDrawn() {
        val part = Rect()
        while (!isAttachedToWindow || !getGlobalVisibleRect(part)) delay(100.milliseconds)
        suspendCancellableCoroutine { waiting ->
            viewTreeObserver.registerFrameCommitCallback {
                if (waiting.isActive) waiting.resume(Unit)
            }
            rootView.invalidate()
        }
    }

    /** Ends the process that draws the page, along with every other page it draws. */
    fun end() {
        view?.webViewRenderProcess?.terminate()
    }

    fun release() {
        pdf?.close()
        pdf = null
        channel?.close()
        channel = null
        client?.close()
        client = null
        waiting = null
        ready = false
        move = NewPlace.NONE
        val view = view ?: return
        removeView(view)
        view.destroy()
    }
}

private class PageClient(
    bytes: ByteArray,
    private val current: () -> Boolean,
    private val policy: McpPolicy?,
    private val scripts: Boolean,
    private var finished: (() -> Unit)?,
    private var stopped: ((PageStop) -> Unit)?,
) : WebViewClient() {
    val address =
        "https://page.invalid/" +
            ByteArray(16).apply { SecureRandom().nextBytes(this) }.toHexString()
    private val pending = AtomicReference<ByteArray?>(bytes)
    /** A view that is in no window keeps what it is given to post. */
    private val main = Handler(Looper.getMainLooper())

    fun close() {
        pending.set(null)
        finished = null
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
                    if (!scripts) scriptless
                    else if (policy == null) headers
                    else
                        headers +
                            mapOf(
                                "Content-Security-Policy" to policy.csp,
                                "Connection-Allowlist" to policy.allowlist,
                            ),
                    ByteArrayInputStream(body),
                )
        }
        if (!request.isForMainFrame && policy?.allows(request.url.toString()) == true) return null
        return WebResourceResponse(
            "text/plain",
            "utf-8",
            403,
            "Forbidden",
            emptyMap(),
            ByteArrayInputStream(byteArrayOf()),
        )
    }

    /** The first drawing can still have the layout from before WebView knew its width. */
    override fun onPageFinished(view: WebView, url: String) {
        view.afterDrawing { view.afterDrawing { finished?.invoke() } }
    }

    /**
     * A link that is touched does nothing. A page that leaves by itself is stopped, but one without
     * scripts only stays where it is.
     */
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (scripts && request.isForMainFrame && !request.hasGesture())
            main.post { stopped?.invoke(PageStop.BLOCKED) }
        return true
    }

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
        stopped?.invoke(PageStop.GONE)
        return true
    }
}

private class PageChrome(private val logged: (ConsoleMessage) -> Unit) : WebChromeClient() {
    /** Keeps what a page writes to its console out of the log of the phone. */
    override fun onConsoleMessage(message: ConsoleMessage): Boolean {
        logged(message)
        return true
    }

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
