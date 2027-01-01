package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import java.util.Base64
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

const val FOLDER_ARCHIVE = "folder-archive"
const val PROJECT_REMOVAL_COUNT = "project-removal-count"

data class Project(val id: String, val data: EntityData.Project)

data class FolderEntry(
    val name: String,
    val git: Boolean,
    val link: Boolean,
    val readable: Boolean,
    val project: String?,
)

data class FolderListing(
    val path: String,
    val parent: String?,
    val home: String,
    val project: String?,
    val entries: List<FolderEntry>,
    val truncated: Boolean,
)

internal fun readProjectResult(result: Fields): Project {
    val project = result.fields("project")
    return Project(project.text("id", Limits.MAX_ENTITY_ID_LENGTH), readProject(project))
}

/** Why a new folder has no first commit. [message] is Git's own reason. */
data class NoCommit(val reason: String, val message: String?)

/** A project that was just added. [noCommit] is null unless its new folder has no first commit. */
data class AddedProject(val project: Project, val noCommit: NoCommit?)

internal fun readAddedProject(result: Fields) =
    AddedProject(
        readProjectResult(result),
        result.optional("noCommit") { value, path ->
            val fields = Fields(readObject(value, path), path)
            NoCommit(
                fields.text("reason", MAX_REASON),
                fields.optional("message") { text, at -> readText(text, at, MAX_GIT_MESSAGE) },
            )
        },
    )

private const val MAX_REASON = 32
private const val MAX_GIT_MESSAGE = 500

private fun Fields.projectId() =
    optional("project") { value, path -> readText(value, path, Limits.MAX_ENTITY_ID_LENGTH) }

// The server's maxFoldersListed, independent of the protocol's frame limit.
private const val MAX_FOLDERS = 2000

internal fun readFolders(result: Fields): FolderListing {
    val rows = result.array("entries")
    val entries =
        List(minOf(rows.size, MAX_FOLDERS)) { i ->
            val path = "${result.at("entries")}[$i]"
            val entry = Fields(readObject(rows[i], path), path)
            FolderEntry(
                entry.text("name", Limits.MAX_PATH_LENGTH),
                entry.boolean("git"),
                entry.boolean("link"),
                entry.boolean("readable"),
                entry.projectId(),
            )
        }
    return FolderListing(
        result.text("path", Limits.MAX_PATH_LENGTH),
        result.orNull("parent") { value, path -> readText(value, path, Limits.MAX_PATH_LENGTH) },
        result.text("home", Limits.MAX_PATH_LENGTH),
        result.projectId(),
        entries,
        result.boolean("truncated") || rows.size > MAX_FOLDERS,
    )
}

fun entryPath(folder: String, name: String) =
    if (folder.endsWith('/')) folder + name else "$folder/$name"

private val driveRoot = Regex("""^[A-Za-z]:[/\\]""")

internal fun isLocalPath(path: String): Boolean {
    if (path.startsWith('/')) return true
    if (!path.startsWith("\\\\?\\")) return driveRoot.containsMatchIn(path)
    val drive = path.substring(4)
    if (!driveRoot.containsMatchIn(drive)) return false
    return drive.split('/', '\\').none { it == "." || it == ".." }
}

fun validClientPath(path: String) =
    (isLocalPath(path) || path == "~" || path.startsWith("~/") || path.startsWith("~\\")) &&
        '\u0000' !in path &&
        path.codePointCount(0, path.length) <= Limits.MAX_PATH_LENGTH

/** White space as the server and the other apps know it. */
internal fun Char.isSpace() = this in '\t'..'\r' || this == '\uFEFF' || Character.isSpaceChar(this)

/** Removes the white space that the server's own trim removes. */
internal fun String.trimmed() = trim(Char::isSpace)

const val MAX_RENAME_INPUT = 1000

fun projectName(input: String): String? {
    if (input.codePointCount(0, input.length) > MAX_RENAME_INPUT) return null
    val name = input.trimmed()
    return name.takeIf {
        it.codePointCount(0, it.length) in 1..Limits.MAX_PROJECT_NAME_LENGTH &&
            it.none(Char::isISOControl)
    }
}

fun listFolders(path: String? = null, hidden: Boolean? = null) =
    SessionCall(
        SessionMethods.folders,
        buildJsonObject {
            if (path != null) {
                require(validClientPath(path))
                put("path", path)
            }
            if (hidden != null) put("hidden", hidden)
        },
    )

