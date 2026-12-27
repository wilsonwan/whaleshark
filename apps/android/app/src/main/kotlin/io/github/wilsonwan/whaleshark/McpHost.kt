package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.protocol.*
import java.net.URI
import kotlin.math.ceil
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal class McpQuestion(val title: String, val text: String, val answer: (Boolean) -> Unit)

private val empty = JsonObject(emptyMap())
private val pretty = Json { prettyPrint = true }

private fun JsonObject.string(key: String) =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.only(vararg names: String) = keys.all { it in names }

private fun JsonElement?.validId(): JsonPrimitive? {
    val id = this as? JsonPrimitive ?: return null
    if (id.isString) return id.takeIf { it.content.length in 1..128 }
    return id.takeIf { (it.longOrNull ?: return null) in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER }
}

private fun JsonObject.initializes(): Boolean {
    val info = get("appInfo") as? JsonObject ?: return false
    val caps = get("appCapabilities") as? JsonObject ?: return false
    if ("availableDisplayModes" in caps) {
        val modes = caps["availableDisplayModes"] as? JsonArray ?: return false
        if (
            modes.any {
                it !in
                    listOf(
                        JsonPrimitive("inline"),
                        JsonPrimitive("fullscreen"),
                        JsonPrimitive("pip"),
                    )
            }
        )
            return false
    }
    if ("tools" in caps) {
        val tools = caps["tools"] as? JsonObject ?: return false
        if (
            "listChanged" in tools &&
                tools["listChanged"] !in listOf(JsonPrimitive(true), JsonPrimitive(false))
        )
            return false
    }
    return only("appInfo", "appCapabilities", "protocolVersion") &&
        string("protocolVersion") == "2026-01-26" &&
        !info.string("name").isNullOrEmpty() &&
        info.string("version") != null &&
        ("experimental" !in caps || caps["experimental"] is JsonObject)
}

private fun JsonObject.draftText(): String? {
    if (!only("role", "content") || string("role") != "user") return null
    val content = get("content") ?: return null
    val blocks = content as? JsonArray ?: listOf(content)
    if (blocks.size !in 1..8) return null
    return blocks
        .map {
            val block = it as? JsonObject ?: return null
            if (!block.only("type", "text") || block.string("type") != "text") return null
            block.string("text")?.takeIf { text -> text.length in 1..8192 } ?: return null
        }
        .joinToString("\n")
}

private fun JsonObject.link(): String? {
    val url = string("url") ?: return null
    if (!only("url") || url.length > 2048) return null
    val uri =
        try {
            URI(url)
        } catch (_: java.net.URISyntaxException) {
            return null
        }
    return uri.toASCIIString().takeIf {
        uri.scheme?.lowercase() in setOf("https", "http") &&
            uri.host != null &&
            uri.rawUserInfo == null &&
            uri.port <= 65535
    }
}

