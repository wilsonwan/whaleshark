package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.MotionEvent
import android.webkit.WebView
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Run only on an isolated device with no saved machines, all external traffic blocked and a
 * recording resolver mapping *.page.test to 127.0.0.1. Pass the instrumentation argument
 * isolatedPageTest=true. Check the resolver log separately for every name below.
 */
class PageContainmentTest : Instrumentation() {
    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        if (arguments?.getString("isolatedPageTest") == "true") start()
        else finish(Activity.RESULT_CANCELED, Bundle.EMPTY)
    }

    override fun onStart() {
        val outcome = runCatching {
            check(!targetContext.noBackupFilesDir.resolve("machines.json").exists())
            val activity =
                startActivitySync(
                    Intent(targetContext, MainActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            try {
                ServerSocket(0, 8, InetAddress.getByName("127.0.0.1")).use { server ->
                    val base = "https://127.0.0.1:${server.localPort}"
                    val token = SystemClock.elapsedRealtime()
                    exercise(activity, "<noscript>Rendered</noscript>", server)
                    exercise(
                        activity,
                        """
                        <link rel="preconnect" href="https://connect-$token.page.test:${server.localPort}">
                        <link rel="dns-prefetch" href="//dns-$token.page.test">
                        <link rel="stylesheet" href="$base/style">
                        <style>@font-face{font-family:probe;src:url($base/font)}
                        button{position:fixed;inset:0;width:100%;height:100%;font-family:probe}</style>
                        <img src="$base/image"><iframe src="$base/frame"></iframe>
                        <form action="$base/form"><button>Rendered</button></form>
                    """,
                        server,
                        submit = true,
                    )
                    exercise(
                        activity,
                        """<meta http-equiv="refresh" content="0;url=$base/refresh">Rendered""",
                        server,
                        refresh = true,
                    )
                }
            } finally {
                runOnMainSync { activity.finish() }
            }
        }
        val results = Bundle()
        results.putString(
            REPORT_KEY_STREAMRESULT,
            outcome.exceptionOrNull()?.stackTraceToString()
                ?: "Rendered the page. No loopback connections. Check the isolated resolver log.",
        )
        finish(if (outcome.isSuccess) Activity.RESULT_OK else Activity.RESULT_CANCELED, results)
    }

    private fun exercise(
        activity: Activity,
        body: String,
        server: ServerSocket,
        submit: Boolean = false,
        refresh: Boolean = false,
    ) {
        val visible = CountDownLatch(1)
        var stop: PageStop? = null
        lateinit var frame: PageFrame
        runOnMainSync {
            frame = PageFrame(activity)
            activity.setContentView(frame)
            val html = "<!doctype html><title>Probe</title>$body"
            frame.load(
                html.encodeToByteArray(),
                { true },
                {
                    stop = it
                    visible.countDown()
                },
            )
            val view = frame.getChildAt(0) as? WebView ?: return@runOnMainSync
            view.setFindListener { _, count, done ->
                if (done && count > 0) visible.countDown()
            }
            fun verifyRender() {
                if (view.parent == null) return
                if (view.progress == 100 && view.title == "Probe") view.findAllAsync("Rendered")
                else view.postOnAnimation { verifyRender() }
            }
            verifyRender()
        }
        try {
            check(visible.await(15, TimeUnit.SECONDS)) { "No rendered text" }
            if (submit)
                runOnMainSync {
                    check(stop == null) { "Page stopped: $stop" }
                    val view = frame.getChildAt(0) as WebView
                    val down = SystemClock.uptimeMillis()
                    for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                        val event =
                            MotionEvent.obtain(
                                down,
                                SystemClock.uptimeMillis(),
                                action,
                                view.width / 2f,
                                view.height / 2f,
                                0,
                            )
                        view.dispatchTouchEvent(event)
                        event.recycle()
                    }
                }
            server.soTimeout = 3000
            try {
                server.accept().use { error("Unexpected loopback connection") }
            } catch (_: SocketTimeoutException) {
                runOnMainSync {
                    check(stop == null || refresh && stop == PageStop.BLOCKED) {
                        "Page stopped: $stop"
                    }
                }
            }
        } finally {
            runOnMainSync { frame.release() }
        }
    }
}
