package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** When [computer] last called a tool of a server. */
data class HubMcpUse(val computer: String, val at: Long)

/**
 * A server of the hub's own list that others may use, by its id there. [computers] is null for
 * every computer that joined.
 */
data class SharedMcp(val server: String, val computers: List<String>?, val uses: List<HubMcpUse>)

/**
 * A server of the hub as a computer last heard of it. [taken] says that its name is in use there.
 */
data class HubMcpServer(
    val id: String,
    val name: String,
    val status: McpStatus?,
    val taken: Boolean,
)

/** What a computer leaves out: for all of it when [scope] and [id] are null. */
data class HubMcpOut(val server: String, val scope: McpScope?, val id: String?)

/** The own server [server] gives way to the one with the id [to] on the hub, once that works. */
data class HubMcpMoved(val server: String, val to: String, val done: Boolean)

/** The servers of the hub on a computer that joined. [message] says what is in the way. */
data class HubMcpHere(
    val message: String?,
    val servers: List<HubMcpServer>,
    val out: List<HubMcpOut>,
    val moved: List<HubMcpMoved>,
    val suppressed: List<String> = emptyList(),
    val review: List<String> = emptyList(),
)

internal fun Fields.ids(key: String, form: Regex) =
    array(key).mapIndexed { index, value ->
        val path = "${at(key)}[$index]"
        readString(value, path).also { if (!form.matches(it)) invalid(path, "invalid id") }
    }

/** The part of the hub that runs MCP servers for the person's other computers. */
object HubMcp {
    const val FEATURE = "hub-mcp"
    const val MOVES = "hub-mcp-moves"

    /** Agents see a server that runs on the hub under its name with this in front. */
    const val PREFIX = "hub-"

    /** The most characters in the name of a server on the hub. */
    const val MAX_NAME_LENGTH = 28

    private const val MAX_MESSAGE_LENGTH = 1000
    private const val MAX_COMPUTERS = 32
    private const val MAX_OUT = 1000
    private const val COMPUTER = "computer"

    internal fun readShared(f: Fields) =
        SharedMcp(
            f.matching("server", mcpId),
            if (f.required("computers") is JsonNull) null else f.ids("computers", serverId),
            f.list("uses", max = MAX_COMPUTERS + 1) {
                HubMcpUse(it.matching("computer", serverId), it.count("at"))
            },
        )

    internal fun readBefore(f: Fields, key: String) = f.ids(key, mcpId)

    private fun readOut(f: Fields): HubMcpOut? {
        val server = f.matching("server", mcpId)
        val wire = f.string("scope")
        if (wire == COMPUTER) return HubMcpOut(server, null, null)
        val scope = McpScope.entries.find { it.wire == wire } ?: return null
        return HubMcpOut(server, scope, f.matching("id", mcpId))
    }

    internal fun readHere(f: Fields) =
        HubMcpHere(
            f.optional("message") { value, path -> readText(value, path, MAX_MESSAGE_LENGTH) },
            f.list("servers", max = MAX_MCP_SERVERS) {
                HubMcpServer(
                    it.matching("id", mcpId),
                    it.matching("name", mcpName),
                    readMcpStatus(it),
                    it.optional("taken", ::readBoolean) == true,
                )
            },
            f.list("out", max = MAX_OUT, read = ::readOut).filterNotNull(),
            f.list("moved", max = MAX_MCP_SERVERS) {
                HubMcpMoved(
                    it.matching("server", mcpId),
                    it.matching("to", mcpId),
                    it.boolean("done"),
                )
            },
            if ("suppressed" in f.json) f.ids("suppressed", mcpId) else emptyList(),
            if ("review" in f.json) f.ids("review", mcpId) else emptyList(),
        )

    private val add = SessionMethod("hub.mcpAdd") { readMcpServer(it.fields("server")) }

    private fun JsonObjectBuilder.computers(ids: List<String>?) {
        if (ids == null) put("computers", JsonNull)
        else {
            require(ids.size <= MAX_COMPUTERS && ids.all(serverId::matches))
            require(ids.toSet().size == ids.size)
            putJsonArray("computers") { for (id in ids) add(id) }
        }
    }

    /**
     * Adds a server that runs on the hub, for the other [computers] too, or for all of them when
     * that is null. The person does it in this app, which is [by]. [moved] says that it comes from
     * the list of another computer.
     */
    fun add(
        definition: McpDefinition,
        computers: List<String>?,
        by: String,
        moved: Boolean = false,
    ) =
        SessionCall(
            add,
            buildJsonObject {
                val program = definition.transport as? McpTransport.Program
                if (program == null) definition(definition)
                else definition(definition.copy(transport = program.copy(startWithSession = null)))
                computers(computers)
                put("by", by)
                if (moved) put("moved", true)
            },
        )

    private fun call(method: String, more: JsonObjectBuilder.() -> Unit) =
        SessionCall(SessionMethod(method) { Unit }, buildJsonObject(more))

    private fun known(id: String) = id.also { require(mcpId.matches(it)) }

    /** Lets other computers use a server of the hub's own list, or changes which ones may. */
    fun share(server: String, computers: List<String>?, by: String) =
        call("hub.mcpShare") {
            put("server", known(server))
            computers(computers)
            put("by", by)
        }

    /** Makes a server the hub's own again. */
    fun keep(server: String) = call("hub.mcpKeep") { put("server", known(server)) }

    /** Leaves a server of the hub out on the computer that is asked, or takes it in again. */
    fun leaveOut(what: HubMcpOut, out: Boolean) =
        call("hub.mcpLeaveOut") {
            require((what.scope == null) == (what.id == null))
            put("server", known(what.server))
            put("scope", what.scope?.wire ?: COMPUTER)
            what.id?.let { put("id", known(it)) }
            put("out", out)
        }

    /** Lets the server [to] on the hub take the place of an own one. Null takes this back. */
    fun move(server: String, to: String?, original: McpDefinition? = null) =
        call("hub.mcpMove") {
            put("server", known(server))
            put("to", to?.let(::known))
            if (original != null)
                putJsonObject("ifUnchanged") { definition(original, stored = true) }
        }
}
