package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.protocol.MAX_MCP_ARGUMENTS
import io.github.wilsonwan.whaleshark.protocol.MAX_MCP_HEADERS
import io.github.wilsonwan.whaleshark.protocol.MAX_MCP_SECRET_HEADERS
import io.github.wilsonwan.whaleshark.protocol.MAX_MCP_SECRET_VARIABLES
import io.github.wilsonwan.whaleshark.protocol.MAX_MCP_VARIABLES
import io.github.wilsonwan.whaleshark.protocol.McpDefinition
import io.github.wilsonwan.whaleshark.protocol.McpKey
import io.github.wilsonwan.whaleshark.protocol.McpOffer
import io.github.wilsonwan.whaleshark.protocol.McpSecret
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpTransport
import io.github.wilsonwan.whaleshark.protocol.validEnvName
import io.github.wilsonwan.whaleshark.protocol.validHeaderName
import io.github.wilsonwan.whaleshark.protocol.validMcpAddress
import io.github.wilsonwan.whaleshark.protocol.validMcpArgument
import io.github.wilsonwan.whaleshark.protocol.validMcpClientId
import io.github.wilsonwan.whaleshark.protocol.validMcpCommand
import io.github.wilsonwan.whaleshark.protocol.validMcpName
import io.github.wilsonwan.whaleshark.protocol.validPlainValue
import io.github.wilsonwan.whaleshark.protocol.validSecretValue
import java.net.URLEncoder

private const val AUTHORIZATION = "Authorization"
private const val SHORTEST_KEY = 4

enum class McpAccess {
    SIGN_IN,
    KEY,
    OPEN,
}

/** A variable or a header. A [secret] one has no [value] here: its key is entered on its own. */
data class McpField(val name: String = "", val value: String = "", val secret: Boolean = false)

enum class McpInput {
    NAME,
    ADDRESS,
    COMMAND,
    ARGUMENTS,
    CLIENT_ID,
    FIELDS,
}

/** What is wrong in a [McpDraft], in words for the person. [fields] is by index. */
data class McpProblems(
    val inputs: Map<McpInput, String> = emptyMap(),
    val fields: Map<Int, String> = emptyMap(),
) {
    val none
        get() = inputs.isEmpty() && fields.isEmpty()
}

