package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** What new sessions start with. A null [model] or [thinkingLevel] is the agent's default. */
data class NewSessionAgent(
    val agent: String,
    val model: String? = null,
    val thinkingLevel: String? = null,
    val fast: Boolean = false,
)

sealed interface TitleWriter {
    data object Session : TitleWriter

    data object Api : TitleWriter

    data object Unknown : TitleWriter

    data class Chosen(val agent: String, val model: String?, val thinkingLevel: String?) :
        TitleWriter
}

data class TitleEndpoint(val kind: String, val address: String) {
    internal fun json() = buildJsonObject {
        put("kind", kind)
        put("address", address)
    }
}

data class TitleApi(val kind: String, val address: String, val model: String) {
    val endpoint
        get() = TitleEndpoint(kind, address)
}

fun setTitleKey(endpoint: TitleEndpoint, key: String) =
    SessionCall(
        SessionMethods.setTitleKey,
        buildJsonObject {
            put("kind", endpoint.kind)
            put("address", endpoint.address)
            put("key", key)
        },
    )

fun removeTitleKey() = SessionCall(SessionMethods.removeTitleKey, JsonObject(emptyMap()))

fun checkTitleApi(endpoint: TitleEndpoint?, key: String?, withoutKey: Boolean) =
    SessionCall(
        SessionMethods.checkTitleApi,
        buildJsonObject {
            endpoint?.let { put("endpoint", it.json()) }
            if (withoutKey) put("key", JsonNull) else key?.let { put("key", it) }
        },
    )

data class TitleApiState(val keySet: Boolean, val canWriteTitles: Boolean)

fun titleApiState() = SessionCall(SessionMethods.titleApiState, JsonObject(emptyMap()))

internal fun readTitleWriter(value: JsonElement, path: String): TitleWriter =
    when (value) {
        JsonNull -> TitleWriter.Session
        JsonPrimitive("api") -> TitleWriter.Api
        is JsonObject ->
            try {
                val data = Fields(value, path)
                val id = data.text("agent", Limits.MAX_AGENT_ID_LENGTH)
                if (!agentId.matches(id)) TitleWriter.Unknown
                else
                    TitleWriter.Chosen(
                        id,
                        data.nullable("model", ::readModelId),
                        data.nullable("thinkingLevel", ::readLevelId),
                    )
            } catch (_: JsonReadException) {
                TitleWriter.Unknown
            }
        else -> TitleWriter.Unknown
    }

internal fun readTitleApi(value: JsonElement, path: String): TitleApi? =
    try {
        val data = Fields(readObject(value, path), path)
        TitleApi(data.text("kind", 64), data.text("address", 2048), data.text("model", 256))
    } catch (_: JsonReadException) {
        null
    }

enum class BranchNaming(val wire: String) {
    PREFIX("prefix"),
    SEMANTIC("semantic"),
    CUSTOM("custom"),
}

enum class McpStatus(val wire: String) {
    OK("ok"),
    NEEDS_SECRET("needs-secret"),
    NEEDS_SIGN_IN("needs-sign-in"),
}

/**
 * [target] is the command for a local server and the address for a remote one. A status this
 * version does not know is null.
 */
data class McpServer(
    val id: String,
    val name: String,
    val enabled: Boolean,
    val status: McpStatus?,
    val remote: Boolean,
    val target: String,
)

/**
 * Whom a change of a setting that follows the person is for. Only a server that gives
 * [EntityData.Settings.onlyHere] knows them. Without one, a computer with a value of its own
 * changes that one, and any other the value of all.
 */
enum class SettingsScope(val wire: String) {
    EVERYWHERE("everywhere"),
    HERE("here"),
}

