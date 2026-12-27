package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

const val MCP_APPS = "mcp-apps"
internal val mcpAppId =
    Regex(
        "[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[1-8][a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}"
    )
private val toolName = Regex("[A-Za-z0-9_.-]{1,128}")

fun validAppTool(value: String) = toolName.matches(value)

data class McpAppCall(val name: String, val arguments: JsonObject, val approval: String? = null)

data class McpAppPage(
    val html: String? = null,
    val input: JsonObject? = null,
    val result: JsonObject? = null,
    val resources: List<String> = emptyList(),
    val connections: List<String> = emptyList(),
    val gone: Boolean = false,
    val confirm: String? = null,
)

internal fun readMcpApp(f: Fields): McpAppPage {
    val csp = if ("csp" in f.json) f.fields("csp") else null
    fun domains(key: String): List<String> {
        if (csp == null || key !in csp.json) return emptyList()
        val values = csp.array(key)
        if (values.size > 64) invalid(csp.at(key), "too many domains")
        return values.map {
            readString(it, csp.at(key)).also { value ->
                if (value.length > 512) invalid(csp.at(key), "domain too long")
            }
        }
    }
    return McpAppPage(
        f.optional("html") { v, p ->
            readString(v, p).also { if (it.length > 512 * 1024) invalid(p, "app too long") }
        },
        f.optional("input", ::readObject),
        f.optional("result", ::readObject),
        domains("resourceDomains"),
        domains("connectDomains"),
        "gone" in f.json && f.boolean("gone"),
        f.optional("confirm") { v, p ->
            readString(v, p).also { if (!mcpAppId.matches(it)) invalid(p, "expected an approval") }
        },
    )
}

fun mcpApp(session: String, app: String, call: McpAppCall? = null) =
    SessionCall(
        McpMethods.app,
        buildJsonObject {
            put("session", entityId(session))
            require(mcpAppId.matches(app))
            put("app", app)
            if (call != null)
                putJsonObject("call") {
                    require(validAppTool(call.name))
                    put("name", call.name)
                    put("arguments", call.arguments)
                    call.approval?.let {
                        require(mcpAppId.matches(it))
                        put("approval", it)
                    }
                }
        },
    )
