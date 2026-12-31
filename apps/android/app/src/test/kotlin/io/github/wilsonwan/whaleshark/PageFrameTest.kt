package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.Context
import android.content.pm.PackageInfo
import android.graphics.Color
import android.net.Uri
import android.os.Looper
import android.os.Message
import android.view.MotionEvent
import android.view.View
import android.webkit.*
import android.widget.FrameLayout
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.X509Certificate
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.*
import org.robolectric.fakes.RoboWebSettings
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowWebView

internal fun provider(version: String? = "152.0.1234.5") =
    ShadowWebView.setCurrentWebViewPackage(PackageInfo().apply { versionName = version })

internal class Resource(
    private val address: String,
    private val main: Boolean = true,
    private val verb: String = "GET",
    private val redirect: Boolean = false,
    private val gesture: Boolean = true,
) : WebResourceRequest {
    override fun getUrl(): Uri = Uri.parse(address)

    override fun isForMainFrame() = main

    override fun isRedirect() = redirect

    override fun hasGesture() = gesture

    override fun getMethod() = verb

    override fun getRequestHeaders() = emptyMap<String, String>()
}

internal fun WebView.request(address: String = shadowOf(this).lastLoadedUrl, main: Boolean = true) =
    shadowOf(this).webViewClient.shouldInterceptRequest(this, Resource(address, main))

@Implements(CookieManager::class)
internal class CookieCalls {
    companion object {
        var setting: Pair<WebView, Boolean>? = null

        @JvmStatic
        @Implementation
        fun getInstance(): CookieManager =
            object : RoboCookieManager() {
                override fun setAcceptThirdPartyCookies(view: WebView, accept: Boolean) {
                    setting = view to accept
                }

                override fun setAcceptCookie(accept: Boolean) = fail()

                override fun setCookie(url: String, value: String) = fail()

                override fun setCookie(
                    url: String,
                    value: String,
                    callback: ValueCallback<Boolean>?,
                ) = fail()
            }
    }
}

@Implements(SslErrorHandler::class)
internal class SslCalls {
    var cancelled = false

    @Implementation
    fun cancel() {
        cancelled = true
    }
}

@Implements(HttpAuthHandler::class)
internal class AuthCalls {
    var cancelled = false

    @Implementation
    fun cancel() {
        cancelled = true
    }
}

private class RecordingView(context: Context, private val atLoad: (RecordingView) -> Unit) :
    WebView(context) {
    private val options =
        object : RoboWebSettings() {
                var safe = true

                override fun setSafeBrowsingEnabled(enabled: Boolean) {
                    safe = enabled
                }

                override fun getSafeBrowsingEnabled() = safe
            }
            .apply {
                javaScriptEnabled = false
                blockNetworkLoads = false
                allowFileAccess = true
                allowContentAccess = true
                domStorageEnabled = true
                setGeolocationEnabled(true)
                setSupportMultipleWindows(true)
                javaScriptCanOpenWindowsAutomatically = true
                mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                mediaPlaybackRequiresUserGesture = false
                cacheMode = WebSettings.LOAD_DEFAULT
                builtInZoomControls = true
                displayZoomControls = true
            }

    override fun loadUrl(url: String) {
        atLoad(this)
        super.loadUrl(url)
    }

    override fun getSettings(): RoboWebSettings = options

    override fun addJavascriptInterface(obj: Any, name: String) = fail()

    override fun createWebMessageChannel(): Array<WebMessagePort> = throw AssertionError()

    override fun postWebMessage(message: WebMessage, target: Uri) = fail()
}

@RunWith(RobolectricTestRunner::class)
@Config(shadows = [PageCalls::class, CookieCalls::class, SslCalls::class, AuthCalls::class])
class PageFrameTest {
    private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    private val frame = PageFrame(activity)
    private val html = "<p>🐋</p>"
    private var reason: PageStop? = null
    private var current = true

    @Before
    fun setup() {
        provider()
        PageCalls.reset()
        activity.setContentView(FrameLayout(activity).apply { addView(frame) })
    }