internal class McpHost(
    private val scope: CoroutineScope,
    private val page: McpAppPage,
    private val connected: () -> Boolean,
    private val request: suspend (McpAppCall) -> McpAppPage?,
    private val open: (String) -> Boolean,
    private val append: (String) -> Boolean,
    private val send: (String) -> Unit,
) {
    val policy = McpPolicy(page.resources, page.connections)

    private enum class Phase {
        STARTING,
        WAITING,
        READY,
    }

    private var phase = Phase.STARTING
    val ready
        get() = phase == Phase.READY

    private var context = empty
    private val pending = mutableMapOf<JsonPrimitive, Job>()
    private val questions = mutableStateListOf<McpQuestion>()
    val question
        get() = questions.firstOrNull()

    var height by mutableIntStateOf(240)
        private set

    private var nextHeight: Int? = null
    private var away = false

    fun context(dark: Boolean, fullHeight: Int?) {
        context = buildJsonObject {
            put("theme", if (dark) "dark" else "light")
            put("displayMode", if (fullHeight == null) "inline" else "fullscreen")
            putJsonObject("containerDimensions") { put("maxHeight", fullHeight ?: 640) }
        }
        if (ready) notify("host-context-changed", context)
    }

    private fun post(fields: JsonObjectBuilder.() -> Unit) =
        send(
            buildJsonObject {
                put("jsonrpc", "2.0")
                fields()
            }
                .toString()
        )

    private fun notify(name: String, params: JsonObject) = post {
        put("method", "ui/notifications/$name")
        put("params", params)
    }

    private fun reply(id: JsonPrimitive, value: JsonObject) = post {
        put("id", id)
        put("result", value)
    }

    private fun refuse(id: JsonPrimitive, invalid: Boolean = false) = post {
        put("id", id)
        putJsonObject("error") {
            put("code", if (invalid) -32600 else -32601)
            put("message", if (invalid) "Invalid request." else "Not allowed.")
        }
    }

    fun disconnect() {
        away = true
        questions.clear()
        for ((id, job) in pending.toMap()) {
            pending.remove(id)
            job.cancel()
            refuse(id)
        }
    }

    private suspend fun ask(title: String, text: String): Boolean {
        val answer = CompletableDeferred<Boolean>()
        lateinit var shown: McpQuestion
        shown = McpQuestion(title, text) { if (question === shown) answer.complete(it) }
        questions.add(shown)
        try {
            return answer.await() && connected() && !away
        } finally {
            questions.remove(shown)
            if (question == null)
                nextHeight?.let {
                    height = it
                    nextHeight = null
                }
        }
    }

    private suspend fun call(tool: McpAppCall): JsonObject? {
        var call = tool
        while (connected() && !away) {
            val response = request(call) ?: return null
            if (!connected() || away) return null
            val approval = response.confirm ?: return response.result
            if (
                !ask(
                    "Run ${tool.name}?",
                    pretty.encodeToString(JsonObject.serializer(), tool.arguments),
                )
            )
                return null
            call = tool.copy(approval = approval)
        }
        return null
    }

    fun receive(text: String) {
        if (
            text.length > 65536 ||
                text.encodeToByteArray().size > 65536 ||
                jsonTextProblem(text) != null
        )
            return
        val message =
            try {
                Json.parseToJsonElement(text) as? JsonObject
            } catch (_: IllegalArgumentException) {
                null
            } ?: return
        if (message.string("jsonrpc") != "2.0") return
        val method = message.string("method") ?: return
        val id = message["id"].validId()
        if (id == null && "id" in message) return
        val params = message["params"] ?: empty
        if (!message.only("method", "id", "params", "jsonrpc") || params !is JsonObject) {
            if (id != null) refuse(id, true)
            return
        }
        if (id == null) {
            if (
                method == "ui/notifications/initialized" &&
                    phase == Phase.WAITING &&
                    params.isEmpty()
            ) {
                phase = Phase.READY
                notify("tool-input", buildJsonObject { put("arguments", page.input ?: empty) })
                notify("tool-result", page.result ?: empty)
            }
            if (
                method == "ui/notifications/size-changed" && ready && params.only("width", "height")
            ) {
                for (value in params.values) if (
                    value !is JsonPrimitive ||
                        value.isString ||
                        value.doubleOrNull?.let { it.isFinite() && it >= 0 } != true
                )
                    return
                val size =
                    ceil(params["height"]?.jsonPrimitive?.double ?: return)
                        .toInt()
                        .coerceIn(80, 640)
                if (question == null) height = size else nextHeight = size
            }
            return
        }
        if (method == "ui/initialize" && phase == Phase.STARTING && params.initializes()) {
            phase = Phase.WAITING
            reply(
                id,
                buildJsonObject {
                    put("protocolVersion", "2026-01-26")
                    putJsonObject("hostInfo") {
                        put("name", "Whaleshark")
                        put("version", "1")
                    }
                    putJsonObject("hostCapabilities") {
                        put("openLinks", empty)
                        put("serverTools", empty)
                        putJsonObject("sandbox") {
                            put("permissions", empty)
                            putJsonObject("csp") {
                                put(
                                    "resourceDomains",
                                    JsonArray(policy.resources.map(::JsonPrimitive)),
                                )
                                put(
                                    "connectDomains",
                                    JsonArray(policy.connections.map(::JsonPrimitive)),
                                )
                            }
                        }
                    }
                    put("hostContext", context)
                },
            )
            return
        }
        if (!ready || away || !connected() || id in pending || pending.size >= 16) return refuse(id)
        val run: suspend () -> JsonObject? =
            when (method) {
                "tools/call" -> {
                    val name = params.string("name") ?: return refuse(id, true)
                    val args = params["arguments"] ?: empty
                    if (
                        !params.only("name", "arguments") ||
                            !validAppTool(name) ||
                            args !is JsonObject
                    )
                        return refuse(id, true)
                    suspend { call(McpAppCall(name, args)) }
                }
                "ui/open-link" -> {
                    val url = params.link() ?: return refuse(id, true)
                    suspend { if (ask("Open this link?", url) && open(url)) empty else null }
                }
                "ui/message" -> {
                    val words = params.draftText() ?: return refuse(id, true)
                    suspend {
                        if (ask("Add to your message?", words) && append(words)) empty else null
                    }
                }
                else -> return refuse(id, true)
            }
        val job =
            scope.launch(start = CoroutineStart.LAZY) {
                val result = if (connected() && !away) run() else null
                if (pending.remove(id) != null) {
                    if (result != null && connected()) reply(id, result) else refuse(id)
                }
            }
        pending[id] = job
        job.start()
    }
}
