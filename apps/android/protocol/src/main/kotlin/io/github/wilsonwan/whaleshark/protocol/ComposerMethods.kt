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
    val canInsertText: Boolean = false,
)

/** Servers with this list the skills of an agent, also before it has started. */
const val SKILLS = "skills"
const val SKILL_TEXT = "skill-text"

data class SessionCommands(val commands: List<AgentCommand>, val known: Boolean)

data class ListedSkills(val skills: List<AgentCommand>, val localFailure: String?)

/** Servers with this say which files the names in a text mean. */
const val LINKED_FILE_READ = "linked-file-read"
const val FILE_NAMES = "file-names"

const val FILE_VIEWS = "file-views"

data class FoundFiles(
    val paths: List<String>,
    val complete: Boolean,
    val folders: List<String> = emptyList(),
)

sealed interface FileTarget {
    data class Session(val id: String) : FileTarget

    data class Project(val id: String) : FileTarget
}

private val invalidName = Regex("""[\p{Cc}\p{Z}\uFEFF]""")

private fun validCommandName(name: String) =
    name.codePointCount(0, name.length) in 1..Limits.MAX_COMMAND_NAME_LENGTH &&
        !name.startsWith('/') &&
        !invalidName.containsMatchIn(name)

internal fun readCommands(f: Fields) =
    SessionCommands(readCommandList(f, "commands"), f.boolean("known"))

internal fun readSkills(f: Fields) =
    ListedSkills(
        readCommandList(f, "skills").map { it.copy(skill = true) },
        f.optional("localFailure") { value, path ->
            readText(value, path, Limits.MAX_COMMAND_DESCRIPTION_LENGTH)
        },
    )

internal fun readSkillText(f: Fields): String {
    val text = f.text("text", Limits.MAX_MESSAGE_LENGTH)
    if (!validMessage(text)) invalid(f.at("text"), "expected skill instructions")
    return text
}

private fun readCommandList(f: Fields, field: String): List<AgentCommand> =
    f.list(field, max = Limits.MAX_COMMANDS) { row ->
        val name = row.text("name", Limits.MAX_COMMAND_NAME_LENGTH)
        if (!validCommandName(name)) invalid(row.at("name"), "invalid command name")
        AgentCommand(
            name,
            row.orNull("hint") { value, path ->
                readText(value, path, Limits.MAX_COMMAND_HINT_LENGTH)
            },
            row.orNull("description") { value, path ->
                readText(value, path, Limits.MAX_COMMAND_DESCRIPTION_LENGTH)
            },
            row.json["skill"] == JsonPrimitive(true),
            row.json["canInsertText"] == JsonPrimitive(true),
        )
    }

internal fun readFoundFiles(f: Fields): FoundFiles {
    fun read(field: String): List<String> {
        val paths = f.array(field)
        if (paths.size > Limits.MAX_FIND_PATHS) invalid(f.at(field), "too many paths")
        return paths.mapIndexed { index, value ->
            val at = "${f.at(field)}[$index]"
            val path = readText(value, at, Limits.MAX_PATH_LENGTH)
            if (!validFilePath(path)) invalid(at, "expected a relative path inside the repository")
            path
        }
    }
    return FoundFiles(
        read("paths"),
        f.boolean("complete"),
        if ("folders" in f.json) read("folders") else emptyList(),
    )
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

fun readSkill(agent: String, target: FileTarget, name: String) =
    SessionCall(
        SessionMethods.skillText,
        buildJsonObject {
            require(agent.length <= Limits.MAX_AGENT_ID_LENGTH && agentId.matches(agent))
            require(validCommandName(name))
            put("agent", agent)
            fileTarget(target)
            put("name", name)
        },
    )

fun findFiles(
    target: FileTarget,
    query: String,
    refresh: Boolean = false,
    folders: Boolean = false,
) =
    SessionCall(
        SessionMethods.findFiles,
        buildJsonObject {
            require(query.codePointCount(0, query.length) <= Limits.MAX_FIND_QUERY_LENGTH)
            fileTarget(target)
            if (refresh) put("refresh", true)
            if (folders) put("folders", true)
            put("query", query)
        },
    )
