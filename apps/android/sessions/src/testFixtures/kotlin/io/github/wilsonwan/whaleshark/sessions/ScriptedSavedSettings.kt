package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** The settings a server keeps for the person's devices. It takes everything it is given. */
class ScriptedSavedSettings {
    private val kept = linkedMapOf<String, JsonObject>()

    /** The names it has no room for. */
    var full = emptySet<String>()

    operator fun get(name: String): JsonElement? = kept[name]?.get("value")

    fun keep(name: String, value: JsonElement, at: Long, count: Long = 0, by: String = "other") {
        kept[name] = buildJsonObject {
            put("name", name)
            put("value", value)
            putJsonObject("stamp") {
                put("at", at)
                put("count", count)
                put("by", by)
            }
        }
    }

    fun keep(setting: JsonObject) {
        kept[setting.getValue("name").jsonPrimitive.content] = setting
    }

    internal fun all(names: Set<String> = kept.keys) = buildJsonObject {
        put("settings", JsonArray(names.map(kept::getValue)))
    }

    fun changed(vararg names: String) = Event(SavedSettings.CHANGED, all(names.toSet()))

    internal fun put(params: JsonObject): JsonObject {
        val given = params.getValue("settings").jsonArray.map { it.jsonObject }
        val (refused, taken) = given.partition { it["name"]?.jsonPrimitive?.contentOrNull in full }
        taken.forEach(::keep)
        return buildJsonObject {
            put(
                "refused",
                JsonArray(
                    refused.map {
                        JsonObject(
                            mapOf("name" to it.getValue("name"), "reason" to JsonPrimitive("full"))
                        )
                    }
                ),
            )
        }
    }
}
