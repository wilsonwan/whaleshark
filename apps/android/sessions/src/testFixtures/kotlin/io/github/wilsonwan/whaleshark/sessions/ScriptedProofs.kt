package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.PROOFS
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long

/** The proofs of a server that has them once [offer] is called. */
class ScriptedProofs(private val machine: FakeMachine) {
    private val videos = mutableMapOf<String, ByteArray>()

    /** The offset and the length of each part that was read. */
    val read = mutableListOf<Pair<Int, Int>>()

    /** Takes the [videos] by the item that shows each. */
    fun offer(videos: Map<String, ByteArray> = emptyMap()) {
        machine.features = machine.features + PROOFS
        this.videos += videos
        machine.sends("proofs.video", ::part)
    }

    private suspend fun part(params: JsonObject): ReplyError? {
        val file =
            videos[params.getValue("item").jsonPrimitive.content]
                ?: return ReplyError("not_found", "This proof is not kept any more.")
        val offset = params.getValue("offset").jsonPrimitive.int
        val length = params.getValue("length").jsonPrimitive.int
        read += offset to length
        machine.deliver(
            params.getValue("transfer").jsonPrimitive.long,
            file.copyOfRange(offset, minOf(offset + length, file.size)),
        )
        return null
    }
}
