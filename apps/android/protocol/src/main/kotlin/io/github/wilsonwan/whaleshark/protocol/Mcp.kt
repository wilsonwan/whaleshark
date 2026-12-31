package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

const val MCP_EDITS = "mcp-edits"
const val MCP_AGENT_ADD = "mcp-agent-add"
const val MCP_COMMAND_STARTUP = "mcp-command-startup"
const val MAX_MCP_SERVERS = 50
const val MAX_MCP_ARGUMENTS = 64
const val MAX_MCP_VARIABLES = 64
const val MAX_MCP_SECRET_VARIABLES = 32
const val MAX_MCP_HEADERS = 32
const val MAX_MCP_SECRET_HEADERS = 16
private const val MAX_MCP_IMPORTS = 200
private const val MAX_MCP_SWITCHES = 1000
private const val MAX_ADDRESS_LENGTH = 2048
private const val MAX_COMMAND_LENGTH = 1024
private const val MAX_ARGUMENT_LENGTH = 4096
private const val MAX_CLIENT_ID_BYTES = 1024
private const val MAX_CODE_BYTES = 4096
private const val MAX_SIGN_IN_PAGE_LENGTH = 16 * 1024
private const val MAX_FILE_LENGTH = 255
private const val MAX_REASON_LENGTH = 160
private const val CLIENT_SECRET = "clientSecret"

enum class McpStatus(val wire: String) {
    OK("ok"),
    NEEDS_SECRET("needs-secret"),
    NEEDS_SIGN_IN("needs-sign-in"),
}

/** The name of a value that is kept secret, and whether the computer has it. */
data class McpSecret(val name: String, val set: Boolean)

/** How agents reach a server. In a call to the computer only the names of secrets count. */
sealed interface McpTransport {
    val secrets: List<McpSecret>

    data class Program(
        val command: String,
        val args: List<String> = emptyList(),
        val env: Map<String, String> = emptyMap(),
        val secretEnv: List<McpSecret> = emptyList(),
        val startWithSession: Boolean? = null,
    ) : McpTransport {
        override val secrets
            get() = secretEnv
    }

    /** [clientSecretSet] is null when the computer does not say. */
    data class Remote(
        val url: String,
        val headers: Map<String, String> = emptyMap(),
        val signIn: Boolean = false,
        val clientId: String? = null,
        val clientSecretSet: Boolean? = null,
        val secretHeaders: List<McpSecret> = emptyList(),
    ) : McpTransport {
        override val secrets
            get() = secretHeaders
    }
}

/**
 * A status this version does not know is null. [updatedAt] is in milliseconds since the epoch and
 * moves with every change of the server itself, but not with its keys and switches.
 */
data class McpServer(
    val id: String,
    val name: String,
    val enabled: Boolean,
    val status: McpStatus?,
    val transport: McpTransport,
    val updatedAt: Long = 0,
)

enum class McpScope(val wire: String) {
    PROJECT("project"),
    AGENT("agent"),
}

/** One project or agent for which [server] is on or off whatever holds for every session. */
data class McpSwitch(val server: String, val scope: McpScope, val id: String, val on: Boolean)

data class McpDefinition(val name: String, val enabled: Boolean, val transport: McpTransport)

data class McpOffer(val name: String, val transport: McpTransport)

/** What a scan found in an agent's own settings. An id is good for ten minutes. */
sealed interface McpFound {
    val agent: String
    val file: String

    data class Server(
        override val agent: String,
        override val file: String,
        val id: String,
        val offer: McpOffer,
    ) : McpFound

    data class Unreadable(
        override val agent: String,
        override val file: String,
        val reason: String,
    ) : McpFound
}

/** [server] is null when it was not imported, for the reason [error], which is an open set. */
data class McpImported(val id: String, val server: McpServer?, val error: String?)

/** [servers] is null when the file could not be read, for [reason]. */
data class McpRepositoryFile(val file: String, val servers: List<McpOffer>?, val reason: String?)

/**
 * Not checked: whoever opens [authorizationUrl] has to check all of it first. [issuerExpected] says
 * that the provider names itself in its answer. An older server does not tell.
 */
class McpSignInPage(
    val authorizationUrl: String,
    val issuer: String,
    val tokenEndpoint: String,
    val confirmClientSecret: Boolean,
    val issuerExpected: Boolean = false,
)

internal val mcpId = Regex("[A-Za-z0-9_-]{1,64}")
internal val mcpName = Regex("[a-z][a-z0-9_-]{0,31}")
private val headerName = Regex("[!#$%&'*+.^_`|~A-Za-z0-9-]{1,128}")
private val signInState = Regex("[A-Za-z0-9_-]{43}")
private val redirect = Regex("http://127\\.0\\.0\\.1:([1-9][0-9]{0,4})/mcp/callback")
private val mcpAddress =
    Regex("(https?)://([^/?#\\\\@\\s]+)(?:[/?#]\\S*)?", RegexOption.IGNORE_CASE)
