package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

data class AgentCommand(
    val name: String,
    val hint: String?,
    val description: String?,
    /** Whether it is a skill, as far as the server knows. */
    val skill: Boolean = false,
)

/** Servers with this list the skills of an agent, also before it has started. */
const val SKILLS = "skills"

data class SessionCommands(val commands: List<AgentCommand>, val known: Boolean)

/** Servers with this say which files the names in a text mean. */
const val FILE_NAMES = "file-names"

const val FILE_VIEWS = "file-views"

data class FoundFiles(val paths: List<String>, val complete: Boolean)

sealed interface FileTarget {
    data class Session(val id: String) : FileTarget

    data class Project(val id: String) : FileTarget
}

private val invalidName = Regex("""[\p{Cc}\p{Z}\uFEFF]""")

internal fun readCommands(f: Fields) =
    SessionCommands(readCommandList(f, "commands"), f.boolean("known"))

internal fun readSkills(f: Fields) = readCommandList(f, "skills").map { it.copy(skill = true) }

private fun readCommandList(f: Fields, field: String): List<AgentCommand> =
    f.list(field, max = Limits.MAX_COMMANDS) { row ->
        val name = row.text("name", Limits.MAX_COMMAND_NAME_LENGTH)
        if (name.startsWith('/') || invalidName.containsMatchIn(name))
            invalid(row.at("name"), "invalid command name")
        AgentCommand(
            name,
            row.orNull("hint") { value, path ->
                readText(value, path, Limits.MAX_COMMAND_HINT_LENGTH)
            },
            row.orNull("description") { value, path ->
                readText(value, path, Limits.MAX_COMMAND_DESCRIPTION_LENGTH)
            },
            row.json["skill"] == JsonPrimitive(true),
        )
    }

internal fun readFoundFiles(f: Fields): FoundFiles {
    val paths = f.array("paths")
    if (paths.size > Limits.MAX_FIND_PATHS) invalid(f.at("paths"), "too many paths")
    val files = paths.mapIndexed { index, value ->
        val at = "${f.at("paths")}[$index]"
        val path = readText(value, at, Limits.MAX_PATH_LENGTH)
        if (!validFilePath(path)) invalid(at, "expected a relative path inside the repository")
        path
    }
    return FoundFiles(files, f.boolean("complete"))
}

/** Null where a name means no file. */
internal fun readLocatedFiles(f: Fields): List<String?> {
    val paths = f.array("paths")
    if (paths.size > Limits.MAX_LOCATED_NAMES) invalid(f.at("paths"), "too many paths")
    return paths.mapIndexed { index, value ->
        val at = "${f.at("paths")}[$index]"
        if (value is JsonNull) null
        else
            readText(value, at, Limits.MAX_PATH_LENGTH).also {
                if (!validFilePath(it)) invalid(at, "expected a relative path inside the folder")
            }
    }
}

fun locateFiles(target: FileTarget, names: List<String>) =
    SessionCall(
        SessionMethods.locateFiles,
        buildJsonObject {
            require(names.size in 1..Limits.MAX_LOCATED_NAMES)
            fileTarget(target)
            putJsonArray("names") {
                for (name in names) {
                    require(name.codePointCount(0, name.length) in 1..Limits.MAX_PATH_LENGTH)
                    add(name)
                }
            }
        },
    )

fun listCommands(session: String) =
    SessionCall(SessionMethods.commands, buildJsonObject { put("session", entityId(session)) })

fun listSkills(agent: String, target: FileTarget) =
    SessionCall(
        SessionMethods.skills,
        buildJsonObject {
            put("agent", agent)
            fileTarget(target)
        },
    )

fun findFiles(target: FileTarget, query: String, refresh: Boolean = false) =
    SessionCall(
        SessionMethods.findFiles,
        buildJsonObject {
            require(query.codePointCount(0, query.length) <= Limits.MAX_FIND_QUERY_LENGTH)
            fileTarget(target)
            if (refresh) put("refresh", true)
            put("query", query)
        },
    )
