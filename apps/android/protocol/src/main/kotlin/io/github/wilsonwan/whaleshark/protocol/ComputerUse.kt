package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val COMPUTER_USE = "computer-use"

data class ResourceShare(val processor: Long?, val bytes: Long?)

data class ComputerUse(
    val processor: Long?,
    val memory: Long?,
    val disk: Long?,
    val lowDisk: Boolean,
    val lowMemory: Boolean,
    val sessions: List<Pair<String, ResourceShare>>,
    val other: ResourceShare,
)

private fun Fields.percent(key: String) =
    optional(key, ::readCount)?.also { if (it > 100) invalid(at(key), "expected a percentage") }

private fun Fields.share() = ResourceShare(percent("processor"), optional("bytes", ::readCount))

internal fun readComputerUse(f: Fields): ComputerUse {
    val sessions = f.array("sessions")
    if (sessions.size > 8) invalid(f.at("sessions"), "expected up to eight sessions")
    return ComputerUse(
        f.percent("processor"),
        f.percent("memory"),
        f.percent("disk"),
        f.boolean("lowDisk"),
        f.boolean("lowMemory"),
        sessions.mapIndexed { index, value ->
            val path = f.at("sessions") + "[$index]"
            val row = Fields(readObject(value, path), path)
            row.string("session") to row.share()
        },
        f.fields("other").share(),
    )
}

fun computerUse() = SessionCall(SessionMethods.computerUse, JsonObject(emptyMap()))

const val COMPUTER_PROCESSES = "computer-processes"

data class ComputerProcess(
    val id: String,
    val parent: String?,
    val pid: Long,
    val name: String,
    val kind: String,
    val session: String?,
    val processor: Long?,
    val cpuMs: Long?,
    val bytes: Long?,
    val readBytes: Long?,
    val writtenBytes: Long?,
    val stopToken: String?,
)

data class ComputerProcesses(
    val sampledAt: Long,
    val speedLimit: Long?,
    val processes: List<ComputerProcess>,
)

internal fun readComputerProcesses(f: Fields) =
    ComputerProcesses(
        f.count("sampledAt"),
        f.optional("speedLimit", ::readCount),
        f.list("processes") { row ->
            ComputerProcess(
                row.string("id"),
                row.optional("parent", ::readString),
                row.count("pid").also { if (it == 0L) invalid(row.at("pid"), "expected a PID") },
                row.text("name", 80),
                row.one("kind", "server", "agent", "terminal", "child", "monitor"),
                row.optional("session", ::readString),
                row.optional("processor", ::readCount),
                row.optional("cpuMs", ::readCount),
                row.optional("bytes", ::readCount),
                row.optional("readBytes", ::readCount),
                row.optional("writtenBytes", ::readCount),
                row.optional("stopToken", ::readString),
            )
        },
    )

fun computerProcesses() = SessionCall(SessionMethods.computerProcesses, JsonObject(emptyMap()))

fun stopProcess(session: String, stopToken: String, action: String) =
    SessionCall(
        SessionMethods.stopProcess,
        buildJsonObject {
            require(action == "interrupt" || action == "force")
            put("session", entityId(session))
            put("stopToken", entityId(stopToken))
            put("action", action)
        },
    )
