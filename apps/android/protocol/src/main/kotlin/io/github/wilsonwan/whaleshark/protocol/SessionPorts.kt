package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Says that the server lists the ports of a session's programs. */
const val SESSION_PORTS = "session-ports"

/** A port on the server's computer, and a name for the program that listens on it. */
data class SessionPort(val port: Int, val program: String?)

private fun readPort(fields: Fields): SessionPort {
    val port = fields.count("port")
    if (port !in 1..65535) invalid(fields.at("port"), "expected a port")
    return SessionPort(
        port.toInt(),
        fields.optional("program") { value, path ->
            readText(value, path, ProtocolLimits.MAX_PORT_PROGRAM_LENGTH)
        },
    )
}

/** The ports on which programs listen that work in the session's folder, by number. */
fun listPorts(session: String) =
    SessionCall(
        SessionMethods.listPorts,
        buildJsonObject { put("session", entityId(session)) },
    )

internal fun readPorts(fields: Fields): List<SessionPort> =
    fields.list("ports", max = ProtocolLimits.MAX_SESSION_PORTS, read = ::readPort)