private val loopbackHost =
    Regex("(?:localhost|\\[::1]|127(?:\\.\\d{1,3}){3})(?::\\d*)?", RegexOption.IGNORE_CASE)

private fun clean(text: String): Boolean {
    var index = 0
    while (index < text.length) {
        val point = text.codePointAt(index)
        if (
            when (Character.getType(point).toByte()) {
                Character.CONTROL,
                Character.SURROGATE,
                Character.LINE_SEPARATOR,
                Character.PARAGRAPH_SEPARATOR -> true
                else -> false
            }
        )
            return false
        index += Character.charCount(point)
    }
    return true
}

private fun cleanText(text: String, max: Int) =
    text.codePointCount(0, text.length) in 1..max && clean(text)

fun validMcpName(name: String) = mcpName.matches(name) && name != "whaleshark"

/** HTTPS, or HTTP to the computer itself. The computer checks the address again. */
fun validMcpAddress(address: String): Boolean {
    val parts = mcpAddress.matchEntire(address)?.takeIf { cleanText(address, MAX_ADDRESS_LENGTH) }
    val (scheme, host) = parts?.destructured ?: return false
    return scheme.equals("https", ignoreCase = true) || loopbackHost.matches(host)
}

private fun commandName(name: String) = "/" !in name && name != "." && name != ".."

fun mcpCommandProblem(command: String): String? {
    val local = isLocalPath(command)
    if (!local && command.startsWith("\\\\")) return "Windows network paths are not supported"
    if (!cleanText(command, MAX_COMMAND_LENGTH) || (!local && !commandName(command)))
        return "Use a program's name or its full path."
    return null
}

fun validMcpCommand(command: String) = mcpCommandProblem(command) == null

fun validMcpArgument(argument: String) = cleanText(argument, MAX_ARGUMENT_LENGTH)

fun validHeaderName(name: String) = headerName.matches(name)

/** A plain value of a variable or a header. It may be empty. */
fun validPlainValue(value: String) =
    value.codePointCount(0, value.length) <= MAX_ARGUMENT_LENGTH && clean(value.replace("\t", ""))

fun validMcpClientId(id: String) =
    cleanText(id, MAX_CLIENT_ID_BYTES) && id.encodeToByteArray().size <= MAX_CLIENT_ID_BYTES

fun validSignInState(state: String) = signInState.matches(state)

fun validSignInCode(code: String) =
    cleanText(code, MAX_CODE_BYTES) && code.encodeToByteArray().size <= MAX_CODE_BYTES

object McpMethods {
    val app = SessionMethod("mcp.app", ::readMcpApp)
    val add = SessionMethod("mcp.add") { readMcpServer(it.fields("server")) }
    val update = SessionMethod("mcp.update") { readMcpServer(it.fields("server")) }
    val remove = SessionMethod("mcp.remove") { Unit }
    val setSecret = SessionMethod("mcp.setSecret") { Unit }
    val setSwitch = SessionMethod("mcp.setSwitch") { Unit }
    val scan =
        SessionMethod("mcp.scanImports") {
            it.list("found", max = MAX_MCP_IMPORTS, read = ::readFound)
        }
    val import =
        SessionMethod("mcp.importServers") {
            it.list("servers", max = MAX_MCP_IMPORTS, read = ::readImported)
        }
    val repositoryFiles =
        SessionMethod("mcp.repoFiles") { it.list("files", read = ::readRepositoryFile) }
    val startSignIn = SessionMethod("mcp.signInStart", ::readSignInPage)
    val finishSignIn = SessionMethod("mcp.signInFinish") { Unit }
    val cancelSignIn = SessionMethod("mcp.signInCancel") { Unit }
    val signOut = SessionMethod("mcp.signOut") { Unit }

    val all: Set<SessionMethod<*>> =
        setOf(
            app,
            add,
            update,
            remove,
            setSecret,
            setSwitch,
            scan,
            import,
            repositoryFiles,
            startSignIn,
            finishSignIn,
            cancelSignIn,
            signOut,
        )

    /** Their requests hold a key or a code, which a refusal could repeat. */
    internal val withSecret = setOf(setSecret.name, finishSignIn.name)
}

private fun call(server: String, key: String = "server", more: JsonObjectBuilder.() -> Unit = {}) =
    buildJsonObject {
        put(key, server.also { require(mcpId.matches(it)) })
        more()
    }

