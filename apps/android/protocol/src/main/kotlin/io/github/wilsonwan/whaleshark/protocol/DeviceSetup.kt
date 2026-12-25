package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers that install the tools for devices, and say so in [DeviceList.setup]. */
const val DEVICE_TOOLS = "device-tools"

/** The tool with which an agent asks the person to install what the computer lacks. */
const val INSTALL_DEVICE_TOOLS = "device_install_tools"

private const val MAX_VERSION_LENGTH = 32
private const val MAX_VERSIONS = 16
private const val MAX_PROBLEM_LENGTH = 300
private const val MAX_OFFER_LENGTH = 64
private const val MAX_TERMS_LENGTH = 256 * 1024

/**
 * What the computer lacks for real phones, or with [forEmulators] also for emulators. With a
 * [version], the computer has the tools and installs that Android for one emulator. The [progress]
 * is there while it installs, and the [problem] says why the last installation failed.
 */
data class DeviceSetup(
    val forEmulators: Boolean,
    val version: String?,
    val progress: SetupProgress?,
    val problem: String?,
)

/** In bytes. The [secondsLeft] are null while they cannot be told. */
data class SetupProgress(
    val received: Long,
    val total: Long,
    val secondsLeft: Long?,
    val isUnpacking: Boolean,
)

/** A [version] of Android that the maker of the tools has, and the bytes to [download] for it. */
data class MoreVersion(val version: String, val download: Long)

/**
 * What an installation is now. The [id] names it. The [download] and what it takes on the [disk]
 * are in bytes, and the [terms] are those of the maker, word for word.
 */
data class ToolsOffer(val id: String, val download: Long, val disk: Long, val terms: String)

private fun readProgress(f: Fields) =
    SetupProgress(
        f.count("received"),
        f.count("total"),
        f.optional("secondsLeft", ::readCount),
        f.isTrue("isUnpacking"),
    )

/** Null for something that this version does not know. */
internal fun readDeviceSetup(f: Fields): DeviceSetup? {
    val forEmulators =
        when (f.textOrNull("for")) {
            "phones" -> false
            "emulators" -> true
            else -> return null
        }
    return DeviceSetup(
        forEmulators,
        f.optional("version") { value, path -> readText(value, path, MAX_VERSION_LENGTH) },
        f.optional("progress") { value, path ->
            readProgress(Fields(readObject(value, path), path))
        },
        f.optional("problem") { value, path -> readText(value, path, MAX_PROBLEM_LENGTH) },
    )
}

object DeviceSetupMethods {
    val moreVersions =
        SessionMethod("devices.moreVersions") { result ->
            result.list("versions", max = MAX_VERSIONS) {
                MoreVersion(it.text("version", MAX_VERSION_LENGTH), it.count("download"))
            }
        }
    val offer =
        SessionMethod("devices.toolsOffer") {
            ToolsOffer(
                it.text("offer", MAX_OFFER_LENGTH),
                it.count("download"),
                it.count("disk"),
                it.text("terms", MAX_TERMS_LENGTH),
            )
        }
    val install = SessionMethod("devices.installTools") { Unit }
    val cancel = SessionMethod("devices.cancelTools") { Unit }
}

/** Asks which versions of Android there are for new emulators besides [Emulators.versions]. */
fun listMoreVersions() = SessionCall(DeviceSetupMethods.moreVersions, buildJsonObject {})

/** Asks what the installation of a [version] is, or without one that of what the computer lacks. */
fun offerDeviceTools(version: String?) =
    SessionCall(DeviceSetupMethods.offer, buildJsonObject { version?.let { put("version", it) } })

/**
 * Accepts the terms of the [offer] and installs it. The reply comes before that is done. At its end
 * the server makes an [emulator] that is off, if one is given.
 */
fun installDeviceTools(offer: String, emulator: EmulatorSettings?) =
    SessionCall(
        DeviceSetupMethods.install,
        buildJsonObject {
            put("offer", offer)
            emulator?.let { settings(it, "emulator") }
        },
    )

fun cancelDeviceTools() = SessionCall(DeviceSetupMethods.cancel, buildJsonObject {})
