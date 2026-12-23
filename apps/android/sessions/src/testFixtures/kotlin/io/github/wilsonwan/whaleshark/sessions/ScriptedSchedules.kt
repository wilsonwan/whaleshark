package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.*

/** The automations of a fake server. Ids are padded to the length the protocol asks for. */
class ScriptedSchedules {
    private val details = linkedMapOf<String, JsonObject>()
    private val history = mutableMapOf<String, List<JsonObject>>()
    private val lastRuns = mutableMapOf<String, JsonObject>()
    private var clock = 10L
    private var manual = 0
    private var made = 0

    companion object {
        fun id(name: String) = name.padEnd(22, '_')

        fun run(
            id: String,
            outcome: String,
            startedAt: Long,
            reason: String? = null,
            session: String? = null,
            manual: Boolean = false,
            output: String? = null,
        ) = buildJsonObject {
            put("id", id(id))
            put("dueAt", startedAt)
            put("startedAt", startedAt)
            put("endedAt", startedAt + 1)
            put("outcome", outcome)
            put("session", session)
            put("reason", reason)
            put("manual", manual)
            if (output != null) {
                put("output", output)
                put("outputCut", false)
            }
        }

        val weekdays = buildJsonObject {
            put("kind", "daily")
            putJsonArray("times") { add("09:00") }
            putJsonArray("days") { listOf("mon", "tue", "wed", "thu", "fri").forEach(::add) }
            put("zone", "UTC")
        }

        fun newSession(project: String = "p") = buildJsonObject {
            put("kind", "new")
            put("project", project)
            put("agent", "fake")
        }

        fun continues(session: String) = buildJsonObject {
            put("kind", "self")
            put("session", session)
        }
    }

    /** Adds an automation with [runs], the newest first, and returns its entity. */
    fun add(
        name: String,
        title: String = name,
        enabled: Boolean = true,
        nextDueAt: Long? = 4_000_000_000_000,
        disabledReason: String? = null,
        target: JsonObject = newSession(),
        time: JsonObject = weekdays,
        script: String? = null,
        approved: Boolean = true,
        madeBy: String? = null,
        prompt: String = "Look at the open issues.",
        runs: List<JsonObject> = emptyList(),
    ): JsonObject {
        val id = id(name)
        details[id] = buildJsonObject {
            put("id", id)
            put("name", title)
            put("enabled", enabled)
            put("prompt", prompt)
            putJsonObject("trigger") {
                put("kind", "time")
                put("time", time)
            }
            put("target", target)
            if (script != null)
                putJsonObject("check") {
                    put("script", script)
                    put("sha256", "0".repeat(64))
                    put("approved", approved)
                }
            putJsonObject("createdBy") {
                put("kind", if (madeBy == null) "person" else "agent")
                if (madeBy != null) put("session", madeBy)
            }
            put("createdAt", 1)
            put("updatedAt", ++clock)
            put("nextDueAt", nextDueAt.takeIf { enabled })
            put("disabledReason", disabledReason)
        }
        history[id] = runs.map { JsonObject(it + ("schedule" to JsonPrimitive(id))) }
        runs.firstOrNull()?.let { ended(id, it) }
        return entity(id)
    }

    private fun ended(id: String, run: JsonObject) {
        lastRuns[id] = buildJsonObject {
            put("outcome", run.getValue("outcome"))
            put("at", run.getValue("startedAt"))
        }
    }

    /** Puts [run] before the others and returns the changed entity. */
    fun ran(name: String, run: JsonObject): JsonObject {
        val id = id(name)
        val own = JsonObject(run + ("schedule" to JsonPrimitive(id)))
        history[id] = listOf(own) + history.getValue(id).filter { it["id"] != run["id"] }
        ended(id, run)
        return entity(id)
    }

