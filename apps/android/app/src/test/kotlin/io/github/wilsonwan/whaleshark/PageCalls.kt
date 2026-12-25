package io.github.wilsonwan.whaleshark

import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebView
import android.webkit.WebViewRenderProcess
import android.webkit.WebViewRenderProcessClient
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.RealObject
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowWebView
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

/** Stands in for the browser: it has the height of a page, draws at once and can hang. */
@Implements(WebView::class)
internal class PageCalls : ShadowWebView() {
    @RealObject private lateinit var view: WebView
    var height = firstHeight ?: contentHeight
        set(value) {
            field = value
            view.requestLayout()
        }

    var priority: Pair<Int, Boolean>? = null
        private set

    var ended = false
        private set

    val limits = mutableListOf<Int>()
    private var drawn = false
    private val main = Handler(Looper.getMainLooper())

    @Implementation
    override fun loadUrl(url: String) {
        super.loadUrl(url)
        loaded += view
        main.post { view.requestLayout() }
        if (finishes) main.post { webViewClient?.onPageFinished(view, url) }
    }

    @Implementation
    fun getContentHeight(): Int {
        val inflated = view.height * maxOf(contentWidth, view.width) / view.width
        return (maxOf(height, inflated) / view.resources.displayMetrics.density).toInt()
    }

    @Implementation fun computeHorizontalScrollRange() = maxOf(contentWidth, view.width)

    @Implementation
    fun onMeasure(width: Int, height: Int) {
        val most = View.MeasureSpec.getSize(height)
        val own = if (lastLoadedUrl == null) 0 else this.height
        val tall =
            when (View.MeasureSpec.getMode(height)) {
                View.MeasureSpec.EXACTLY -> most
                View.MeasureSpec.AT_MOST -> minOf(own, most)
                else -> own
            }
        limits += most
        val int = Int::class.javaPrimitiveType!!
        ReflectionHelpers.callInstanceMethod<Unit>(
            View::class.java,
            view,
            "setMeasuredDimension",
            ClassParameter.from(int, View.MeasureSpec.getSize(width)),
            ClassParameter.from(int, tall),
        )
    }

    @Implementation
    fun setFrame(left: Int, top: Int, right: Int, bottom: Int): Boolean {
        val int = Int::class.javaPrimitiveType!!
        return Shadow.directlyOn(
            view,
            View::class.java,
            "setFrame",
            *listOf(left, top, right, bottom).map { ClassParameter.from(int, it) }.toTypedArray(),
        )
    }

    @Implementation
    override fun setLayoutParams(params: ViewGroup.LayoutParams) {
        Shadow.directlyOn<Unit, View>(
            view,
            View::class.java,
            "setLayoutParams",
            ClassParameter.from(ViewGroup.LayoutParams::class.java, params),
        )
    }

    @Implementation
    fun postVisualStateCallback(id: Long, callback: WebView.VisualStateCallback) {
        main.post {
            callback.onComplete(id)
            if (!drawn && firstHeight != null) height = contentHeight
            drawn = true
        }
    }

    @Implementation
    override fun evaluateJavascript(script: String, callback: ValueCallback<String>?) {
        super.evaluateJavascript(script, callback)
        if (!hanging) callback?.onReceiveValue(answers[script] ?: everyAnswer)
    }

    @Implementation
    fun setRendererPriorityPolicy(priority: Int, waived: Boolean) {
        this.priority = priority to waived
    }

    @Implementation
    fun getWebViewRenderProcess(): WebViewRenderProcess =
        object : WebViewRenderProcess() {
            override fun terminate() = true.also { ended = true }
        }

    @Implementation fun setWebViewRenderProcessClient(client: WebViewRenderProcessClient?) = Unit

    companion object {
        var contentHeight = 300
        /** The height until the page is drawn once, when it differs. */
        var firstHeight: Int? = null
        var hanging = false
        /** What a page gives for a script, by the script. */
        val answers = mutableMapOf<String, String>()
        /** What it gives for any other script. */
        var everyAnswer = "0"
        var contentWidth = 0
        /** Whether a page ever loads to its end. */
        var finishes = true
        /** The views that were given an address, in order. */
        val loaded = mutableListOf<WebView>()

        fun reset() {
            contentHeight = 300
            firstHeight = null
            hanging = false
            answers.clear()
            everyAnswer = "0"
            contentWidth = 0
            finishes = true
            loaded.clear()
        }
    }
}

internal val WebView.calls: PageCalls
    get() = Shadow.extract(this)

internal fun View.webViews(): List<WebView> =
    when (this) {
        is WebView -> listOf(this)
        is ViewGroup -> (0 until childCount).flatMap { getChildAt(it).webViews() }
        else -> emptyList()
    }
