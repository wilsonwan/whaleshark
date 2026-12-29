package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Feature of servers that keep files for all sessions of a mission. The app does not announce it,
 * so it is in no list of features in use: [EntityData.Mission.library] says whether there are any.
 */
const val MISSION_LIBRARY = "mission-library"

object LibraryLimits {
    const val FILES = 500
    const val FOLDERS = 200
    const val PATH = 400
    const val DEPTH = 10
    const val NAME = 255
    const val PAGE = 100
    const val BYTES = 1024L * 1024 * 1024
}

/** How many [files] the library of a mission shows, and when it last changed: 0 for never. */
data class MissionLibraryState(val files: Long, val changedAt: Long)

data class LibraryThread(val id: String, val title: String)

/** A file or folder of a mission. The times are in milliseconds since the epoch. */
data class LibraryEntry(
    val id: String,
    /** [FILE] or [FOLDER]. */
    val kind: String,
    /** Names with `/` between them, in Unicode NFC. */
    val path: String,
    val size: Long,
    /** Other bytes have another version. Null for a folder. */
    val version: String?,
    /** A guess to show the file by, never a promise about its bytes. */
    val mediaType: String?,
    val firstLine: String,
    val pinned: Boolean,
    /** [PERSON], [AGENT] or a word of a later server. */
    val origin: String,
    /** The thread that added it, with its title now. */
    val thread: LibraryThread?,
    val session: String?,
    val createdAt: Long,
    val removedAt: Long?,
    /** The file that took its place. */
    val replacedBy: String?,
) {
    val folder: Boolean
        get() = kind == FOLDER

    companion object {
        const val FILE = "file"
        const val FOLDER = "folder"
        const val PERSON = "person"
        const val AGENT = "agent"
    }
}

/** What a server allows for one mission. [bytes] is for all files together. */
data class LibraryRoom(val files: Long, val folders: Long, val bytes: Long, val fileBytes: Long)

data class LibraryListing(val entries: List<LibraryEntry>, val bytes: Long, val limits: LibraryRoom)

/** [files] is how many files come back with a folder. */
data class RemovedEntry(val entry: LibraryEntry, val files: Long)

/** The [entries] have the one removed last first. A null [next] says that this is the last page. */
data class RemovedPage(val entries: List<RemovedEntry>, val next: Long?)

private val openWord = Regex("[a-z-]{1,32}")
private val badInPath = Regex("[\\p{Cc}\\p{Zl}\\p{Zp}\\p{Cs}]")

private fun length(text: String) = text.codePointCount(0, text.length)

fun isLibraryName(name: String) =
    '/' !in name &&
        name != "." &&
        name != ".." &&
        length(name) <= LibraryLimits.NAME &&
        !name.all { it.isWhitespace() || it == '\uFEFF' } &&
        !badInPath.containsMatchIn(name)

fun isLibraryPath(path: String): Boolean {
    if (length(path) > LibraryLimits.PATH) return false
    val names = path.split('/')
    return names.size <= LibraryLimits.DEPTH && names.all(::isLibraryName)
}

private val leftOutNames =
    setOf(
        "node_modules",
        "bower_components",
        "jspm_packages",
        "__pycache__",
        "site-packages",
        "venv",
        "Pods",
        "Thumbs.db",
        "desktop.ini",
    )

/** Whether a file is left out when a whole folder is added, whose name is the first in [path]. */
fun isLeftOutOfLibrary(path: String) =
    path.split('/').drop(1).any { it.startsWith('.') || it in leftOutNames }

internal fun Fields.libraryState() =
    nullable("library") { value, path ->
        val f = Fields(readObject(value, path), path)
        MissionLibraryState(f.count("files"), f.count("changedAt"))
    }

private fun Fields.missionId(key: String) = readMissionId(required(key), at(key))