private fun JsonObjectBuilder.transport(transport: McpTransport, stored: Boolean = false) =
    putJsonObject("transport") {
        when (transport) {
            is McpTransport.Program -> {
                val command = transport.command
                val savedName =
                    stored && cleanText(command, MAX_COMMAND_LENGTH) && commandName(command)
                if (!savedName) {
                    mcpCommandProblem(command)?.let { throw IllegalArgumentException(it) }
                }
                require(transport.args.size <= MAX_MCP_ARGUMENTS)
                require(transport.args.all(::validMcpArgument))
                require(transport.env.size <= MAX_MCP_VARIABLES)
                require(transport.secretEnv.size <= MAX_MCP_SECRET_VARIABLES)
                val names = transport.env.keys + transport.secretEnv.map { it.name }
                require(names.all(::validEnvName))
                require(names.size == transport.env.size + transport.secretEnv.size)
                put("kind", "command")
                put("command", transport.command)
                putJsonArray("args") { transport.args.forEach(::add) }
                values("env", transport.env)
                putJsonArray("secretEnv") { transport.secretEnv.forEach { add(it.name) } }
                transport.startWithSession?.let { put("startWithSession", it) }
            }
            is McpTransport.Remote -> {
                require(validMcpAddress(transport.url))
                require(transport.headers.size <= MAX_MCP_HEADERS)
                require(transport.secretHeaders.size <= MAX_MCP_SECRET_HEADERS)
                val names = transport.headers.keys + transport.secretHeaders.map { it.name }
                require(names.all(::validHeaderName))
                require(
                    names.mapTo(mutableSetOf()) { it.lowercase() }.size ==
                        transport.headers.size + transport.secretHeaders.size
                )
                require(transport.headers.keys.none { it.equals("authorization", true) })
                put("kind", "http")
                put("url", transport.url)
                values("headers", transport.headers)
                put("auth", if (transport.signIn) "oauth" else "none")
                transport.clientId?.let {
                    require(validMcpClientId(it))
                    put("clientId", it)
                }
                putJsonArray("secretHeaders") { transport.secretHeaders.forEach { add(it.name) } }
            }
        }
    }

private fun JsonObjectBuilder.values(key: String, values: Map<String, String>) =
    putJsonObject(key) {
        for ((name, value) in values) {
            require(validPlainValue(value))
            put(name, value)
        }
    }

private fun JsonObjectBuilder.name(name: String) {
    require(validMcpName(name))
    put("name", name)
}

internal fun JsonObjectBuilder.definition(definition: McpDefinition, stored: Boolean = false) {
    name(definition.name)
    put("enabled", definition.enabled)
    transport(definition.transport, stored)
}

fun addMcpServer(definition: McpDefinition) =
    SessionCall(McpMethods.add, buildJsonObject { definition(definition) })

/** What is null stays as it is. */
fun updateMcpServer(
    id: String,
    name: String? = null,
    enabled: Boolean? = null,
    transport: McpTransport? = null,
    original: McpDefinition? = null,
) =
    SessionCall(
        McpMethods.update,
        call(id, "id") {
            require(name != null || enabled != null || transport != null)
            name?.let { name(it) }
            enabled?.let { put("enabled", it) }
            transport?.let { transport(it) }
            if (original != null)
                putJsonObject("ifUnchanged") {
                    if (name != null) name(original.name)
                    if (enabled != null) put("enabled", original.enabled)
                    if (transport != null) transport(original.transport, stored = true)
                }
        },
    )

fun removeMcpServer(id: String) = SessionCall(McpMethods.remove, call(id, "id"))

/** Which value of a server a key is for. */
sealed interface McpKey {
    val name: String

    data class Variable(override val name: String) : McpKey

    data class Header(override val name: String) : McpKey

    data object ClientSecret : McpKey {
        override val name
            get() = CLIENT_SECRET
    }
}

/** A null [value] deletes the key. */
fun setMcpSecret(id: String, key: McpKey, value: String?) =
    SessionCall(
        McpMethods.setSecret,
        call(id, "id") {
            require(value == null || validSecretValue(value))
            put(
                "kind",
                when (key) {
                    is McpKey.Variable -> "env".also { require(validEnvName(key.name)) }
                    is McpKey.Header -> "header".also { require(validHeaderName(key.name)) }
                    McpKey.ClientSecret -> "oauth"
                },
            )
            put("name", key.name)
            put("value", value)
        },
    )

/** Without [on], what holds for every session holds for [id] too. */
fun setMcpSwitch(server: String, scope: McpScope, id: String, on: Boolean?) =
    SessionCall(
        McpMethods.setSwitch,
        call(server) {
            require(mcpId.matches(id))
            put("scope", scope.wire)
            put("id", id)
            put("on", on)
        },
    )

fun scanMcpImports() = SessionCall(McpMethods.scan, JsonObject(emptyMap()))

fun importMcpServers(found: Set<String>) =
    SessionCall(
        McpMethods.import,
        buildJsonObject {
            require(found.size in 1..MAX_MCP_IMPORTS && found.all(mcpId::matches))
            putJsonArray("found") { found.forEach(::add) }
        },
    )

