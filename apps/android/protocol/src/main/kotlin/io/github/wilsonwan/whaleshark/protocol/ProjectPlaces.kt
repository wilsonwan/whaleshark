package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Feature of servers that say where projects may come from, look up one repository on GitHub, have
 * a folder for new projects as a setting, and tell whether a folder holds something to trust.
 */
const val PROJECT_PLACES = "project-places"

/** A folder by its real path. [used] is when somebody last worked in it, in milliseconds. */
data class PlaceFolder(val path: String, val used: Long?)

/** The folders of a computer that may become projects, without those that are one. */
data class ProjectPlaces(
    val home: String,
    /** Those where agents worked before, the ones used last first. */
    val before: List<PlaceFolder>,
    /** The folder for new projects as it is set, which may start with `~/` and may be missing. */
    val usual: String,
    /** Those in the usual folder that are not in [before], by name. */
    val inUsual: List<PlaceFolder>,
    /** False while the server still looks. Ask again in a moment. */
    val complete: Boolean,
)

private const val MAX_PLACES = 200

private fun Fields.folder(name: String) = text(name, ProtocolLimits.MAX_PATH_LENGTH)

private fun Fields.places(name: String) =
    list(name, max = MAX_PLACES) { PlaceFolder(it.folder("path"), it.orNull("used", ::readCount)) }

internal fun readProjectPlaces(result: Fields) =
    ProjectPlaces(
        result.folder("home"),
        result.places("before"),
        result.folder("usual"),
        result.places("inUsual"),
        result.boolean("complete"),
    )

fun projectPlaces() = SessionCall(SessionMethods.projectPlaces, JsonObject(emptyMap()))

/** Asks about one repository, as the account of the server's computer sees it. */
fun gitHubRepository(repository: RepositoryName) =
    SessionCall(
        Forge.repository,
        buildJsonObject {
            put("forge", "github")
            put("owner", repository.owner)
            put("name", repository.name)
        },
    )

/** Asks whether the project's folder holds something that an agent reads by itself. */
fun projectToTrust(project: String) =
    SessionCall(
        SessionMethods.projectToTrust,
        buildJsonObject { put("project", entityId(project)) },
    )

const val PROJECT_RELOCATION = "project-relocation"
const val SESSION_FOLDER_RECOVERY = "session-folder-recovery"
const val SESSION_FOLDER_MOVE = "session-folder-move"

fun moveToFolder(session: String, project: String, destination: String) =
    SessionCall(
        SessionMethods.moveToFolder,
        buildJsonObject {
            put("session", entityId(session))
            put("project", entityId(project))
            put("destination", entityId(destination))
        },
    )

fun continueWithoutFolder(session: String, project: String) =
    SessionCall(
        SessionMethods.continueWithoutFolder,
        buildJsonObject {
            put("session", entityId(session))
            put("project", entityId(project))
        },
    )

data class Relocation(val warning: String, val confirm: String, val missing: List<String>)

fun projectMissing(project: String) =
    SessionCall(
        SessionMethods.projectMissing,
        buildJsonObject { put("project", entityId(project)) },
    )

fun relocateProject(project: String, path: String, confirm: String? = null) =
    SessionCall(
        SessionMethods.relocateProject,
        buildJsonObject {
            put("project", entityId(project))
            put("path", path)
            if (confirm != null) put("confirm", confirm)
        },
    )