/** Each value that is not null is changed; [clearNewSessionAgent] clears that setting. */
data class SettingsChange(
    val defaultPermissionMode: PermissionMode? = null,
    val defaultProjectTrust: ProjectTrust? = null,
    val newSessionAgent: NewSessionAgent? = null,
    val clearNewSessionAgent: Boolean = false,
    val titleWriter: TitleWriter? = null,
    val titleApi: TitleApi? = null,
    val clearTitleApi: Boolean = false,
    val branchPrefix: String? = null,
    val branchNaming: BranchNaming? = null,
    val branchInstructions: String? = null,
    val continueAfterLimit: Boolean? = null,
    val snoozeUntilLimit: Boolean? = null,
    val promptSuggestions: Boolean? = null,
    val keepAwake: Boolean? = null,
    val worktreeSweep: Boolean? = null,
    val worktreeIdleDays: Int? = null,
    /** Replaces every agent's preferences. */
    val agentPreferences: Map<String, AgentPreference>? = null,
    /** Replaces every agent's list. Only for a server that gives one. */
    val onlyModels: Map<String, List<String>>? = null,
    val scope: SettingsScope? = null,
) {
    internal fun json(): JsonObject = buildJsonObject {
        defaultPermissionMode?.let { put("defaultPermissionMode", it.wire) }
        defaultProjectTrust?.let { put("defaultProjectTrust", it.wire) }
        if (clearNewSessionAgent) put("newSessionAgent", JsonNull)
        newSessionAgent?.let {
            put(
                "newSessionAgent",
                buildJsonObject {
                    put("agent", it.agent)
                    put("model", it.model)
                    put("thinkingLevel", it.model?.let { _ -> it.thinkingLevel })
                    put("fast", it.model != null && it.fast)
                },
            )
        }
        if (clearTitleApi) put("titleApi", JsonNull)
        titleApi?.let {
            put(
                "titleApi",
                buildJsonObject {
                    put("kind", it.kind)
                    put("address", it.address)
                    put("model", it.model)
                },
            )
        }
        when (val writer = titleWriter) {
            null -> Unit
            TitleWriter.Unknown -> error("Unknown title writer")
            TitleWriter.Session -> put("titleWriter", JsonNull)
            TitleWriter.Api -> put("titleWriter", "api")
            is TitleWriter.Chosen ->
                put(
                    "titleWriter",
                    buildJsonObject {
                        require(agentId.matches(writer.agent))
                        put("agent", writer.agent)
                        put("model", writer.model)
                        put("thinkingLevel", writer.thinkingLevel.takeIf { writer.model != null })
                    },
                )
        }
        branchPrefix?.let { put("branchPrefix", it) }
        branchNaming?.let { put("branchNaming", it.wire) }
        branchInstructions?.let { put("branchInstructions", it) }
        continueAfterLimit?.let { put("continueAfterLimit", it) }
        snoozeUntilLimit?.let { put("snoozeUntilLimit", it) }
        promptSuggestions?.let { put("promptSuggestions", it) }
        keepAwake?.let { put("keepAwake", it) }
        worktreeSweep?.let { put("worktreeSweep", it) }
        worktreeIdleDays?.let { put("worktreeIdleDays", it) }
        agentPreferences?.let { put("agentPreferences", agentPreferencesJson(it)) }
        onlyModels?.let { put("onlyModels", onlyModelsJson(it)) }
    }

    /** The settings this changes, by their names on the server. */
    val names
        get() = json().keys
}

/** Fails when [change] changes nothing or holds a value the server would refuse. */
fun changeSettings(change: SettingsChange): SessionCall<Unit> {
    val params = change.json()
    require(!(change.clearTitleApi && change.titleApi != null))
    require(params.isNotEmpty()) { "expected at least one setting" }
    require(!(change.clearNewSessionAgent && change.newSessionAgent != null))
    change.worktreeIdleDays?.let { require(it in 1..365) }
    change.newSessionAgent?.let { require(agentId.matches(it.agent)) }
    change.agentPreferences?.let(::checkAgentPreferences)
    change.onlyModels?.let(::checkOnlyModels)
    val scope = change.scope?.let { mapOf("scope" to JsonPrimitive(it.wire)) }.orEmpty()
    return SessionCall(SessionMethods.updateSettings, JsonObject(params + scope))
}

/** Turns an MCP server on or off for every agent and project that has no switch of its own. */
fun enableMcpServer(id: String, enabled: Boolean) =
    SessionCall(
        SessionMethods.updateMcpServer,
        buildJsonObject {
            require(mcpId.matches(id))
            put("id", id)
            put("enabled", enabled)
        },
    )

private val mcpId = Regex("[A-Za-z0-9_-]{1,64}")

internal fun readBoolean(value: JsonElement, path: String): Boolean {
    if (value !is JsonPrimitive || value.isString || value.content !in setOf("true", "false"))
        invalid(path, "expected a boolean")
    return value.content == "true"
}

internal fun readNewSessionAgent(value: JsonElement, path: String): NewSessionAgent {
    val data = Fields(readObject(value, path), path)
    val agent = data.string("agent")
    if (!agentId.matches(agent) || agent.length > Limits.MAX_AGENT_ID_LENGTH)
        invalid(data.at("agent"), "invalid agent id")
    return NewSessionAgent(
        agent,
        data.nullable("model", ::readModelId),
        data.nullable("thinkingLevel", ::readLevelId),
        data.boolean("fast"),
    )
}

internal fun readBranchNaming(value: JsonElement, path: String): BranchNaming? {
    val wire = readText(value, path, Limits.MAX_MODE_ID_LENGTH)
    return BranchNaming.entries.find { it.wire == wire }
}

internal fun readMcpServer(data: Fields): McpServer {
    val id = data.string("id")
    if (!mcpId.matches(id)) invalid(data.at("id"), "invalid id")
    val transport = data.fields("transport")
    val remote = transport.string("kind") == "http"
    return McpServer(
        id = id,
        name = data.text("name", 32),
        enabled = data.boolean("enabled"),
        status = data.string("status").let { wire -> McpStatus.entries.find { it.wire == wire } },
        remote = remote,
        target = if (remote) transport.text("url", 2048) else transport.text("command", 1024),
    )
}
