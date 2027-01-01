package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.TERMINAL_READ
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** The terminals of a server that has them once [offer] is called. */
class ScriptedTerminals(private val machine: FakeMachine) {
    private val rows = linkedMapOf<String, JsonObject>()
    private var made = 0

    /** The transfer of each terminal that is attached. */
    val attached = mutableMapOf<String, Long>()

    /** The size of the snapshot that the next attach announces. */
    var snapshot = 0

    /** Lets the terminals be read as text, which then is [lines]. */
    fun givesText(lines: List<String>, cut: Boolean = false) {
        machine.features = machine.features + TERMINAL_READ
        machine.answers("terminals.read") {
            buildJsonObject {
                put("lines", JsonArray(lines.map(::JsonPrimitive)))
                put("cut", cut)
            }
        }
    }

    fun offer() {
        machine.answers("terminals.list") {
            buildJsonObject { put("terminals", JsonArray(rows.values.toList())) }
        }
        machine.answers("terminals.create") { params ->
            val id = "t${++made}"
            add(id, "Terminal $made")
            params["command"]?.let { change(id, "command" to it) }
            take(id, params)
        }
        machine.answers("terminals.attach") { params ->
            val id = params.text("terminal")
            attached[id] = params.getValue("transfer").jsonPrimitive.long
            buildJsonObject {
                put("terminal", rows.getValue(id))
                put("offset", 0)
                put("snapshotBytes", snapshot)
            }
        }
        machine.answers("terminals.detach") { params ->
            attached.values.remove(params.getValue("transfer").jsonPrimitive.long)
            JsonObject(emptyMap())
        }
        machine.answers("terminals.input") { JsonObject(emptyMap()) }
        machine.answers("terminals.resize") { params -> take(params.text("terminal"), params) }
        machine.answers("terminals.close") { params ->
            rows.remove(params.text("terminal"))
            JsonObject(emptyMap())
        }
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    private fun take(id: String, size: JsonObject): JsonObject {
        change(id, "cols" to size.getValue("cols"), "rows" to size.getValue("rows"))
        return buildJsonObject { put("terminal", rows.getValue(id)) }
    }

    private fun change(id: String, vararg values: Pair<String, JsonElement>) {
        rows[id] = JsonObject(rows.getValue(id) + values)
    }

    fun add(
        id: String,
        name: String,
        title: String? = null,
        byAgent: Boolean = false,
        session: String = "s1",
        foreground: String? = null,
        shellWarning: String? = null,
    ) {
        rows[id] = buildJsonObject {
            put("id", id)
            putJsonObject("target") { put("session", session) }
            put("name", name)
            put("title", title)
            if (foreground != null) put("foreground", foreground)
            if (shellWarning != null) put("shellWarning", shellWarning)
            put("folder", "/work/app")
            put("startedBy", if (byAgent) "agent" else "user")
            put("cols", 80)
            put("rows", 24)
            put("state", "running")
            put("offset", 0)
            put("agentInputAt", JsonNull)
            put("createdAt", 1)
        }
    }

    /** Gives terminal [id] another size, as another device does. */
    suspend fun resized(id: String, cols: Int, rows: Int) {
        change(id, "cols" to JsonPrimitive(cols), "rows" to JsonPrimitive(rows))
        tell(id)
    }

    /** Lets terminal [id] run the saved [command]. */
    fun runs(id: String, command: JsonObject) = change(id, "command" to command)

    suspend fun foreground(id: String, name: String?) {
        if (name == null) rows[id] = JsonObject(rows.getValue(id) - "foreground")
        else change(id, "foreground" to JsonPrimitive(name))
        tell(id)
    }

    suspend fun exited(id: String, code: Int, command: JsonObject? = null) {
        if (command != null) change(id, "command" to command)
        change(
            id,
            "state" to JsonPrimitive("exited"),
            "exit" to
                buildJsonObject {
                    put("code", code)
                    put("signal", JsonNull)
                },
        )
        tell(id)
    }

    suspend fun removed(id: String) {
        rows.remove(id)
        machine.emit(Event("terminals.removed", buildJsonObject { put("terminal", id) }))
    }

    private suspend fun tell(id: String) =
        machine.emit(
            Event("terminals.changed", buildJsonObject { put("terminal", rows.getValue(id)) })
        )
}
