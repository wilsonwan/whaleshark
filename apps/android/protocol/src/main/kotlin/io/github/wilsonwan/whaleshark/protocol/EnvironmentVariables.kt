package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

/** A null value means a saved secret. */
data class EnvironmentVariable(
    val name: String,
    val value: String?,
    val others: JsonObject = JsonObject(emptyMap()),
)

internal fun Fields.environment(): List<EnvironmentVariable> {
    if ("env" !in json) return emptyList()
    val rows =
        list("env", max = MAX_PROJECT_VARIABLES) { row ->
            val name = row.string("name")
            if (!validEnvName(name)) invalid(row.at("name"), "invalid variable name")
            val value =
                if ("secret" in row.json) {
                    if (!row.boolean("secret") || "value" in row.json)
                        invalid(row.path, "invalid saved secret")
                    null
                } else
                    row.string("value").also {
                        if (!validPlainValue(it)) invalid(row.at("value"), "invalid variable")
                    }
            EnvironmentVariable(name, value, row.without("name", "value", "secret"))
        }
    if (rows.distinctBy { it.name }.size != rows.size) invalid(at("env"), "duplicate name")
    return rows
}

private fun variablesJson(rows: List<EnvironmentVariable>) = buildJsonArray {
    require(rows.size <= MAX_PROJECT_VARIABLES && rows.distinctBy { it.name }.size == rows.size)
    for (row in rows) addJsonObject {
        require(validEnvName(row.name))
        row.others.forEach(::put)
        put("name", row.name)
        if (row.value == null) put("secret", true)
        else {
            require(validPlainValue(row.value))
            put("value", row.value)
        }
    }
}

val AgentPreference.environment: List<EnvironmentVariable>
    get() = Fields(others, "agentPreferences").environment()

fun AgentPreference.withVariables(rows: List<EnvironmentVariable>) =
    copy(
        others =
            buildJsonObject {
                (others - "env").forEach { (name, value) -> put(name, value) }
                if (rows.isNotEmpty()) put("env", variablesJson(rows))
            }
    )

fun setProjectVariables(project: String, env: List<EnvironmentVariable>, changed: List<String>?) =
    SessionCall(
        SessionMethods.setProjectVariables,
        buildJsonObject {
            put("project", entityId(project))
            put("env", variablesJson(env))
            changed?.let { names -> putJsonArray("changed") { names.forEach { add(it) } } }
        },
    )

fun setAgentSecret(agent: String, name: String, value: String?, replace: String? = null) =
    SessionCall(
        SessionMethods.setAgentSecret,
        buildJsonObject {
            require(agentId.matches(agent) && validEnvName(name))
            require(
                value == null ||
                    validSecretValue(value) && value.codePointCount(0, value.length) >= 4
            )
            put("agent", agent)
            put("name", name)
            put("value", value)
            replace?.let {
                require(validEnvName(it))
                put("replace", it)
            }
        },
    )
