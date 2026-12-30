package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Says that the server lists the ports of a session's programs. */
const val SESSION_PORTS = "session-ports"
const val SESSION_SERVERS = "session-servers"

/**
 * A port on the server's computer, and a name for the program that listens on it. [background] is
 * the entry of the session's background that the program belongs to, where the server is sure.
 */
data class SessionPort(
    val port: Int,
    val program: String?,
    val background: String? = null,
    val source: String? = null,
    val terminal: String? = null,
    val stopToken: String? = null,
)

private fun readPort(fields: Fields): SessionPort {
    val port = fields.count("port")
    if (port !in 1..65535) invalid(fields.at("port"), "expected a port")
    return SessionPort(
        port.toInt(),
        fields.optional("program") { value, path ->
            readText(value, path, ProtocolLimits.MAX_PORT_PROGRAM_LENGTH)
        },
        fields.optional("background") { value, path ->
            readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)
        },
        fields.optional("source") { _, _ -> fields.one("source", "terminal", "agent") },
        fields.optional("terminal") { _, _ -> fields.terminalId("terminal") },
        fields.optional("stopToken") { value, path ->
            readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)
        },
    )
}

/** The ports of the session's programs and of programs in its folder, by number. */
fun listPorts(session: String) =
    SessionCall(
        SessionMethods.listPorts,
        buildJsonObject { put("session", entityId(session)) },
    )

fun stopPort(session: String, stopToken: String) =
    SessionCall(
        SessionMethods.stopPort,
        buildJsonObject {
            put("session", entityId(session))
            put("stopToken", entityId(stopToken))
        },
    )

internal fun readPorts(fields: Fields): List<SessionPort> =
    fields.list("ports", max = ProtocolLimits.MAX_SESSION_PORTS, read = ::readPort)
