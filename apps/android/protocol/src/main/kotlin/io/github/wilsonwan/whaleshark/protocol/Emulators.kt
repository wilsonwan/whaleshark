package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** Feature of servers that start and stop emulators, and say so in [DeviceList.emulators]. */
const val DEVICE_START = "device-start"

/** Feature of servers that make emulators of their own, change and delete them. */
const val DEVICE_MAKE = "device-make"

/** The number of emulators that may run at once is one of these. */
val EMULATORS_AT_ONCE = 1..3

/** The gigabytes of memory that an emulator can have. */
val EMULATOR_MEMORIES = listOf(2, 4, 6)

private const val MAX_VERSION_LENGTH = 32
private const val MAX_VERSIONS = 16

/** Why a computer cannot run emulators. */
enum class EmulatorProblem {
    /** It does not let programs run them at all. */
    KVM_MISSING,
    /** Linux keeps them from the user. */
    KVM_CLOSED,
    /** There is none for this kind of computer. */
    UNSUPPORTED,
}

enum class EmulatorSize {
    SMALL,
    PHONE,
    FOLDABLE,
    TABLET,
}

/** How an emulator that is off ended the last time, when nobody asked for that. */
enum class EmulatorFailure {
    START,
    RUN,
}

/** The [version] is that of Android. The [memory] is in gigabytes, and null is what fits. */
data class EmulatorSettings(val size: EmulatorSize, val version: String, val memory: Int?)

/**
 * The emulators of a computer that has the program for them. Its own [memory] is in bytes. With a
 * [problem] none can start, and without a graphics card they are slow. New ones can have the
 * [versions] of Android, the newest first. With [hasMore] the server can install others.
 */
data class Emulators(
    val atOnce: Int,
    val memory: Long,
    val problem: EmulatorProblem?,
    val isSlow: Boolean,
    val versions: List<String>,
    val hasMore: Boolean = false,
)

internal inline fun <reified T : Enum<T>> Fields.known(key: String): T? {
    val word = textOrNull(key)
    return enumValues<T>().find { it.name.lowercase().replace('_', '-') == word }
}

internal fun readEmulators(f: Fields): Emulators {
    val atOnce = f.count("atOnce")
    if (atOnce !in EMULATORS_AT_ONCE) invalid(f.at("atOnce"), "expected an integer from 1 to 3")
    return Emulators(
        atOnce.toInt(),
        f.count("memory"),
        f.known("problem"),
        f.isTrue("isSlow"),
        f.optional("versions") { value, path ->
                val versions = readArray(value, path)
                if (versions.size > MAX_VERSIONS)
                    invalid(path, "expected at most $MAX_VERSIONS versions")
                versions.mapIndexed { at, one -> readText(one, "$path[$at]", MAX_VERSION_LENGTH) }
            }
            .orEmpty(),
        f.isTrue("hasMoreVersions"),
    )
}

/** Null without settings, and for some that this version does not know. */
internal fun readEmulatorSettings(device: Fields): EmulatorSettings? {
    val f = Fields(device.json["settings"] as? JsonObject ?: return null, device.at("settings"))
    val size = f.known<EmulatorSize>("size") ?: return null
    val version = f.textOrNull("version") ?: return null
    val given = f.json["memory"]
    val memory = EMULATOR_MEMORIES.find { JsonPrimitive(it) == given }
    return EmulatorSettings(size, version, memory).takeIf { given == null || memory != null }
}

internal fun readEmulatorFailure(f: Fields): EmulatorFailure? = f.known("failure")

internal fun JsonObjectBuilder.settings(settings: EmulatorSettings, key: String = "settings") =
    putJsonObject(key) {
        put("size", settings.size.name.lowercase())
        put("version", settings.version)
        settings.memory?.let { put("memory", it) }
    }

/** Starts an emulator that is off, or lets it wait for room. Gives the id that it has then. */
fun startEmulator(id: String) =
    SessionCall(DeviceMethods.start, buildJsonObject { put("device", id) })

/** Stops an emulator, whoever started it, or ends its wait. */
fun stopEmulator(id: String) =
    SessionCall(DeviceMethods.stop, buildJsonObject { put("device", id) })

/** Makes an emulator, which is off, and gives its id. */
fun createEmulator(settings: EmulatorSettings) =
    SessionCall(DeviceMethods.create, buildJsonObject { settings(settings) })

/**
 * Gives the id that the emulator has then. One that runs stops for it and starts again. Another
 * version of Android removes what is on it.
 */
fun changeEmulator(id: String, settings: EmulatorSettings, expected: EmulatorSettings? = null) =
    SessionCall(
        DeviceMethods.change,
        buildJsonObject {
            put("device", id)
            settings(settings)
            if (expected != null) settings(expected, "expected")
        },
    )

/** Deletes an emulator with all that is on it, and stops it first. */
fun deleteEmulator(id: String) =
    SessionCall(DeviceMethods.delete, buildJsonObject { put("device", id) })

fun setEmulatorsAtOnce(count: Int) =
    SessionCall(DeviceMethods.setAtOnce, buildJsonObject { put("count", count) })
