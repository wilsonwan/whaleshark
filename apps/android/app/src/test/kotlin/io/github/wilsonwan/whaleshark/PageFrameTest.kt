package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.pm.PackageInfo
import android.net.Uri
import android.os.Message
import android.view.View
import android.webkit.*
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.X509Certificate
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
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
) : WebResourceRequest {
    override fun getUrl(): Uri = Uri.parse(address)

    override fun isForMainFrame() = main

    override fun isRedirect() = redirect

    override fun hasGesture() = true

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
                javaScriptEnabled = true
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
                builtInZoomControls = false
                displayZoomControls = true
            }

    override fun loadUrl(url: String) {
        atLoad(this)
        super.loadUrl(url)
    }

    override fun getSettings(): RoboWebSettings = options

    override fun addJavascriptInterface(obj: Any, name: String) = fail()
}

@RunWith(RobolectricTestRunner::class)
@Config(shadows = [CookieCalls::class, SslCalls::class, AuthCalls::class])
class PageFrameTest {
    private val frame = PageFrame(RuntimeEnvironment.getApplication())
    private val html = "<p>🐋</p>"
    private var reason: PageStop? = null
    private var current = true

    @Before fun setup() = provider()

    private fun load(create: (Context) -> WebView = { WebView(it) }): WebView? {
        reason = null
        frame.load(html.encodeToByteArray(), { current }, { reason = it }, create)
        return frame.getChildAt(0) as? WebView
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
    fun settingsAndClientsAreInPlaceBeforeLoading() {
        val view = load { RecordingView(it, ::checkSettings) }!!
        assertNotNull(shadowOf(view).lastLoadedUrl)
    }

    private fun checkSettings(view: RecordingView) {
        with(view.settings) {
            assertFalse(javaScriptEnabled)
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
            assertTrue(builtInZoomControls)
            assertFalse(displayZoomControls)
        }
        assertFalse(view.isSaveEnabled)
        assertFalse(view.isSaveFromParentEnabled)
        assertEquals(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS, view.importantForAutofill)
        assertEquals(view to false, CookieCalls.setting)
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
                    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; sandbox",
                "Connection-Allowlist" to "()",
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
        val chrome = shadowOf(view).webChromeClient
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
}
