package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.EntityKey
import kotlinx.serialization.json.*

/** The sessions that a fake server takes into its missions and lets out again. */
class ScriptedMoves {
    /** The sessions that may do more than a mission allows. */
    val tooHigh = mutableSetOf<String>()

    /** Why no session moves in now, as a code and its sentence. */
    var refusal: Pair<String, String>? = null

    /** What a call answers, with the entities it changes. Null for something that is not there. */
    internal fun respond(
        method: String,
        params: JsonObject,
        entries: Map<EntityKey, JsonObject>,
    ): Pair<JsonObject, List<JsonObject>>? {
        val mission = params.getValue("id").jsonPrimitive.content
        if (EntityKey("mission", mission) !in entries) return null
        return if (method == "missions.addSession") add(mission, params, entries)
        else takeOut(mission, params.getValue("thread").jsonPrimitive.content, entries)
    }

    private fun add(
        mission: String,
        params: JsonObject,
        entries: Map<EntityKey, JsonObject>,
    ): Pair<JsonObject, List<JsonObject>>? {
        val session = params.getValue("session").jsonPrimitive.content
        val entity = entries[EntityKey("session", session)] ?: return null
        val data = entity.getValue("data").jsonObject
        refusal?.let { (code, message) -> throw ScriptedLibrary.Refused(code, message) }
        val thread = ScriptedMissions.id("of-$session")
        val answer = buildJsonObject { put("thread", thread) }
        if ("mission" in data) return answer to emptyList()
        if (session in tooHigh && params["lowerMode"] != JsonPrimitive(true))
            throw ScriptedLibrary.Refused(
                "mode_too_high",
                "The session may do more than the project allows.",
            )
        tooHigh -= session
        val belongs = buildJsonObject {
            put("id", mission)
            put("part", thread)
        }
        return answer to
            listOf(
                entity.with("data", data.with("mission", belongs)),
                ScriptedMissions.thread(
                    "of-$session",
                    data.getValue("title").jsonPrimitive.content,
                    "idle",
                    session,
                    mission,
                    origin = "moved",
                ),
            )
    }

    private fun takeOut(
        mission: String,
        thread: String,
        entries: Map<EntityKey, JsonObject>,
    ): Pair<JsonObject, List<JsonObject>>? {
        val listed = entries[EntityKey("mission-thread", thread)] ?: return null
        val left =
            entries.values.mapNotNull { entity ->
                val data = entity["data"]?.jsonObject ?: return@mapNotNull null
                val of = data["mission"] as? JsonObject ?: return@mapNotNull null
                if (of["id"] != JsonPrimitive(mission) || of["part"] != JsonPrimitive(thread)) null
                else entity.with("data", JsonObject(data - "mission"))
            }
        val removed = buildJsonObject {
            put("mission", mission)
            put("removed", true)
        }
        return JsonObject(emptyMap()) to left + listed.with("data", removed)
    }

    private fun JsonObject.with(key: String, value: JsonElement) = JsonObject(this + (key to value))
}