    private fun entity(id: String) = buildJsonObject {
        val detail = details.getValue(id)
        put("id", id)
        put("seq", 1)
        put("kind", "schedule")
        putJsonObject("data") {
            put("enabled", detail.getValue("enabled"))
            put("nextDueAt", detail.getValue("nextDueAt"))
            put("updatedAt", detail.getValue("updatedAt"))
            put("lastRun", lastRuns[id] ?: JsonNull)
        }
    }

    fun removed(name: String): JsonObject {
        val id = id(name)
        details.remove(id)
        return buildJsonObject {
            put("id", id)
            put("seq", 1)
            put("kind", "schedule")
            putJsonObject("data") { put("removed", true) }
        }
    }

    /** Changes parts of an automation as another client would, and returns its entity. */
    fun edit(name: String, parts: Map<String, JsonElement>): JsonObject {
        val id = id(name)
        update(id, parts)
        return entity(id)
    }

    fun detail(id: String) = details[id]

    private fun update(id: String, parts: Map<String, JsonElement>) {
        val next = details.getValue(id) + parts + ("updatedAt" to JsonPrimitive(++clock))
        val on = next.getValue("enabled").jsonPrimitive.boolean
        details[id] =
            JsonObject(
                next +
                    mapOf(
                        "nextDueAt" to if (on) JsonPrimitive(4_000_000_000_000) else JsonNull,
                        "disabledReason" to JsonNull,
                    )
            )
    }

    /** The parts of an automation that [params] of a call name. */
    private fun parts(params: JsonObject) =
        (params - setOf("id", "ifUpdatedAt", "script")) +
            params["script"]
                ?.let { script ->
                    mapOf(
                        "check" to
                            if (script == JsonNull) JsonNull
                            else
                                buildJsonObject {
                                    put("script", script)
                                    put("sha256", "0".repeat(64))
                                    put("approved", true)
                                }
                    )
                }
                .orEmpty()

    private fun create(params: JsonObject): Pair<JsonObject, JsonObject> {
        val name = "made-${++made}"
        add(name)
        update(id(name), parts(params))
        return buildJsonObject { put("schedule", details.getValue(id(name))) } to entity(id(name))
    }

    /** Whether an update was made from a reading that is no longer the newest. */
    internal fun outdated(method: String, params: JsonObject): Boolean {
        val read = params["ifUpdatedAt"] ?: return false
        val id = params.getValue("id").jsonPrimitive.content
        return method == "schedules.update" && details[id]?.get("updatedAt") != read
    }

    /** What a call answers, with the entity it changes. Null when the automation is gone. */
    internal fun respond(method: String, params: JsonObject): Pair<JsonObject, JsonObject?>? {
        if (method == "schedules.create") return create(params)
        val id = params.getValue("id").jsonPrimitive.content
        val detail = details[id] ?: return null
        return when (method) {
            "schedules.get" -> buildJsonObject { put("schedule", detail) } to null
            "schedules.runs" -> page(id, params) to null
            "schedules.delete" -> JsonObject(emptyMap()) to removed(id)
            "schedules.runNow" -> {
                val run =
                    run("manual-${++manual}", "starting", 5_000_000_000 + manual, manual = true)
                val entity = ran(id, run)
                buildJsonObject { put("run", history.getValue(id).first()) } to entity
            }
            "schedules.update" -> {
                update(id, parts(params))
                buildJsonObject { put("schedule", details.getValue(id)) } to entity(id)
            }
            else -> null
        }
    }

    private fun page(id: String, params: JsonObject): JsonObject {
        val before = params["before"]?.jsonPrimitive?.content
        val limit = params.getValue("limit").jsonPrimitive.int
        val all = history.getValue(id)
        val rest =
            if (before == null) all
            else
                all.drop(
                    all.indexOfFirst {
                        it.getValue("id").jsonPrimitive.content == before
                    } + 1
                )
        return buildJsonObject {
            put("runs", JsonArray(rest.take(limit)))
            put("more", rest.size > limit)
        }
    }
}
