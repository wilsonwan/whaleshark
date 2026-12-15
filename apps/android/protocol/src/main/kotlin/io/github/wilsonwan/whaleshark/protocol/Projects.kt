package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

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

fun validClientPath(path: String) =
    (path.startsWith('/') || path == "~" || path.startsWith("~/")) &&
        '\u0000' !in path &&
        path.codePointCount(0, path.length) <= Limits.MAX_PATH_LENGTH

/** Removes the white space that the server's own trim removes. */
internal fun String.trimmed() = trim {
    it in '\t'..'\r' || it == '\uFEFF' || Character.isSpaceChar(it)
}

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
