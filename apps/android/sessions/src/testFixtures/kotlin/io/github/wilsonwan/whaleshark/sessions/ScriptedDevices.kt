package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.DEVICES
import io.github.wilsonwan.whaleshark.protocol.DEVICE_INPUT
import io.github.wilsonwan.whaleshark.protocol.DEVICE_USE
import io.github.wilsonwan.whaleshark.protocol.Event
import java.nio.ByteBuffer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put

/** The devices of a server that has them once [offer] is called. */
class ScriptedDevices(private val machine: FakeMachine) {
    private val rows = linkedMapOf<String, JsonObject>()
    private var time = 0

    /** The quality of each transfer that is attached. */
    val attached = linkedMapOf<Long, String>()
    var watched = false
        private set

    /** Without [control] the server is one that only shows its devices. */
    fun offer(control: Boolean = true) {
        machine.features = machine.features + DEVICES
        if (control) machine.features = machine.features + DEVICE_INPUT + DEVICE_USE
        machine.answers("devices.giveBack") { JsonObject(emptyMap()) }
        machine.answers("devices.list") { params ->
            watched = "watch" in params
            list()
        }
        machine.answers("devices.unwatch") {
            watched = false
            JsonObject(emptyMap())
        }
        machine.answers("devices.attach") { params ->
            attached[params.transfer()] = params.getValue("quality").jsonPrimitive.content
            JsonObject(emptyMap())
        }
        machine.answers("devices.detach") { params ->
            attached.remove(params.transfer())
            JsonObject(emptyMap())
        }
    }

    private fun JsonObject.transfer() = getValue("transfer").jsonPrimitive.long

    private fun list() = buildJsonObject {
        put("tools", "ready")
        put("devices", JsonArray(rows.values.toList()))
    }

    fun add(
        id: String,
        name: String,
        state: String = "ready",
        mark: String? = null,
        kind: String = "emulator",
    ) {
        rows[id] = buildJsonObject {
            put("id", id)
            put("name", name)
            put("kind", kind)
            put("platform", "android")
            put("version", "17")
            put("state", state)
            if (mark != null) put("mark", mark)
        }
    }

    /** A real phone, whose screen is off when it is [asleep]. */
    fun addPhone(
        id: String,
        name: String,
        state: String = "ready",
        connection: String = "wifi",
        asleep: Boolean = false,
    ) {
        add(id, name, state)
        rows[id] =
            JsonObject(
                rows.getValue(id) +
                    ("kind" to JsonPrimitive("phone")) +
                    ("connection" to JsonPrimitive(connection)) +
                    (if (asleep) mapOf("isAsleep" to JsonPrimitive(true)) else emptyMap())
            )
    }

    suspend fun becomes(id: String, state: String) {
        rows[id] = JsonObject(rows.getValue(id) + ("state" to JsonPrimitive(state)))
        tell()
    }

    /** Says how far the [build] is that a person opened on the device [id]. */
    suspend fun has(id: String, state: String, build: JsonObject) {
        val row = rows.getValue(id) + ("state" to JsonPrimitive(state)) + ("build" to build)
        rows[id] = JsonObject(row)
        tell()
    }

    /** Says which agent uses the device [id], or with null that none does. */
    suspend fun used(id: String, use: JsonObject?) {
        val row = rows.getValue(id) - "use"
        rows[id] = JsonObject(if (use == null) row else row + ("use" to use))
        tell()
    }

    suspend fun removed(id: String) {
        rows.remove(id)
        tell()
    }

    private suspend fun tell() {
        if (watched) machine.emit(Event("devices.changed", list()))
    }

    suspend fun ended(transfer: Long, reason: String) {
        attached.remove(transfer)
        machine.emit(
            Event(
                "devices.ended",
                buildJsonObject {
                    put("transfer", transfer)
                    put("reason", reason)
                },
            )
        )
    }

    suspend fun size(transfer: Long, width: Int, height: Int) =
        machine.deliver(
            transfer,
            ByteBuffer.allocate(5)
                .put(1)
                .putShort(width.toShort())
                .putShort(height.toShort())
                .array(),
        )

    suspend fun picture(
        transfer: Long,
        bytes: ByteArray,
        full: Boolean = false,
        file: Boolean = false,
    ) =
        machine.deliver(
            transfer,
            ByteBuffer.allocate(10 + bytes.size)
                .put(2)
                .put(((if (full) 1 else 0) + (if (file) 2 else 0)).toByte())
                .putInt(++time)
                .putInt(bytes.size)
                .put(bytes)
                .array(),
        )
}
