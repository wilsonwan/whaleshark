package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers whose agents offer builds, and that open them on devices. */
const val BUILDS = "builds"

/** Feature of servers that send the file of a build. */
const val BUILD_FILES = "build-files"

/** The most bytes that [readBuild] takes at once. */
const val MAX_BUILD_PART_BYTES = 1024 * 1024

private const val MAX_BUILD_ID_LENGTH = 64
private const val MAX_BUILD_NAME_LENGTH = 60
private const val MAX_BUILD_ABOUT_LENGTH = 160
private const val MAX_APP_LENGTH = 255

enum class BuildState {
    READY,
    /** The session offered a newer build of the same app. */
    REPLACED,
    /** It was removed to make room. */
    GONE,
}

enum class BuildOpening {
    /** The device starts, or waits for its place. */
    STARTING,
    INSTALLING,
    OPEN,
    FAILED,
}

/**
 * The [build] that a person opened on a device last. A failed one has a [problem] for people. Each
 * new opening on a server has a higher [seq], which older servers do not send.
 */
data class OpenedBuild(
    val build: String,
    val state: BuildOpening,
    val problem: String?,
    val seq: Long?,
)

internal fun readBuildItem(f: Fields): ItemContent.Build {
    val state = f.string("state")
    return ItemContent.Build(
        f.text("build", MAX_BUILD_ID_LENGTH),
        f.text("name", MAX_BUILD_NAME_LENGTH),
        f.text("about", MAX_BUILD_ABOUT_LENGTH),
        f.enum("platform"),
        f.text("app", MAX_APP_LENGTH),
        f.count("size"),
        BuildState.entries.find { it.name.lowercase() == state } ?: BuildState.GONE,
    )
}

internal fun readOpenedBuild(f: Fields) =
    OpenedBuild(
        f.text("id", MAX_BUILD_ID_LENGTH),
        f.enum("state"),
        f.optional("problem", ::readString),
        f.optional("seq", ::readCount),
    )

object BuildMethods {
    val open = SessionMethod("devices.openBuild") { it.string("device") }
    val read = SessionMethod("builds.read") { Unit }
}

/** Without [device] the server chooses one, and starts it when it is off. Gives its id. */
fun openBuild(build: String, device: String? = null) =
    SessionCall(
        BuildMethods.open,
        buildJsonObject {
            put("build", build)
            if (device != null) put("device", device)
        },
    )

/** The bytes come in one data frame of [transfer], before the reply. */
fun readBuild(build: String, offset: Long, length: Int, transfer: Long): SessionCall<Unit> {
    require(offset >= 0 && length in 1..MAX_BUILD_PART_BYTES)
    return SessionCall(
        BuildMethods.read,
        buildJsonObject {
            put("build", build)
            put("offset", offset)
            put("length", length)
            transfer(transfer)
        },
    )
}