/** What a person types to add or edit a server. [arguments] has one on each line. */
data class McpDraft(
    val name: String = "",
    val program: Boolean = false,
    val address: String = "",
    val command: String = "",
    val arguments: String = "",
    val access: McpAccess = McpAccess.SIGN_IN,
    val clientId: String = "",
    val fields: List<McpField> = emptyList(),
    val enabled: Boolean = true,
    val startWithSession: Boolean? = null,
) {
    private val asked
        get() = fields.filter { it.name.isNotBlank() || it.value.isNotEmpty() }

    private fun transport(): McpTransport {
        val plain = asked.filter { !it.secret }.associate { it.name.trim() to it.value }
        val secret = asked.filter { it.secret }.map { McpSecret(it.name.trim(), false) }
        if (program)
            return McpTransport.Program(
                command.trim(),
                argumentLines(),
                plain,
                secret,
                startWithSession,
            )
        val key =
            McpSecret(AUTHORIZATION, false).takeIf { access == McpAccess.KEY && secret.isEmpty() }
        return McpTransport.Remote(
            address.trim(),
            plain,
            access == McpAccess.SIGN_IN && canSignIn(address.trim()),
            clientId.trim().takeIf { it.isNotEmpty() && access == McpAccess.SIGN_IN },
            null,
            listOfNotNull(key) + secret,
        )
    }

    private fun argumentLines() = arguments.split('\n').filter { it.isNotBlank() }

    fun definition() = McpDefinition(name.trim(), enabled, transport())

    /** [old] is the server that is edited, and [others] the names that are taken. */
    fun problems(old: McpServer? = null, others: Set<String> = emptySet()): McpProblems {
        val inputs = mutableMapOf<McpInput, String>()
        if (!validMcpName(name.trim()))
            inputs[McpInput.NAME] =
                "Use 1 to 32 lower-case letters, digits, - or _, starting with a letter. The name whaleshark is taken."
        else if (name.trim() in others) inputs[McpInput.NAME] = "Another server has this name."
        if (program) {
            if (!validMcpCommand(command.trim()))
                inputs[McpInput.COMMAND] = "Use a program's name, or its full path from /."
            if (argumentLines().size > MAX_MCP_ARGUMENTS)
                inputs[McpInput.ARGUMENTS] = "Use at most $MAX_MCP_ARGUMENTS arguments."
            else if (!argumentLines().all(::validMcpArgument))
                inputs[McpInput.ARGUMENTS] =
                    "An argument is too long or has signs that do not work."
        } else {
            if (!validMcpAddress(address.trim()))
                inputs[McpInput.ADDRESS] = "Use an address that starts with https://."
            else if (old != null && movesKeys(old.transport))
                inputs[McpInput.ADDRESS] =
                    "Remove its saved keys first. They belong to the address it has now."
            if (access == McpAccess.SIGN_IN && clientId.isNotBlank())
                if (!validMcpClientId(clientId.trim()))
                    inputs[McpInput.CLIENT_ID] = "This is too long or has signs that do not work."
        }
        val plain = asked.count { !it.secret }
        val secret = asked.size - plain
        if (program && (plain > MAX_MCP_VARIABLES || secret > MAX_MCP_SECRET_VARIABLES))
            inputs[McpInput.FIELDS] =
                "Use at most $MAX_MCP_VARIABLES variables and $MAX_MCP_SECRET_VARIABLES keys."
        if (!program && (plain > MAX_MCP_HEADERS || secret > MAX_MCP_SECRET_HEADERS))
            inputs[McpInput.FIELDS] =
                "Use at most $MAX_MCP_HEADERS headers and $MAX_MCP_SECRET_HEADERS keys."
        return McpProblems(inputs, fieldProblems())
    }

    private fun fieldProblems(): Map<Int, String> {
        val names = asked.map { it.key() }
        return buildMap {
            fields.forEachIndexed { index, field ->
                if (field !in asked) return@forEachIndexed
                val problem =
                    when {
                        program && !validEnvName(field.name.trim()) ->
                            "Use letters, digits and _, and start with a letter or _."
                        !program && !validHeaderName(field.name.trim()) ->
                            "Use letters, digits and -."
                        names.count { it == field.key() } > 1 -> "This name is there twice."
                        !program && field.key() == AUTHORIZATION.lowercase() && !field.secret ->
                            "Authorization holds a key. Turn on Keep secret."
                        !program &&
                            field.key() == AUTHORIZATION.lowercase() &&
                            access == McpAccess.SIGN_IN ->
                            "A server with a sign-in cannot have this key too."
                        !field.secret && !validPlainValue(field.value) ->
                            "This is too long or has signs that do not work."
                        else -> null
                    }
                if (problem != null) put(index, problem)
            }
        }
    }

    private fun McpField.key() = name.trim().let { if (program) it else it.lowercase() }

    /** The computer keeps a saved key for the origin it was entered for. */
    private fun movesKeys(old: McpTransport): Boolean {
        if (old !is McpTransport.Remote || origin(old.url) == origin(address.trim())) return false
        val still = transport().secrets.map { it.name.lowercase() }
        return old.secretHeaders.any { it.set && it.name.lowercase() in still }
    }

    /** With a sign-in or without any key, the usual key is not asked for any more. */
    fun entering(access: McpAccess) =
        copy(
            access = access,
            fields =
                if (access == McpAccess.KEY) fields
                else fields.filterNot { it.secret && it.key() == AUTHORIZATION.lowercase() },
        )
}

private val origins =
    Regex(
        "(https?)://(\\[[^]]*]|[^/?#:]+)(?::([0-9]*))?([^?#]*)([?][^#]*)?(#.*)?",
        RegexOption.IGNORE_CASE,
    )