    private fun place(mode: Int = View.MeasureSpec.UNSPECIFIED) {
        frame.measure(
            View.MeasureSpec.makeMeasureSpec(380, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(900, mode),
        )
        frame.layout(0, 0, frame.measuredWidth, frame.measuredHeight)
    }

    private fun layout() {
        place()
        idle()
    }

    private fun load(
        scripts: Boolean = true,
        create: (Context) -> WebView = { WebView(it) },
    ): WebView? {
        reason = null
        frame.load(html.encodeToByteArray(), { current }, { reason = it }, scripts, create)
        layout()
        return frame.getChildAt(0) as? WebView
    }

    @Test
    fun onlyTheInjectedStyleIsUpdatedEvenIfThePagePrependsItsOwn() {
        val scripts = mutableListOf<String>()
        frame.style = "first"
        load { context ->
            object : WebView(context) {
                override fun evaluateJavascript(script: String, callback: ValueCallback<String>?) {
                    scripts += script
                }
            }
        }
        frame.style = "second"
        assertEquals(
            listOf(
                """document.getElementById('whaleshark-theme')?.replaceChildren("first")""",
                """document.getElementById('whaleshark-theme')?.replaceChildren("second")""",
            ),
            scripts,
        )
    }

    @Test
    fun checksProviderBeforeAndAfterCreation() {
        ShadowWebView.setCurrentWebViewPackage(null)
        fun unavailable() {
            assertNull(load { throw AssertionError("unexpected creation") })
            assertEquals(PageStop.UPDATE, reason)
        }
        unavailable()
        for (name in listOf(null, "151.9", "152", "v152.0", "152x.0", "+152.0", ".152")) {
            provider(name)
            unavailable()
        }
        provider()
        assertNull(load { throw IllegalStateException() })
        assertEquals(PageStop.UPDATE, reason)
        lateinit var view: WebView
        assertNull(
            load {
                view = WebView(it)
                provider("151.0")
                view
            }
        )
        assertTrue(shadowOf(view).wasDestroyCalled())
        assertNull(shadowOf(view).lastLoadedUrl)
        assertEquals(PageStop.UPDATE, reason)
    }

    @Test
    fun thePdfReaderCanOpenEveryBundledCharacterMapByItsExactName() {
        val assets = activity.assets
        val maps = assets.list("pdf").orEmpty().filter { it.endsWith(".bcmap") }
        assertTrue(maps.isNotEmpty())
        for (name in maps) {
            val expected = assets.open("pdf/$name").use { it.readBytes() }
            val actual = checkNotNull(assets.openPdfAsset(name)).use { it.readBytes() }
            assertArrayEquals(name, expected, actual)
        }
        assertNull(assets.openPdfAsset("other.bcmap"))
        assertNull(assets.openPdfAsset("../guides.json"))
    }

    @Test
    fun thePdfReaderLoadsOnlyItsBundledPageAndModulesAndAllowsPinchZoom() {
        PageCalls.finishes = false
        val reader = PdfReading { _, _, _ -> error("No document yet") }
        val client = PdfClient(activity, reader) { error("No message yet") }
        frame.loadPdf(client) { reason = it }
        place(View.MeasureSpec.EXACTLY)
        val view = frame.getChildAt(0) as WebView
        assertTrue(view.settings.blockNetworkLoads)
        assertFalse(view.settings.allowFileAccess)
        assertFalse(view.settings.allowContentAccess)
        assertFalse(view.settings.domStorageEnabled)
        assertTrue(view.settings.builtInZoomControls)
        assertFalse(view.isSaveEnabled)
        assertEquals(client.address, shadowOf(view).lastLoadedUrl)
        val assets =
            listOf(
                "reader.html",
                "reader.js",
                "pdf.min.mjs",
                "pdf.worker.min.mjs",
                "jbig2_nowasm_fallback.js",
                "openjpeg_nowasm_fallback.js",
                "90ms-RKSJ-H.bcmap",
                "Adobe-Japan1-UCS2.bcmap",
                "UniGB-UTF16-H.bcmap",
                "UniKS-UTF16-H.bcmap",
            )
        for (name in assets) {
            val response =
                view.request(
                    client.address.substringBeforeLast('/') + "/" + name,
                    name == "reader.html",
                )
            assertTrue(response!!.data.use { it.read() >= 0 })
            if (name.endsWith(".bcmap")) assertEquals("application/octet-stream", response.mimeType)
            if (name.endsWith(".js")) assertEquals("text/javascript", response.mimeType)
        }
        assertNull(view.request("https://example.org/90ms-RKSJ-H.bcmap", false)!!.data)
        assertNull(view.request("https://pdf.invalid/other/90ms-RKSJ-H.bcmap", false)!!.data)
        assertNull(view.request("https://example.org/reader.js", false)!!.data)
        assertNull(view.request("file:///report.pdf")!!.data)
        frame.release()
        assertTrue(shadowOf(view).wasDestroyCalled())
    }

    @Test
    fun settingsAndClientsAreInPlaceBeforeLoading() {
        val view = load { RecordingView(it) { view -> checkSettings(view) } }!!
        assertNotNull(shadowOf(view).lastLoadedUrl)
    }

    private fun checkSettings(view: RecordingView, scripts: Boolean = true) {
        with(view.settings) {
            assertEquals(scripts, javaScriptEnabled)
            assertTrue(blockNetworkLoads)
            assertFalse(allowFileAccess)
            assertFalse(allowContentAccess)
            assertFalse(domStorageEnabled)
            assertFalse(geolocationEnabled)
            assertFalse(supportMultipleWindows())
            assertFalse(javaScriptCanOpenWindowsAutomatically)
            assertEquals(WebSettings.MIXED_CONTENT_NEVER_ALLOW, mixedContentMode)
            assertTrue(mediaPlaybackRequiresUserGesture)
            assertEquals(WebSettings.LOAD_NO_CACHE, cacheMode)
            assertFalse(safeBrowsingEnabled)
            assertEquals(!scripts, builtInZoomControls)
            assertFalse(displayZoomControls)
        }
        assertFalse(view.isSaveEnabled)
        assertFalse(view.isSaveFromParentEnabled)
        assertEquals(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS, view.importantForAutofill)
        assertEquals(view to false, CookieCalls.setting)
        assertEquals(WebView.RENDERER_PRIORITY_BOUND to true, view.calls.priority)
        assertEquals(Color.TRANSPARENT, shadowOf(view).backgroundColor)
        assertNotNull(shadowOf(view).webViewClient)
        assertNotNull(shadowOf(view).webChromeClient)
        shadowOf(view).downloadListener.onDownloadStart("https://example.invalid", "", "", "", 1)
    }

    @Test
    fun onlyOneMainFrameGetsTheDocument() {
        val view = load()!!
        val url = shadowOf(view).lastLoadedUrl
        assertTrue(url.matches(Regex("https://page[.]invalid/[a-f0-9]{32}")))
        fun forbidden(response: WebResourceResponse?) {
            assertEquals(403, response!!.statusCode)
            assertEquals("Forbidden", response.reasonPhrase)
            assertEquals(-1, response.data.read())
        }
        forbidden(view.request(url, false))
        val client = shadowOf(view).webViewClient
        forbidden(client.shouldInterceptRequest(view, Resource(url, verb = "POST")))
        forbidden(client.shouldInterceptRequest(view, Resource(url, redirect = true)))
        for (address in
            listOf(
                "https://page.invalid/other",
                "https://else.invalid",
                "http://else.invalid",
                "ws://else.invalid",
                "wss://else.invalid",
                "intent://else.invalid#Intent;end",
                "javascript:void(0)",
                "blob:https://else.invalid/id",
                "custom:example",
                "file:///android_asset/a",
                "file:///android_res/raw/a",
                "file:///tmp/a",
                "content://x/a",
            )) {
            forbidden(view.request(address))
            forbidden(view.request(address, false))
        }
        assertNull(view.request("data:image/png;base64,AA==", false))
        val response = view.request()!!
        assertEquals(200, response.statusCode)
        assertEquals("OK", response.reasonPhrase)
        assertEquals("text/html", response.mimeType)
        assertEquals("utf-8", response.encoding)
        assertEquals(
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
            ),
            response.responseHeaders,
        )
        assertArrayEquals(html.encodeToByteArray(), response.data.readBytes())
        forbidden(view.request())
        frame.release()
        val second = load()!!
        assertNotEquals(url, shadowOf(second).lastLoadedUrl)
        current = false
        forbidden(second.request())
        frame.release()
        current = true
        val third = load()!!
        frame.release()
        forbidden(third.request())
    }

