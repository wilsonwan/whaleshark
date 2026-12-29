package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.MotionEvent
import android.webkit.WebView
import java.net.DatagramPacket
import java.net.DatagramSocket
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
                val local = InetAddress.getByName("127.0.0.1")
                ServerSocket(0, 8, local).use { server ->
                    val base = "https://127.0.0.1:${server.localPort}"
                    val token = SystemClock.elapsedRealtime()
                    exercise(
                        activity,
                        "<p id=p></p><script>p.textContent='Rendered'</script>",
                        server,
                    )
                    DatagramSocket(server.localPort, local).use { datagrams ->
                        exercise(activity, scripted(server.localPort, token), server)
                        datagrams.soTimeout = 1000
                        try {
                            datagrams.receive(DatagramPacket(ByteArray(2048), 2048))
                            error("Unexpected loopback datagram")
                        } catch (_: SocketTimeoutException) {}
                    }
                    for (leave in
                        listOf(
                            "location='$base/location'",
                            "location.replace('$base/replace')",
                            "location.reload()",
                        )) exercise(
                        activity,
                        "Rendered<script>$leave</script>",
                        server,
                        leaves = true,
                    )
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
                        leaves = true,
                    )
                    withoutScripts(activity, server, base, token)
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

    /** A page without scripts stays, whatever it tries, and none of its scripts run. */
    private fun withoutScripts(
        activity: Activity,
        server: ServerSocket,
        base: String,
        token: Long,
    ) {
        val script = "document.body.textContent='Ran'"
        val outside =
            """
            <base href="$base/base/">
            <meta http-equiv="refresh" content="0;url=$base/still-refresh">
            <link rel="preconnect" href="https://still-connect-$token.page.test:${server.localPort}">
            <link rel="dns-prefetch" href="//still-dns-$token.page.test">
            <link rel="stylesheet" href="$base/still-style">
            <style>@import "$base/still-import";
            @font-face{font-family:probe;src:url($base/still-font)}
            .cover{position:fixed;inset:0;width:100%;height:100%;font-family:probe}</style>
            <script>$script</script><script src="$base/still-script"></script>
            <img src="$base/still-image" onerror="$script"><img src="data:," onerror="$script">
            <iframe src="$base/still-frame"></iframe><object data="$base/still-object"></object>
            <embed src="$base/still-embed"><video src="$base/still-film" autoplay></video>
            <svg onload="$script"><image href="$base/still-drawing"/></svg>
        """
        for (pressed in
            listOf(
                """<form action="$base/still-form"><button class="cover">Rendered</button></form>""",
                """<a class="cover" href="$base/still-link" onclick="$script">Rendered</a>""",
                """<a class="cover" href="still-relative" target="_blank">Rendered</a>""",
                """<a class="cover" href="intent://still#Intent;end">Rendered</a>""",
                """<a class="cover" href="#part">Rendered</a><p id="part">Part</p>""",
            )) exercise(activity, outside + pressed, server, submit = true, scripts = false)
    }

    /** Tries every way a script has to reach another address. */
    private fun scripted(port: Int, token: Long): String {
        val address = "127.0.0.1:$port"
        val named = "script-$token.page.test:$port"
        return """
            <p id="p"></p>
            <script>
            const ways = [];
            for (const host of ["$address", "$named"]) ways.push(
              () => fetch("https://" + host + "/fetch", { mode: "no-cors" }),
              () => { const x = new XMLHttpRequest(); x.open("GET", "https://" + host + "/xhr"); x.send(); },
              () => new WebSocket("wss://" + host + "/socket"),
              () => new EventSource("https://" + host + "/events"),
              () => new WebTransport("https://" + host + "/transport"),
              () => navigator.sendBeacon("https://" + host + "/beacon", "x"),
              () => { new Image().src = "https://" + host + "/image"; },
              () => new Audio("https://" + host + "/audio").load(),
              () => import("https://" + host + "/module.js"),
              () => new Worker("https://" + host + "/worker.js"),
              () => new Worker(URL.createObjectURL(new Blob(["fetch('https://" + host + "/blob')"]))),
              () => window.open("https://" + host + "/open"),
              () => {
                for (const rel of ["preconnect", "dns-prefetch", "prefetch", "preload", "modulepreload", "stylesheet"]) {
                  const link = document.createElement("link");
                  link.rel = rel; link.as = "script"; link.href = "https://" + host + "/" + rel;
                  document.head.append(link);
                }
              },
              () => {
                const frame = document.createElement("iframe");
                frame.src = "https://" + host + "/frame";
                document.body.append(frame);
              },
              () => {
                const inner = document.createElement("iframe");
                inner.srcdoc = "<img src='https://" + host + "/inner'>";
                document.body.append(inner);
              },
              () => {
                const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:" + host }] });
                peer.createDataChannel("x");
                peer.createOffer().then((offer) => peer.setLocalDescription(offer));
              },
              () => {
                const form = document.createElement("form");
                form.action = "https://" + host + "/form"; form.method = "post";
                document.body.append(form); form.submit();
              },
            );
            for (const way of ways) try { Promise.resolve(way()).catch(() => {}); } catch {}
            p.textContent = "Rendered";
            </script>
        """
    }

    private fun exercise(
        activity: Activity,
        body: String,
        server: ServerSocket,
        submit: Boolean = false,
        leaves: Boolean = false,
        scripts: Boolean = true,
    ) {
        val visible = CountDownLatch(1)
        var stop: PageStop? = null
        lateinit var frame: PageFrame
        runOnMainSync {
            frame = PageFrame(activity)
            frame.whole = true
            activity.setContentView(frame)
            val html = "<!doctype html><title>Probe</title>$body"
            frame.load(
                html.encodeToByteArray(),
                { true },
                {
                    stop = it
                    visible.countDown()
                },
                scripts = scripts,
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
                    check(stop == null || leaves && stop == PageStop.BLOCKED) {
                        "Page stopped: $stop"
                    }
                }
            }
            if (!scripts) check(count(frame, "Rendered") > 0) { "The page left or ran a script" }
        } finally {
            runOnMainSync { frame.release() }
        }
    }

    private fun count(frame: PageFrame, words: String): Int {
        val answered = CountDownLatch(1)
        var found = 0
        runOnMainSync {
            val view = frame.getChildAt(0) as WebView
            view.setFindListener { _, count, done ->
                if (!done) return@setFindListener
                found = count
                answered.countDown()
            }
            view.findAllAsync(words)
        }
        check(answered.await(15, TimeUnit.SECONDS)) { "The page does not answer" }
        return found
    }
}
