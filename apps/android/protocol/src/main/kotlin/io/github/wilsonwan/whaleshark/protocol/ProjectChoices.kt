package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Feature of servers that keep what the new sessions of a project start with, and its icon. */
const val PROJECT_CHOICES = "project-choices"
const val FOLDER_AGENTS = "folder-agents"

fun setFolderAgent(project: String, agent: String, enabled: Boolean?) =
    choose(project) {
        require(agentId.matches(agent) && agent.length <= ProtocolLimits.MAX_AGENT_ID_LENGTH)
        put(
            "agentOverride",
            buildJsonObject {
                put("agent", agent)
                put("enabled", enabled)
            },
        )
    }

/** What stands for the letter of a project in the place of a picture. */
const val LETTER_ICON = ""

internal const val MAX_ICON_PATH = 1024
private const val MAX_ICON_CHOICES = 12

/** A picture at [path] in a project, that may be its icon. */
class IconChoice(val path: String, val type: String, val data: ByteArray)

private fun iconPath(path: String) =
    path.toByteArray().size <= MAX_ICON_PATH &&
        path.none(Char::isISOControl) &&
        path.split('/').none { it.isEmpty() || it == "." || it == ".." }

internal fun readIconChoices(result: Fields): List<IconChoice> {
    var left = ICON_BYTES
    return result.list("icons", max = MAX_ICON_CHOICES) {
        val path = it.text("path", MAX_ICON_PATH)
        if (!iconPath(path)) invalid(it.at("path"), "expected a picture in the folder")
        val bytes = readIconBytes(it.required("data"), it.at("data"))
        left -= bytes.size
        if (left < 0) invalid(it.at("data"), "expected at most 512 KiB of pictures")
        IconChoice(path, it.text("type", MAX_ICON_TYPE), bytes)
    }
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
const val WORKTREE_RESTORE = "worktree-restore"
const val WORKTREE_ARCHIVE_COMMAND = "worktree-archive-command"
const val WORKTREE_SETUP = "worktree-setup"
const val WORKTREE_CACHE_CLEANUP = "worktree-cache-cleanup"
const val WORKTREE_SETUP_WAIT = "worktree-setup-wait"
const val MAX_FOLDER_COMMANDS = 20

/** [page] is the full address of its page, or null when it has none. */
data class FolderCommand(
    val name: String,
    val line: String,
    val page: String? = null,
    val setup: Boolean = false,
    val waitForSetup: Boolean = false,
    val cleanup: Boolean = false,
) {
    internal fun json(
        pages: Boolean = false,
        setupSupported: Boolean = false,
        waitSupported: Boolean = false,
        cleanupSupported: Boolean = false,
    ) = buildJsonObject {
        put("name", name)
        put("line", line)
        if (pages) put("page", page)
        if (cleanupSupported) put("cleanup", cleanup)
        if (setupSupported) {
            put("setup", setup)
            if (waitSupported) {
                require(!waitForSetup || setup)
                put("waitForSetup", waitForSetup)
            }
        }
    }
}

/** With [pages], for a server that has [COMMAND_PAGES], each command says which page it has. */
fun setFolderCommands(
    project: String,
    commands: List<FolderCommand>,
    expectedCommands: List<FolderCommand>,
    pages: Boolean,
    setupSupported: Boolean = false,
    waitSupported: Boolean = false,
    cleanupSupported: Boolean = false,
) =
    choose(project) {
        if (setupSupported) {
            require(commands.count { it.setup } <= 1)
            require(expectedCommands.count { it.setup } <= 1)
        }
        require(commands.count { it.cleanup } <= 1)
        require(expectedCommands.count { it.cleanup } <= 1)
        putJsonArray("commands") {
            commands.forEach {
                add(it.json(pages, setupSupported, waitSupported, cleanupSupported))
            }
        }
        putJsonArray("expectedCommands") {
            expectedCommands.forEach {
                add(it.json(pages, setupSupported, waitSupported, cleanupSupported))
            }
        }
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

/** A mark accompanies [LETTER_ICON]. A null path restores automatic selection. */
fun setProjectIcon(project: String, icon: String?, folderMark: FolderMark? = null) =
    choose(project) {
        require(folderMark == null || icon == LETTER_ICON)
        require(icon == null || icon == LETTER_ICON || iconPath(icon))
        put("icon", icon)
        if (folderMark != null) put("folderMark", folderMark.json())
        else if (icon == null) put("folderMark", JsonNull)
    }

/** Whether new sessions of [project] work in a worktree unless the person says otherwise. */
fun setWorktreeByDefault(project: String, worktree: Boolean?) =
    SessionCall(
        SessionMethods.setWorktreeSettings,
        buildJsonObject {
            put("project", entityId(project))
            put("worktreeByDefault", worktree)
        },
    )

const val REPOSITORY_DEFAULTS = "repository-defaults"

data class RepositoryCommand(
    val command: FolderCommand,
    val state: String,
    val previous: FolderCommand?,
    val reason: String?,
)

data class RepositoryDefaults(
    val icon: String?,
    val worktreeByDefault: Boolean?,
    val commands: List<RepositoryCommand>,
    val error: String?,
)

internal fun readFolderCommand(f: Fields) =
    FolderCommand(
        f.text("name", 32),
        f.text("line", 1024),
        (f.json["page"] as? JsonPrimitive)
            ?.takeIf { it.isString }
            ?.content
            ?.takeIf(::validCommandPage),
        f.optional("setup", ::readBoolean) == true,
        f.optional("waitForSetup", ::readBoolean) == true,
        f.optional("cleanup", ::readBoolean) == true,
    )

internal fun readRepositoryDefaults(data: Fields) =
    RepositoryDefaults(
        data.optional("icon") { value, path -> readBounded(value, path, MAX_ICON_PATH) },
        data.optional("worktreeByDefault", ::readBoolean),
        data.list("commands", max = MAX_FOLDER_COMMANDS) { row ->
            RepositoryCommand(
                readFolderCommand(row.fields("command")),
                row.string("state"),
                row.optional("previous") { _, _ -> readFolderCommand(row.fields("previous")) },
                row.optional("reason", ::readString),
            )
        },
        data.optional("error") { _, _ ->
            val error = data.fields("error")
            error.string("message") +
                (error.optional("line") { _, _ -> " Line ${error.count("line")}." } ?: "")
        },
    )

fun reviewRepositoryCommand(project: String, command: FolderCommand, allow: Boolean) =
    SessionCall(
        SessionMethods.reviewRepositoryCommand,
        buildJsonObject {
            put("project", entityId(project))
            put(
                "command",
                command.json(
                    pages = command.page != null,
                    setupSupported = true,
                    waitSupported = true,
                ),
            )
            put("allow", allow)
        },
    )

fun setProjectBrowserAccess(project: String, allowed: Boolean?): SessionCall<Unit> =
    choose(project) { put("agentBrowserAccess", allowed) }