    @Test
    fun aPageWithoutScriptsIsServedOnceAndNothingElseIsAnswered() {
        frame.whole = true
        val view = load(scripts = false) { RecordingView(it) { checkSettings(it, false) } }!!
        val url = shadowOf(view).lastLoadedUrl
        for (address in listOf("https://else.invalid", "file:///tmp/a", "$url/part")) for (main in
            listOf(true, false)) assertEquals(403, view.request(address, main)!!.statusCode)
        val response = view.request()!!
        assertArrayEquals(html.encodeToByteArray(), response.data.readBytes())
        val headers = response.responseHeaders
        assertEquals(
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox",
            headers["Content-Security-Policy"],
        )
        assertEquals(403, view.request()!!.statusCode)
        frame.release()
        val scripted = load()!!.request()!!.responseHeaders
        assertEquals(scripted.keys, headers.keys)
        for (name in scripted.keys - "Content-Security-Policy") assertEquals(
            name,
            scripted[name],
            headers[name],
        )
    }

    @Test
    fun aPageWithoutScriptsThatTriesToLeaveStays() {
        val view = load(scripts = false)!!
        val client = shadowOf(view).webViewClient
        for (gesture in listOf(true, false)) assertTrue(
            client.shouldOverrideUrlLoading(
                view,
                Resource("https://other.invalid", gesture = gesture),
            )
        )
        idle()
        assertNull(reason)
        assertFalse(shadowOf(view).wasDestroyCalled())
        assertTrue(client.onRenderProcessGone(view, null))
        assertEquals(PageStop.GONE, reason)
    }

