package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.BUILDS
import io.github.wilsonwan.whaleshark.protocol.BUILD_FILES
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put

/** The builds of a server that has them once [offer] is called. */
class ScriptedBuilds(private val machine: FakeMachine) {
    private val files = mutableMapOf<String, ByteArray>()

    /** Each build that was opened, with the device that the app chose. */
    val opened = mutableListOf<Pair<String, String?>>()

    /** The offset and the length of each part that was read. */
    val read = mutableListOf<Pair<Int, Int>>()

    /** Whether the bytes stay away while the replies come. */
    var silent = false

    fun offer(builds: Map<String, ByteArray>) {
        machine.features = machine.features + BUILDS + BUILD_FILES
        files += builds
        machine.answers("devices.openBuild") { params ->
            val device = params["device"]?.jsonPrimitive?.contentOrNull
            opened += params.text("build") to device
            buildJsonObject { put("device", device ?: "emulator-5554") }
        }
        machine.sends("builds.read", ::part)
    }

    /** The build is not kept any more. */
    fun drop(build: String) {
        files.remove(build)
    }

    private suspend fun part(params: JsonObject): ReplyError? {
        val file =
            files[params.text("build")]
                ?: return ReplyError("not_found", "This build is not kept any more.")
        val offset = params.getValue("offset").jsonPrimitive.int
        val length = params.getValue("length").jsonPrimitive.int
        read += offset to length
        val end = minOf(offset + length, file.size)
        if (!silent)
            machine.deliver(
                params.getValue("transfer").jsonPrimitive.long,
                file.copyOfRange(offset, end),
            )
        return null
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content
}