fun mcpRepositoryFiles(project: String) =
    SessionCall(McpMethods.repositoryFiles, call(project, "project"))

fun startMcpSignIn(server: String, returnTo: String) =
    SessionCall(
        McpMethods.startSignIn,
        call(server) {
            require(
                redirect.matchEntire(returnTo)?.let { it.groupValues[1].toInt() <= 65535 } == true
            )
            put("redirect", returnTo)
        },
    )

fun finishMcpSignIn(server: String, code: String, state: String) =
    SessionCall(
        McpMethods.finishSignIn,
        call(server) {
            require(validSignInCode(code) && validSignInState(state))
            put("code", code)
            put("state", state)
        },
    )

fun cancelMcpSignIn(server: String) = SessionCall(McpMethods.cancelSignIn, call(server))

fun signOutOfMcp(server: String) = SessionCall(McpMethods.signOut, call(server))

internal fun readMcp(data: Fields) =
    EntityData.Mcp(
        data.list("servers", max = MAX_MCP_SERVERS, read = ::readMcpServer),
        data.list("switches", max = MAX_MCP_SWITCHES, read = ::readSwitch).filterNotNull(),
    )

private fun Fields.id(key: String) =
    string(key).also { if (!mcpId.matches(it)) invalid(at(key), "invalid id") }

internal fun readMcpServer(data: Fields) =
    McpServer(
        id = data.id("id"),
        name = data.text("name", 32),
        enabled = data.boolean("enabled"),
        status = readMcpStatus(data),
        transport = readTransport(data.fields("transport")),
        updatedAt = data.count("updatedAt"),
    )

internal fun readMcpStatus(data: Fields): McpStatus? {
    val wire = data.string("status")
    return McpStatus.entries.find { it.wire == wire }
}

private fun readSwitch(data: Fields): McpSwitch? {
    val wire = data.string("scope")
    val scope = McpScope.entries.find { it.wire == wire } ?: return null
    return McpSwitch(data.id("server"), scope, data.id("id"), data.boolean("on"))
}

private fun readTransport(data: Fields): McpTransport {
    fun secrets(key: String, max: Int) =
        data.list(key, max = max) { McpSecret(it.text("name", 128), it.boolean("set")) }
    return when (data.string("kind")) {
        "command" ->
            McpTransport.Program(
                data.text("command", MAX_COMMAND_LENGTH),
                data.array("args").mapIndexed { index, value ->
                    readText(value, data.at("args[$index]"), MAX_ARGUMENT_LENGTH)
                },
                readValues(data.fields("env")),
                secrets("secretEnv", MAX_MCP_SECRET_VARIABLES),
                data.optional("startWithSession", ::readBoolean),
            )
        "http" ->
            McpTransport.Remote(
                data.text("url", MAX_ADDRESS_LENGTH),
                readValues(data.fields("headers")),
                data.string("auth") == "oauth",
                data.optional("clientId") { value, path ->
                    readText(value, path, MAX_CLIENT_ID_BYTES)
                },
                data.optional("clientSecretSet", ::readBoolean),
                secrets("secretHeaders", MAX_MCP_SECRET_HEADERS),
            )
        else -> invalid(data.at("kind"), "unknown kind")
    }
}

private fun readValues(values: Fields) =
    values.json.mapValues { (key, value: JsonElement) -> readString(value, values.at(key)) }

private fun readOffer(data: Fields) =
    McpOffer(data.text("name", 32), readTransport(data.fields("transport")))

private fun readFound(data: Fields): McpFound {
    val agent = data.id("agent")
    val file = data.text("file", MAX_FILE_LENGTH)
    return data
        .optional("reason") { value, path -> readText(value, path, MAX_REASON_LENGTH) }
        ?.let { McpFound.Unreadable(agent, file, it) }
        ?: McpFound.Server(agent, file, data.id("id"), readOffer(data))
}

private fun readImported(data: Fields) =
    McpImported(
        data.id("id"),
        data.optional("server") { value, path ->
            readMcpServer(Fields(readObject(value, path), path))
        },
        data.optional("error", ::readString),
    )

private fun readRepositoryFile(data: Fields) =
    McpRepositoryFile(
        data.text("file", MAX_FILE_LENGTH),
        if ("servers" in data.json) data.list("servers", read = ::readOffer) else null,
        data.optional("reason") { value, path -> readText(value, path, MAX_REASON_LENGTH) },
    )

private fun readSignInPage(data: Fields) =
    McpSignInPage(
        data.text("authorizationUrl", MAX_SIGN_IN_PAGE_LENGTH),
        data.text("issuer", MAX_ADDRESS_LENGTH),
        data.text("tokenEndpoint", MAX_ADDRESS_LENGTH),
        data.boolean("confirmClientSecret"),
        data.optional("issuerExpected", ::readBoolean) == true,
    )
