package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Feature of servers that keep what the new sessions of a project start with, and its icon. */
const val PROJECT_CHOICES = "project-choices"

/** What stands for the letter of a project in the place of a picture. */
const val LETTER_ICON = ""

internal const val MAX_ICON_PATH = 1024
private const val MAX_ICON_CHOICES = 12

/** A picture at [path] in a project, that may be its icon. */
class IconChoice(val path: String, val type: String, val data: ByteArray)

internal fun readIconChoices(result: Fields) =
    result.list("icons", max = MAX_ICON_CHOICES) {
        IconChoice(
            it.text("path", MAX_ICON_PATH),
            it.text("type", MAX_ICON_TYPE),
            readIconBytes(it.required("data"), it.at("data")),
        )
    }

private const val MAX_ICON_TYPE = 64

/** Asks for the pictures in [project] that may be its icon, the best one first. */
fun iconChoices(project: String) =
    SessionCall(
        SessionMethods.projectIcons,
        buildJsonObject {
            put("project", entityId(project))
            putJsonArray("types") { projectIconTypes.forEach(::add) }
        },
    )

const val FOLDER_COMMANDS = "folder-commands"
const val MAX_FOLDER_COMMANDS = 20

/** [page] is the full address of its page, or null when it has none. */
data class FolderCommand(val name: String, val line: String, val page: String? = null) {
    internal fun json(pages: Boolean = false) = buildJsonObject {
        put("name", name)
        put("line", line)
        if (pages) put("page", page)
    }
}

/** With [pages], for a server that has [COMMAND_PAGES], each command says which page it has. */
fun setFolderCommands(
    project: String,
    commands: List<FolderCommand>,
    expectedCommands: List<FolderCommand>,
    pages: Boolean,
) =
    choose(project) {
        putJsonArray("commands") { commands.forEach { add(it.json(pages)) } }
        putJsonArray("expectedCommands") { expectedCommands.forEach { add(it.json(pages)) } }
    }

internal fun choose(project: String, choice: JsonObjectBuilder.() -> Unit) =
    SessionCall(
        SessionMethods.setProjectChoices,
        buildJsonObject {
            put("project", entityId(project))
            choice()
        },
    )

/** Sets what new sessions of [project] start with. Null follows the computer. */
fun setProjectAgent(project: String, agent: NewSessionAgent?) =
    choose(project) {
        put("startAgent", agent?.json() ?: JsonNull)
    }

/** Sets the permissions of new sessions of [project]. Null follows the computer. */
fun setProjectMode(project: String, mode: PermissionMode?) =
    choose(project) {
        put("startMode", mode?.wire)
    }

/** Sets the picture at a path in [project], or [LETTER_ICON]. Null takes the best picture. */
fun setProjectIcon(project: String, icon: String?) = choose(project) { put("icon", icon) }

/** Whether new sessions of [project] work in a worktree unless the person says otherwise. */
fun setWorktreeByDefault(project: String, worktree: Boolean) =
    SessionCall(
        SessionMethods.setWorktreeSettings,
        buildJsonObject {
            put("project", entityId(project))
            put("worktreeByDefault", worktree)
        },
    )
