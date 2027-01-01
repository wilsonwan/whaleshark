package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

const val AGENT_LAUNCH = "agent-launch"
const val CHANGED_VARIABLES = "changed-variables"
const val REPLACE_VARIABLE = "replace-variable"

val usualCommands =
    mapOf(
        "claudecode" to "claude",
        "codex" to "codex",
        "antigravity" to "agy",
        "pi" to "pi",
        "opencode" to "opencode",
        "copilot" to "copilot",
        "grok" to "grok",
    )

fun localAbsolutePath(value: String) =
    value.startsWith('/') && !value.startsWith("//") && !value.startsWith("/\\") ||
        Regex("""[A-Za-z]:[/\\].*""").matches(value)

data class AgentLaunch(val command: String?, val args: List<String>) {
    val valid: Boolean
        get() =
            validAcpCommand("agent", command ?: "agent", args) &&
                (command == null ||
                    localAbsolutePath(command) ||
                    command != "." && command != ".." && command.none { it in "/\\:" })
}

internal fun readLaunch(f: Fields) =
    AgentLaunch(
            f.orNull("command", ::readString),
            f.array("args").map { readString(it, f.at("args")) },
        )
        .also { if (!it.valid) invalid(f.path, "invalid launch settings") }

fun getLaunch(agent: String) =
    SessionCall(
        SessionMethods.getLaunch,
        buildJsonObject {
            require(agent in usualCommands)
            put("agent", agent)
        },
    )

fun setLaunch(agent: String, launch: AgentLaunch) =
    SessionCall(
        SessionMethods.setLaunch,
        buildJsonObject {
            require(agent in usualCommands && launch.valid)
            put("agent", agent)
            put("command", launch.command)
            putJsonArray("args") { launch.args.forEach { add(it) } }
        },
    )