private fun readEntry(f: Fields): LibraryEntry {
    val kind = f.string("kind")
    if (kind != LibraryEntry.FILE && kind != LibraryEntry.FOLDER)
        invalid(f.at("kind"), "expected a file or a folder")
    val path = f.string("path")
    if (!isLibraryPath(path)) invalid(f.at("path"), "expected a path of a library")
    return LibraryEntry(
        f.missionId("id"),
        kind,
        path,
        f.count("size"),
        f.nullable("version") { value, at ->
            readText(value, at, Limits.MAX_FILE_VERSION_LENGTH)
        },
        f.nullable("mediaType") { _, _ -> f.bounded("mediaType", 100) },
        f.bounded("firstLine", 400),
        f.boolean("pinned"),
        f.match("origin", openWord),
        f.nullable("thread") { value, at ->
            val thread = Fields(readObject(value, at), at)
            LibraryThread(thread.missionId("id"), thread.text("title", MissionLimits.PART_TITLE))
        },
        f.nullable("session") { value, at -> readText(value, at, Limits.MAX_ENTITY_ID_LENGTH) },
        f.count("createdAt"),
        f.nullable("removedAt", ::readCount),
        f.nullable("replacedBy", ::readMissionId),
    )
}

private fun changed(name: String) = SessionMethod(name) { readEntry(it.fields("entry")) }

private fun mission(id: String, build: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
    put("id", id.also { require(isMissionId(it)) })
    build()
}

private fun JsonObjectBuilder.entry(id: String) = put("entry", id.also { require(isMissionId(it)) })

private fun JsonObjectBuilder.path(path: String) =
    put("path", path.also { require(isLibraryPath(it)) })

/** The calls for the files of a mission, only for a server with [MISSION_LIBRARY]. */
object MissionLibrary {
    private val listing =
        SessionMethod("missions.library") { f ->
            LibraryListing(
                f.listKept(
                    "entries",
                    LibraryLimits.FILES + LibraryLimits.FOLDERS,
                    ::readEntry,
                ),
                f.count("bytes"),
                f.fields("limits").let {
                    LibraryRoom(
                        it.count("files"),
                        it.count("folders"),
                        it.count("bytes"),
                        it.count("fileBytes"),
                    )
                },
            )
        }
    private val listingRemoved =
        SessionMethod("missions.libraryRemoved") { f ->
            RemovedPage(
                f.listKept("entries", LibraryLimits.PAGE) {
                    RemovedEntry(readEntry(it), it.count("files"))
                },
                f.nullable("next", ::readCount),
            )
        }
    private val adding =
        SessionMethod<LibraryEntry?>("missions.libraryAdd") { f ->
            f.nullable("entry") { value, at -> readEntry(Fields(readObject(value, at), at)) }
        }
    private val makingFolder = changed("missions.libraryFolder")
    private val pinning = changed("missions.libraryPin")
    private val removing = changed("missions.libraryRemove")

    internal val methods = listOf(listing, listingRemoved, adding, makingFolder, pinning, removing)

    /** Everything that is shown, in no promised order. */
    fun list(mission: String) = SessionCall(listing, mission(mission))

    /** What can be brought back. [before] is the `next` of the page before. */
    fun removed(mission: String, before: Long? = null, limit: Int? = null) =
        SessionCall(
            listingRemoved,
            mission(mission) {
                before?.let { put("before", it) }
                limit?.let { put("limit", it.also { require(it in 1..LibraryLimits.PAGE) }) }
            },
        )

    /**
     * Puts an uploaded file into the library. After a lost answer it can be sent again and adds
     * nothing twice. The result is null when the server leaves out a file [fromFolder].
     */
    fun add(
        mission: String,
        attachment: String,
        path: String,
        replace: Boolean = false,
        fromFolder: Boolean = false,
    ) =
        SessionCall(
            adding,
            mission(mission) {
                put("attachment", attachment.also { require(attachmentId.matches(it)) })
                path(path)
                if (replace) put("replace", true)
                if (fromFolder) put("fromFolder", true)
            },
        )

    fun makeFolder(mission: String, path: String) =
        SessionCall(makingFolder, mission(mission) { path(path) })

    fun pin(mission: String, entry: String, pinned: Boolean) =
        SessionCall(
            pinning,
            mission(mission) {
                entry(entry)
                put("pinned", pinned)
            },
        )

    /** Hides an entry. Nothing is deleted. */
    fun remove(mission: String, entry: String) =
        SessionCall(
            removing,
            mission(mission) {
                entry(entry)
                put("removed", true)
            },
        )

    /** With [replace], files that have its paths now are hidden instead. */
    fun bringBack(mission: String, entry: String, replace: Boolean = false) =
        SessionCall(
            removing,
            mission(mission) {
                entry(entry)
                put("removed", false)
                if (replace) put("replace", true)
            },
        )
}
