package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val AGENT_UPDATES = "agent-updates"
const val AGENT_BROWSER_ACCESS = "agent-browser-access"
const val AGENT_UPDATE_CHECKS = "agent-update-checks"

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

data class ShortWriter(val writer: TitleWriter, val model: String? = null)

internal fun readShortWriter(value: JsonElement, path: String): ShortWriter =
    if (value is JsonObject && value["api"] == JsonPrimitive(true))
        ShortWriter(TitleWriter.Api, Fields(value, path).text("model", 256))
    else ShortWriter(readTitleWriter(value, path))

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

/**
 * Whom a change of a setting that follows the person is for. Only a server that gives
 * [EntityData.Settings.onlyHere] knows them. Without one, a computer with a value of its own
 * changes that one, and any other the value of all.
 */
enum class SettingsScope(val wire: String) {
    EVERYWHERE("everywhere"),
    HERE("here"),
}

internal fun NewSessionAgent.json() = buildJsonObject {
    put("agent", agent)
    put("model", model)
    put("thinkingLevel", model?.let { thinkingLevel })
    put("fast", model != null && fast)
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
    val projectsFolder: String? = null,
    val clearProjectsFolder: Boolean = false,
    val branchPrefix: String? = null,
    val branchNaming: BranchNaming? = null,
    val branchInstructions: String? = null,
    /** This and the next three only for a server that gives them. */
    val gitTextStyle: GitTextStyle? = null,
    val gitTextRules: String? = null,
    val pullRequestTemplate: Boolean? = null,
    val dropAgentCredit: Boolean? = null,
    val gitAutoPull: Boolean? = null,
    val continueAfterLimit: Boolean? = null,
    val archiveAfterMerge: String? = null,
    val archiveInactive: Boolean? = null,
    val archiveIdleDays: Int? = null,
    val archiveKeepPullRequests: Boolean? = null,
    val archiveOnClose: Boolean? = null,
    val snoozeUntilLimit: Boolean? = null,
    val promptSuggestions: Boolean? = null,
    val keepAwake: Boolean? = null,
    val keepRecord: Boolean? = null,
    val prepareWorktrees: Boolean? = null,
    val worktreeSweep: Boolean? = null,
    val updateByItself: Boolean? = null,
    val updateAgents: Boolean? = null,
    val checkAgentUpdates: Boolean? = null,
    val worktreeIdleDays: Int? = null,
    val windowsShell: WindowsShell? = null,
    val agentBrowserAccess: Boolean? = null,
    val allowPortForwardStreams: Boolean? = null,
    val discoverSessionPorts: Boolean? = null,
    /** Replaces every agent's preferences. */
    val agentPreferences: Map<String, AgentPreference>? = null,
    /** Replaces every agent's list. Only for a server that gives one. */
    val onlyModels: Map<String, List<String>>? = null,
    val quickReplies: Map<String, Boolean>? = null,
    /** Only for a server that announces [USAGE_CHOICE]. */
    val usageSources: Map<String, Boolean>? = null,
    val priceOverrides: List<PriceRow>? = null,
    val modelAliases: List<ModelAlias>? = null,
    /** Replaces the details of every agent. Only for a server that gives them. */
    val agentDetails: Map<String, AgentDetail>? = null,
    val scope: SettingsScope? = null,
    /**
     * The entries that this changes or removes, by the setting whose list they are in. The server
     * keeps its other entries. Requires [CHANGED_QUICK_REPLIES] for quick replies, [USAGE_CHOICE]
     * for the sources of usage and [CHANGED_SETTINGS] for other lists. A server that gives the
     * details of agents takes those too.
     */
    val changed: Map<String, List<String>>? = null,
    val titleInstructions: String? = null,
) {
    internal fun json(): JsonObject = buildJsonObject {
        defaultPermissionMode?.let { put("defaultPermissionMode", it.wire) }
        defaultProjectTrust?.let { put("defaultProjectTrust", it.wire) }
        if (clearNewSessionAgent) put("newSessionAgent", JsonNull)
        newSessionAgent?.let {
            put("newSessionAgent", it.json())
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
        if (clearProjectsFolder) put("projectsFolder", JsonNull)
        titleInstructions?.let { put("titleInstructions", it.titleInstructionsValue()) }
        projectsFolder?.let { put("projectsFolder", it) }
        branchPrefix?.let { put("branchPrefix", it) }
        branchNaming?.let { put("branchNaming", it.wire) }
        branchInstructions?.let { put("branchInstructions", it) }
        gitTextStyle?.let { put("gitTextStyle", it.wire) }
        gitTextRules?.let { put("gitTextRules", it) }
        pullRequestTemplate?.let { put("pullRequestTemplate", it) }
        dropAgentCredit?.let { put("dropAgentCredit", it) }
        gitAutoPull?.let { put("gitAutoPull", it) }
        continueAfterLimit?.let { put("continueAfterLimit", it) }
        archiveAfterMerge?.let { put("archiveAfterMerge", it) }
        archiveInactive?.let { put("archiveInactive", it) }
        archiveIdleDays?.let { put("archiveIdleDays", it) }
        archiveKeepPullRequests?.let { put("archiveKeepPullRequests", it) }
        archiveOnClose?.let { put("archiveOnClose", it) }
        snoozeUntilLimit?.let { put("snoozeUntilLimit", it) }
        promptSuggestions?.let { put("promptSuggestions", it) }
        keepAwake?.let { put("keepAwake", it) }
        keepRecord?.let { put("keepRecord", it) }
        prepareWorktrees?.let { put("prepareWorktrees", it) }
        worktreeSweep?.let { put("worktreeSweep", it) }
        updateByItself?.let { put("updateByItself", it) }
        updateAgents?.let { put("updateAgents", it) }
        checkAgentUpdates?.let { put("checkAgentUpdates", it) }
        worktreeIdleDays?.let { put("worktreeIdleDays", it) }
        windowsShell?.let { put("windowsShell", it.wire) }
        agentBrowserAccess?.let { put("agentBrowserAccess", it) }
        allowPortForwardStreams?.let { put("allowPortForwardStreams", it) }
        discoverSessionPorts?.let { put("discoverSessionPorts", it) }
        agentPreferences?.let { put("agentPreferences", agentPreferencesJson(it)) }
        quickReplies?.let { put("quickReplies", switchesJson(it)) }
        usageSources?.let { put("usageSources", switchesJson(it)) }
        priceOverrides?.let { put("priceOverrides", JsonArray(it.map(PriceRow::json))) }
        modelAliases?.let { put("modelAliases", JsonArray(it.map(ModelAlias::json))) }
        onlyModels?.let { put("onlyModels", onlyModelsJson(it)) }
        agentDetails?.let { put("agentDetails", agentDetailsJson(it)) }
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
    require(!(change.clearProjectsFolder && change.projectsFolder != null))
    change.projectsFolder?.let { require(validClientPath(it)) }
    change.worktreeIdleDays?.let { require(it in 1..365) }
    change.archiveIdleDays?.let { require(it in 1..365) }
    change.gitTextRules?.let { require(validGitTextRules(it)) }
    change.titleInstructions?.let { require(validGitTextRules(it)) }
    change.newSessionAgent?.let { require(agentId.matches(it.agent)) }
    change.agentPreferences?.let(::checkAgentPreferences)
    change.onlyModels?.let(::checkOnlyModels)
    change.agentDetails?.let(::checkAgentDetails)
    change.priceOverrides?.let { require(validPrices(it)) }
    change.modelAliases?.let { require(validAliases(it)) }
    change.usageSources?.let { sources ->
        require(sources.size <= Limits.MAX_AGENTS && sources.keys.all(agentId::matches))
    }
    val scope = change.scope?.let { mapOf("scope" to JsonPrimitive(it.wire)) }.orEmpty()
    val changed = change.changed?.let { mapOf("changed" to changedJson(it)) }.orEmpty()
    return SessionCall(SessionMethods.updateSettings, JsonObject(params + scope + changed))
}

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

private fun switchesJson(switches: Map<String, Boolean>) =
    JsonObject(switches.mapValues { JsonPrimitive(it.value) })

private fun changedJson(entries: Map<String, List<String>>) =
    JsonObject(entries.mapValues { (_, names) -> JsonArray(names.map(::JsonPrimitive)) })
