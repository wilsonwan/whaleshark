package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject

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
