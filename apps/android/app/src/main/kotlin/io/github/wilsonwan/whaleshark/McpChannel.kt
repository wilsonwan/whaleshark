package io.github.wilsonwan.whaleshark

import android.net.Uri
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import androidx.webkit.WebViewFeature

internal fun canShowMcpApps() =
    try {
        supported() && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)
    } catch (_: RuntimeException) {
        false
    }

internal val mcpDocument =
    """
<!doctype html>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style>
<body><script>
addEventListener("message", function start(event) {
  if (!event.ports.length) return;
  removeEventListener("message", start);
  const port = event.ports[0];
  const frame = document.createElement("iframe");
  frame.sandbox = "allow-scripts";
  frame.allow = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'";
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = event.data;
  const send = data => frame.contentWindow.postMessage(data, "*");
  port.onmessage = e => send(JSON.parse(e.data));
  let since = performance.now(), count = 0, size;
  addEventListener("message", e => {
    if (e.source !== frame.contentWindow || e.origin !== "null" || !e.data || typeof e.data !== "object") return;
    const {id, method} = e.data;
    const refuse = () => {
      if (Number.isSafeInteger(id) || typeof id === "string" && id.length <= 128)
        send({jsonrpc:"2.0", id, error:{code:-32600,message:"Request refused."}});
    };
    if (performance.now() - since >= 1000) { since = performance.now(); count = 0; }
    const resize = method === "ui/notifications/size-changed" && id === undefined;
    if (!resize && (++count > 30 || typeof method !== "string" || method.startsWith("ui/notifications/sandbox-"))) return refuse();
    try {
      const text = JSON.stringify(e.data);
      if (text.length > 65536 || new TextEncoder().encode(text).length > 65536) return refuse();
      if (!resize) return port.postMessage(text);
      if (!size) setTimeout(() => { port.postMessage(JSON.stringify(size)); size = undefined; }, 34);
      const next = JSON.parse(text);
      if (next.params && typeof next.params === "object") {
        for (const key of ["width", "height"])
          if (!(key in next.params) && typeof size?.params?.[key] === "number") next.params[key] = size.params[key];
      }
      size = next;
    } catch { refuse(); }
  });
  document.body.append(frame);
});
</script>
"""
        .encodeToByteArray()

internal class McpChannel(
    val policy: McpPolicy,
    private val html: String,
    private val receive: (String) -> Unit,
) {
    private var port: WebMessagePort? = null

    fun start(view: WebView) {
        if (port != null) return
        val (local, remote) = view.createWebMessageChannel()
        port = local
        local.setWebMessageCallback(
            object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(from: WebMessagePort, message: WebMessage) {
                    if (port != null) message.data?.let(receive)
                }
            }
        )
        view.postWebMessage(WebMessage(html, arrayOf(remote)), Uri.EMPTY)
    }

    fun send(text: String) {
        port?.postMessage(WebMessage(text))
    }

    fun close() {
        port?.close()
        port = null
    }
}
