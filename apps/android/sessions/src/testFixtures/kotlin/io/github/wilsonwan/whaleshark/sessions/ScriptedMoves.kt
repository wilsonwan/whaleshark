package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.EntityKey
import kotlinx.serialization.json.*

class ScriptedMoves(private val missions: ScriptedMissions) {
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
        val project = entries[EntityKey("mission", mission)]?.get("data")?.jsonObject ?: return null
        if (project["archivedAt"]?.jsonPrimitive?.longOrNull != null)
            throw ScriptedLibrary.Refused("session_archived", "The project is archived.")
        return if (method == "missions.addSession") add(mission, project, params, entries)
        else takeOut(mission, params.getValue("thread").jsonPrimitive.content, entries)
    }

    private fun add(
        mission: String,
        project: JsonObject,
        params: JsonObject,
        entries: Map<EntityKey, JsonObject>,
    ): Pair<JsonObject, List<JsonObject>>? {
        val session = params.getValue("session").jsonPrimitive.content
        val entity = entries[EntityKey("session", session)] ?: return null
        val data = entity.getValue("data").jsonObject
        refusal?.let { (code, message) -> throw ScriptedLibrary.Refused(code, message) }
        val owner = data["mission"] as? JsonObject
        if (owner != null) {
            val part = owner["part"]?.jsonPrimitive?.contentOrNull
            if (owner["id"] != JsonPrimitive(mission) || part == null)
                throw ScriptedLibrary.Refused("not_allowed", "The session belongs to a project.")
            return buildJsonObject { put("thread", part) } to emptyList()
        }
        if (project["pausedAt"]?.jsonPrimitive?.longOrNull != null)
            throw ScriptedLibrary.Refused("project_paused", "The project is paused.")
        if (session in tooHigh && params["lowerMode"] != JsonPrimitive(true))
            throw ScriptedLibrary.Refused(
                "mode_too_high",
                "The session may do more than the project allows.",
            )
        tooHigh -= session
        val thread = ScriptedMissions.id("of-$session")
        val answer = buildJsonObject { put("thread", thread) }
        val title = data.getValue("title").jsonPrimitive.content
        val belongs = buildJsonObject {
            put("id", mission)
            put("part", thread)
        }
        return answer to
            listOf(
                entity.with("data", data.with("mission", belongs)),
                ScriptedMissions.thread(
                    "of-$session",
                    title,
                    "idle",
                    session,
                    mission,
                    origin = "moved",
                ),
                missions.movedIn(mission, thread, title, session),
            )
    }

    private fun takeOut(
        mission: String,
        thread: String,
        entries: Map<EntityKey, JsonObject>,
    ): Pair<JsonObject, List<JsonObject>>? {
        val listed = entries[EntityKey("mission-thread", thread)] ?: return null
        val current = listed.getValue("data").jsonObject
        if (current["mission"] != JsonPrimitive(mission)) return null
        if (current["removed"] == JsonPrimitive(true)) return JsonObject(emptyMap()) to emptyList()
        if (current["origin"] != JsonPrimitive("moved"))
            throw ScriptedLibrary.Refused(
                "not_allowed",
                "It began in this project and stays in it.",
            )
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
        return JsonObject(emptyMap()) to
            left + listed.with("data", removed) + missions.takenOut(mission, thread)
    }

    private fun JsonObject.with(key: String, value: JsonElement) = JsonObject(this + (key to value))
}