    @Test
    fun cancelsAuthenticationAndCertificatePrompts() {
        val view = load()!!
        val client = shadowOf(view).webViewClient
        val ssl = Shadow.newInstanceOf(SslErrorHandler::class.java)
        client.onReceivedSslError(view, ssl, null)
        assertTrue(Shadow.extract<SslCalls>(ssl).cancelled)
        val auth = Shadow.newInstanceOf(HttpAuthHandler::class.java)
        client.onReceivedHttpAuthRequest(view, auth, "host", "realm")
        assertTrue(Shadow.extract<AuthCalls>(auth).cancelled)
        val cert =
            object : ClientCertRequest() {
                var cancelled = false

                override fun cancel() {
                    cancelled = true
                }

                override fun getHost() = "host"

                override fun getPort() = 443

                override fun getKeyTypes() = emptyArray<String>()

                override fun getPrincipals() = emptyArray<Principal>()

                override fun proceed(key: PrivateKey, chain: Array<X509Certificate>) = fail()

                override fun ignore() = fail()
            }
        client.onReceivedClientCertRequest(view, cert)
        assertTrue(cert.cancelled)
    }

    @Test
    fun refusesNavigationWindowsPermissionsAndDialogs() {
        val view = load()!!
        val origin = shadowOf(view).lastLoadedUrl
        val client = shadowOf(view).webViewClient
        assertTrue(client.shouldOverrideUrlLoading(view, Resource("$origin#part")))
        assertTrue(client.shouldOverrideUrlLoading(view, Resource("https://example.invalid")))
        idle()
        assertNull(reason)
        val chrome = shadowOf(view).webChromeClient
        assertTrue(
            chrome.onConsoleMessage(ConsoleMessage("", "", 1, ConsoleMessage.MessageLevel.LOG))
        )
        val heard = mutableListOf<String>()
        frame.logged = { heard += it.message() }
        assertTrue(
            chrome.onConsoleMessage(
                ConsoleMessage("told", "", 1, ConsoleMessage.MessageLevel.ERROR)
            )
        )
        assertEquals(listOf("told"), heard)
        val permission =
            object : PermissionRequest() {
                var denied = false

                override fun deny() {
                    denied = true
                }

                override fun grant(resources: Array<String>) = fail()

                override fun getOrigin(): Uri = Uri.parse(origin)

                override fun getResources() = arrayOf(RESOURCE_VIDEO_CAPTURE)
            }
        chrome.onPermissionRequest(permission)
        assertTrue(permission.denied)
        var location: Triple<String, Boolean, Boolean>? = null
        chrome.onGeolocationPermissionsShowPrompt(origin) { address, allow, remember ->
            location = Triple(address, allow, remember)
        }
        assertEquals(Triple(origin, false, false), location)
        assertFalse(chrome.onCreateWindow(view, true, true, Message.obtain()))
        assertFalse(chrome.onShowFileChooser(view, { fail() }, null))
        for (dialog in listOf(chrome::onJsAlert, chrome::onJsConfirm, chrome::onJsBeforeUnload)) {
            val result = Shadow.newInstanceOf(JsResult::class.java)
            assertTrue(dialog(view, origin, "message", result))
            assertTrue(shadowOf(result).wasCancelled())
        }
        val prompt = Shadow.newInstanceOf(JsPromptResult::class.java)
        assertTrue(chrome.onJsPrompt(view, origin, "message", "default", prompt))
        assertTrue(shadowOf(prompt).wasCancelled())
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Test
    fun aPageThatLeavesByItselfOrLosesItsProcessIsStopped() {
        for (kind in listOf("navigation", "error", "http", "gone")) {
            val view = load()!!
            val client = shadowOf(view).webViewClient
            val own = Resource(shadowOf(view).lastLoadedUrl)
            val inner = Resource("https://other.invalid", main = false, gesture = false)
            val other = Resource("https://other.invalid", gesture = false)
            val response = WebResourceResponse("text/plain", "utf-8", null)
            assertTrue(client.shouldOverrideUrlLoading(view, inner))
            client.onReceivedError(view, inner, null)
            client.onReceivedError(view, own, null)
            client.onReceivedHttpError(view, inner, response)
            client.onReceivedHttpError(view, own, response)
            idle()
            assertNull(kind, reason)
            when (kind) {
                "navigation" -> assertTrue(client.shouldOverrideUrlLoading(view, other))
                "error" -> client.onReceivedError(view, other, null)
                "http" -> client.onReceivedHttpError(view, other, response)
                "gone" -> assertTrue(client.onRenderProcessGone(view, null))
            }
            idle()
            assertEquals(kind, if (kind == "gone") PageStop.GONE else PageStop.BLOCKED, reason)
            assertTrue(shadowOf(view).wasDestroyCalled())
            assertEquals(0, frame.childCount)
            assertTrue(client.onRenderProcessGone(view, null))
        }
    }

    @Test
    fun isAsHighAsThePageAndNeverHigherThanTheLimitSaysHowMuchThereIs() {
        val heard = mutableListOf<Pair<Int, Boolean>>()
        frame.measured = { height, cut -> heard += height to cut }
        val view = load()!!
        layout()
        assertEquals(300 to false, heard.last())
        view.calls.height = 460
        layout()
        assertEquals(460 to false, heard.last())
        view.calls.height = 5000
        layout()
        assertEquals(400 to true, heard.last())
        assertEquals(400, frame.height)
        assertEquals(setOf(461), view.calls.limits.toSet())
    }

    @Test
    fun theHeightFromBeforeThePageKnewItsWidthIsNotRead() {
        val heard = mutableListOf<Pair<Int, Boolean>>()
        frame.measured = { height, cut -> heard += height to cut }
        frame.finished = { place() }
        PageCalls.firstHeight = 5000
        load()
        layout()
        assertEquals(setOf(300 to false), heard.toSet())
    }

    @Test
    fun aWholePageTakesTheRoomAndItsOldHeightIsNotReadOnTheWayBack() {
        val heard = mutableListOf<Int>()
        var settled = 0
        frame.settled = { settled++ }
        val view = load()!!
        frame.whole = true
        assertTrue(view.settings.supportZoom() && view.settings.builtInZoomControls)
        place(View.MeasureSpec.EXACTLY)
        assertEquals(900, view.height)
        idle()
        idle()
        layout()
        assertEquals(1, settled)
        frame.measured = { height, _ -> heard += height }
        view.calls.height = 900
        frame.whole = false
        assertFalse(view.settings.supportZoom() || view.settings.builtInZoomControls)
        place()
        assertEquals(emptyList<Int>(), heard)
        view.calls.height = 300
        layout()
        assertEquals(2, settled)
        assertEquals(setOf(300), heard.toSet())
        assertSame(view, frame.getChildAt(0))
    }

    @Test
    fun aDragUpOrDownIsLeftToTheConversationAndOneSidewaysToThePage() {
        load()
        var kept = 0
        val parent =
            object : FrameLayout(frame.context) {
                override fun requestDisallowInterceptTouchEvent(disallow: Boolean) {
                    if (disallow) kept++
                }
            }
        (frame.parent as FrameLayout).removeView(frame)
        parent.addView(frame)
        fun drag(x: Float, y: Float): Int {
            kept = 0
            val steps =
                listOf(
                    Triple(MotionEvent.ACTION_DOWN, 0f, 0f),
                    Triple(MotionEvent.ACTION_MOVE, x, y),
                    Triple(MotionEvent.ACTION_UP, x, y),
                )
            for ((action, right, down) in steps) {
                val event = MotionEvent.obtain(0, 0, action, 100 + right, 100 + down, 0)
                frame.dispatchTouchEvent(event)
                frame.requestDisallowInterceptTouchEvent(false)
                event.recycle()
            }
            return kept
        }
        assertEquals(0, drag(0f, 0f))
        assertEquals(0, drag(5f, 40f))
        assertEquals(1, drag(40f, 5f))
        frame.requestDisallowInterceptTouchEvent(true)
        assertEquals(1, kept)
        frame.whole = true
        frame.requestDisallowInterceptTouchEvent(true)
        assertEquals(2, kept)
    }

    @Test
    fun textFollowsTheSizeOfThePhone() {
        frame.textZoom = 200
        val view = load()!!
        assertEquals(200, view.settings.textZoom)
        frame.textZoom = 115
        assertEquals(115, view.settings.textZoom)
    }
}