private fun origin(address: String): Triple<String, String, String>? {
    val (scheme, host, port) = origins.matchEntire(address)?.destructured ?: return null
    val usual = if (scheme.equals("https", true)) "443" else "80"
    return Triple(scheme.lowercase(), host.lowercase(), port.ifEmpty { usual })
}

private val pathEscapes = Regex("[^\\x21-\\x7E]+|[\"<>^`{}]")
private val queryEscapes = Regex("[^\\x21-\\x7E]+|[\"'<>]")
private val fragmentEscapes = Regex("[^\\x21-\\x7E]+|[\"<>`]")

private fun Regex.escapePart(part: String) = replace(part) { URLEncoder.encode(it.value, "UTF-8") }

internal fun McpTransport.sameSettings(other: McpTransport): Boolean {
    if (this == other) return true
    if (this is McpTransport.Program && other is McpTransport.Program)
        return copy(startWithSession = startWithSession ?: false) ==
            other.copy(startWithSession = other.startWithSession ?: false)
    if (this !is McpTransport.Remote || other !is McpTransport.Remote) return false
    if (copy(url = other.url) != other) return false
    fun target(address: String): String {
        val (_, _, _, path, query, fragment) =
            origins.matchEntire(address)?.destructured ?: return address
        return pathEscapes.escapePart(path.ifEmpty { "/" }) +
            queryEscapes.escapePart(query) +
            fragmentEscapes.escapePart(fragment)
    }
    val base = origin(url) ?: return false
    return base == origin(other.url) && target(url) == target(other.url)
}

/** A sign-in never goes over plain HTTP, not even to the computer itself. */
fun canSignIn(address: String) = address.startsWith("https:", ignoreCase = true)

/** The host of a web address, for one short line. */
fun mcpHost(address: String) =
    origins.matchEntire(address)?.destructured?.let { (_, host, port) ->
        if (port.isEmpty()) host else "$host:$port"
    } ?: address

private fun fields(plain: Map<String, String>, secrets: List<McpSecret>) =
    plain.map { (name, value) -> McpField(name, value) } +
        secrets.map { McpField(it.name, secret = true) }

private fun draft(name: String, transport: McpTransport, enabled: Boolean) =
    when (transport) {
        is McpTransport.Program ->
            McpDraft(
                name,
                program = true,
                command = transport.command,
                arguments = transport.args.joinToString("\n"),
                fields = fields(transport.env, transport.secretEnv),
                enabled = enabled,
                startWithSession = transport.startWithSession,
            )
        is McpTransport.Remote ->
            McpDraft(
                name,
                address = transport.url,
                access =
                    when {
                        transport.signIn -> McpAccess.SIGN_IN
                        transport.secretHeaders.isNotEmpty() -> McpAccess.KEY
                        else -> McpAccess.OPEN
                    },
                clientId = transport.clientId.orEmpty(),
                fields = fields(transport.headers, transport.secretHeaders),
                enabled = enabled,
            )
    }

fun McpServer.draft() = draft(name, transport, enabled)

/**
 * A copy of what a project's file describes. Its plain values become keys to enter, because a file
 * may hold a password as a plain value.
 */
fun McpOffer.draft(): McpDraft {
    val copy = draft(name, transport, enabled = true)
    return copy.copy(
        access =
            if (copy.access == McpAccess.OPEN && copy.fields.isNotEmpty()) McpAccess.KEY
            else copy.access,
        fields = copy.fields.map { McpField(it.name, secret = true) },
    )
}

/** What is wrong with a [value] for [key], or null when the computer can use it. */
fun keyProblem(key: McpKey, value: String): String? =
    when {
        value.isEmpty() -> null
        !validSecretValue(value) -> "Use one line of at most 16 KiB."
        key.required && value.codePointCount(0, value.length) < SHORTEST_KEY ->
            "Use at least four characters. Whaleshark cannot keep a shorter key from agents."
        key is McpKey.Header && (value.any { it !in ' '..'~' } || value != value.trim()) ->
            "Use plain letters, digits and signs, without spaces around them."
        else -> null
    }