fun addProject(path: String) =
    SessionCall(
        SessionMethods.addProject,
        buildJsonObject {
            require(validClientPath(path))
            put("path", path)
        },
    )

/** Feature of servers that make the folder of a new project. */
const val NO_FOLDER = "no-folder"
const val NEW_FOLDER = "new-folder"

/** Feature of servers that give a new folder a first commit, and say which names are free. */
const val NEW_FOLDER_COMMIT = "first-commit"

/** Where a server makes a folder that names no parent. */
const val NEW_PROJECTS_FOLDER = "~/projects"

/** The folder name the server takes for [input], or null when it would refuse it. */
fun folderName(input: String): String? {
    val name = input.trimmed()
    return name.takeIf {
        it.isNotEmpty() &&
            it.wellFormed() &&
            it.encodeToByteArray().size <= MAX_FOLDER_NAME_BYTES &&
            it.none { char -> char == '/' || char.isISOControl() } &&
            it != "." &&
            it != ".." &&
            !it.startsWith('-')
    }
}

private const val MAX_FOLDER_NAME_BYTES = 255

private fun String.wellFormed() = codePoints().noneMatch { it in 0xD800..0xDFFF }

/** Makes a folder and adds it as a project, in [NEW_PROJECTS_FOLDER] without a [parent]. */
fun createProject(name: String, parent: String? = null, session: String? = null) =
    SessionCall(
        SessionMethods.createProject,
        buildJsonObject {
            if (session != null) put("session", entityId(session))
            put("name", requireNotNull(folderName(name)))
            if (parent != null) {
                require(validClientPath(parent))
                put("parent", parent)
            }
        },
    )

/** Asks for [name], or the first with a number, that nothing has in [NEW_PROJECTS_FOLDER]. */
fun freeFolderName(name: String, parent: String? = null) =
    SessionCall(
        SessionMethods.freeFolderName,
        buildJsonObject {
            put("name", requireNotNull(folderName(name)))
            if (parent != null) {
                require(validClientPath(parent))
                put("parent", parent)
            }
        },
    )

internal fun readFreeName(result: Fields): String {
    val name = result.string("name")
    return folderName(name)?.takeIf { it == name }
        ?: invalid(result.at("name"), "expected the name of a folder")
}

fun setProjectArchived(id: String, archived: Boolean) =
    SessionCall(
        SessionMethods.setProjectArchived,
        buildJsonObject {
            put("id", entityId(id))
            put("archived", archived)
        },
    )

fun renameProject(id: String, name: String) =
    SessionCall(
        SessionMethods.renameProject,
        buildJsonObject {
            put("id", entityId(id))
            put("name", requireNotNull(projectName(name)))
        },
    )

fun setProjectTrust(project: String, trust: ProjectTrust) =
    SessionCall(
        SessionMethods.setTrust,
        buildJsonObject {
            put("project", entityId(project))
            put("trust", trust.wire)
        },
    )

private val envName = Regex("[A-Za-z_][A-Za-z0-9_]{0,127}")

fun validEnvName(name: String) = envName.matches(name)

/** The protocol's maxAgentVariables, which also bounds a project's variables. */
const val MAX_PROJECT_VARIABLES = 32

/** The protocol's maxMcpSecretBytes, counted in UTF-8. */
private const val MAX_SECRET_VALUE_BYTES = 16 * 1024

/**
 * A value the server saves as a secret: not empty, at most [MAX_SECRET_VALUE_BYTES] in UTF-8, and
 * free of control characters but the tab, of unpaired surrogates and of line and paragraph
 * separators.
 */
fun validSecretValue(value: String): Boolean {
    if (value.isEmpty() || value.length > MAX_SECRET_VALUE_BYTES) return false
    var index = 0
    while (index < value.length) {
        val char = value[index]
        if (char.isHighSurrogate() && index + 1 < value.length && value[index + 1].isLowSurrogate())
            index += 2
        else if (
            char.isSurrogate() ||
                char != '\t' && Character.getType(char) == Character.CONTROL.toInt() ||
                char == '\u2028' ||
                char == '\u2029'
        )
            return false
        else index++
    }
    return value.encodeToByteArray().size <= MAX_SECRET_VALUE_BYTES
}

data class RetiredSecret(val id: String, val name: String)

fun retiredSecrets(project: String) =
    SessionCall(
        SessionMethods.retiredSecrets,
        buildJsonObject { put("project", entityId(project)) },
    )

