package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.*

class ScriptedUsage {
    /** False for a server that does not know the usage methods. */
    var supported = true

    var report: (JsonObject) -> JsonObject = { params ->
        val size = params["buckets"]?.jsonArray?.size ?: 0
        report(
            totals = figures(input = 1200, output = 300, cacheRead = 8000, cost = 2_500_000),
            trend =
                listOf(
                    "claudecode" to List(size) { 1000L * (it + 1) to 100_000L * (it + 1) },
                    "codex" to List(size) { 500L to 50_000L },
                ),
            rows =
                when (params["by"]?.jsonPrimitive?.content) {
                    "project" ->
                        listOf(figures(cost = 2_000_000).with("project", "p1").with("name", "api"))
                    "session" ->
                        listOf(
                            figures(cost = 2_000_000)
                                .with("session", "s1")
                                .with("title", "Add a test")
                                .with("agent", "claudecode")
                        )
                    else ->
                        listOf(
                            figures(cost = 2_000_000)
                                .with("agent", "claudecode")
                                .with("model", "opus"),
                            figures(cost = 500_000).with("agent", "codex").with("model", null),
                        )
                },
        )
    }

    var limits: JsonObject = buildJsonObject {
        putJsonArray("agents") {
            add(
                agentLimits(
                    "claudecode",
                    "max",
                    window("five", "5h", 18_000_000, 40.0, 1_800_000),
                    window("week", "Weekly", 604_800_000, 90.5, 86_400_000),
                )
            )
        }
    }

    /** What each agent keeps outside Whaleshark: its id, its name, conversations and limits. */
    var outside: List<JsonObject> = emptyList()

    fun outside(agent: String, name: String, history: Boolean = true, limits: Boolean = true) =
        buildJsonObject {
            put("agent", agent)
            put("name", name)
            put("history", history)
            put("limits", limits)
        }

    internal fun sources() = buildJsonObject { put("agents", JsonArray(outside)) }

    fun figures(
        input: Long = 0,
        output: Long = 0,
        cacheRead: Long = 0,
        cacheWrite: Long = 0,
        cost: Long = 0,
        priced: String = "estimated",
        savings: Long? = 120_000,
    ) = buildJsonObject {
        put("input", input)
        put("output", output)
        put("cacheRead", cacheRead)
        put("cacheWrite", cacheWrite)
        put("turns", 3)
        put("reportedCostMicros", if (priced == "reported") cost else 0)
        put("estimatedCostMicros", if (priced == "reported") 0 else cost)
        put("unpricedTokens", 0)
        if (savings != null) put("cacheSavingsMicros", savings)
        put("cacheHitRate", JsonNull)
        put("priced", priced)
    }

    fun report(
        totals: JsonObject,
        trend: List<Pair<String, List<Pair<Long, Long>>>>?,
        rows: List<JsonObject>,
        scanning: Boolean = false,
    ) = buildJsonObject {
        put("totals", totals)
        put("sessions", 4)
        if (scanning) put("scanning", true)
        if (trend != null)
            putJsonArray("trend") {
                for ((agent, values) in trend) addJsonObject {
                    put("agent", agent)
                    putJsonArray("values") {
                        for ((tokens, cost) in values) addJsonArray {
                            add(tokens)
                            add(cost)
                        }
                    }
                }
            }
        put("rows", JsonArray(rows))
        put("next", JsonNull)
        put("pricesAsOf", "2026-11-01")
        put("overridden", 0)
    }

    /** [resetsIn] is in milliseconds from [from], the fake's clock start unless given. */
    fun window(
        id: String,
        label: String,
        length: Long,
        used: Double?,
        resetsIn: Long?,
        from: Long = CLOCK_START,
    ) = buildJsonObject {
        put("id", id)
        put("label", label)
        put("scope", JsonNull)
        put("percentUsed", used)
        put("resetsAt", resetsIn?.let { from + it })
        put("lengthMs", length)
    }

    fun agentLimits(
        agent: String,
        plan: String?,
        vararg windows: JsonObject,
        banked: Long? = null,
    ) = buildJsonObject {
        put("agent", agent)
        put("state", "ok")
        putJsonObject("limits") {
            putJsonObject("account") { put("key", "a".repeat(64)) }
            put("plan", plan)
            put("windows", JsonArray(windows.toList()))
            put("banked", banked)
        }
        put("readAt", CLOCK_START)
        put("message", JsonNull)
        put("spendReset", false)
    }

    private fun JsonObject.with(key: String, value: String?) =
        JsonObject(this + (key to JsonPrimitive(value)))

    companion object {
        const val CLOCK_START = 1_765_000_000_000L
    }
}