fun restoreSecret(project: String, id: String) =
    SessionCall(
        SessionMethods.restoreSecret,
        buildJsonObject {
            put("project", entityId(project))
            put("id", id)
        },
    )

/** Saves [value] as the secret variable [name] of [project]. A null value withdraws it. */
fun setProjectSecret(
    project: String,
    name: String,
    value: String?,
    onlyIfAbsent: Boolean = false,
    replace: String? = null,
) =
    SessionCall(
        SessionMethods.setProjectSecret,
        buildJsonObject {
            require(validEnvName(name) && (value == null || validSecretValue(value)))
            if (onlyIfAbsent) put("onlyIfAbsent", true)
            put("project", entityId(project))
            put("name", name)
            put("value", value)
            replace?.let {
                require(validEnvName(it))
                put("replace", it)
            }
        },
    )

/** The image types the phone can draw, in the order it prefers them. */
val projectIconTypes = listOf("image/png", "image/webp", "image/jpeg")

/**
 * A project's icon, of at most [ICON_BYTES] bytes. [data] is null when [version] is the one the
 * phone holds already.
 */
class ProjectIconImage(val version: String, val type: String, val data: ByteArray?)

/** Asks for the icon of [project]. The answer is null when it has none the phone can draw. */
fun projectIcon(project: String, version: String? = null) =
    SessionCall(
        SessionMethods.projectIcon,
        buildJsonObject {
            put("project", entityId(project))
            putJsonArray("types") { projectIconTypes.forEach(::add) }
            version?.let {
                require(it.length in 1..ICON_TEXT)
                put("version", it)
            }
        },
    )

const val ICON_BYTES = 512 * 1024
private const val ICON_TEXT = 64

internal fun readProjectIcon(fields: Fields): ProjectIconImage? =
    fields.nullable("icon") { value, path ->
        val icon = Fields(readObject(value, path), path)
        val data = icon.optional("data", ::readIconBytes)
        ProjectIconImage(icon.text("version", ICON_TEXT), icon.text("type", ICON_TEXT), data)
    }

internal fun readIconBytes(encoded: JsonElement, at: String): ByteArray {
    val text = readString(encoded, at)
    if (text.length > 4 * ((ICON_BYTES + 2) / 3)) invalid(at, "expected an icon")
    return runCatching { Base64.getDecoder().decode(text) }
        .getOrNull()
        ?.takeIf { it.isNotEmpty() && it.size <= ICON_BYTES } ?: invalid(at, "expected an icon")
}

data class KeptWorktree(val folder: String, val branch: String)

/** [listed] holds the first of the [count] worktrees, at most [MAX_KEPT_WORKTREES_LISTED]. */
data class KeptWorktrees(val count: Long, val listed: List<KeptWorktree>)

/**
 * What removing a project would stop and delete. [sessions] counts archived ones too, [running] the
 * sessions whose turn runs now, and [worktrees] the worktrees the removal deletes from disk.
 */
data class ProjectRemoval(
    val sessions: Long,
    val running: Long,
    val terminals: Long,
    val automations: Long,
    val variables: Long,
    val worktrees: Long,
    val kept: KeptWorktrees,
)

const val MAX_KEPT_WORKTREES_LISTED = 50

internal fun readKeptWorktrees(result: Fields): KeptWorktrees {
    val kept = result.fields("kept")
    return KeptWorktrees(
        kept.count("count"),
        kept.list("listed", max = MAX_KEPT_WORKTREES_LISTED) {
            KeptWorktree(it.text("folder", Limits.MAX_PATH_LENGTH), it.ref("branch"))
        },
    )
}

internal fun readProjectRemoval(result: Fields) =
    ProjectRemoval(
        result.count("sessions"),
        result.count("running"),
        result.count("terminals"),
        result.count("automations"),
        result.count("variables"),
        result.count("worktrees"),
        readKeptWorktrees(result),
    )

/** Asks what removing [project] would do. Fails with `not_found` once it is gone. */
fun projectRemoval(project: String) =
    SessionCall(SessionMethods.projectRemoval, buildJsonObject { put("id", entityId(project)) })

/** Removes [project]. Removing one that is already gone succeeds and changes nothing. */
fun removeProject(project: String, sessions: Long? = null) =
    SessionCall(
        SessionMethods.removeProject,
        buildJsonObject {
            put("id", entityId(project))
            if (sessions != null) put("sessions", sessions)
        },
    )
