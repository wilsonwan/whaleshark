package io.github.wilsonwan.whaleshark.protocol

import java.nio.ByteBuffer
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers that show the devices of their computer. */
const val DEVICES = "devices"
const val DEVICE_PAUSE = "device-pause"
const val AGENT_DESKTOPS = "agent-desktops"
const val DESKTOP_CONTROL = "desktop-control"
const val DESKTOP_PASTE = "desktop-paste"

/** The server sends a desktop as video, and not as single images. */
const val DESKTOP_VIDEO = "desktop-video"

/** Feature of servers that say which agent acts on a device. */
const val DEVICE_USE = "device-use"

enum class DeviceKind {
    EMULATOR,
    PHONE,
    DESKTOP,
}

enum class DevicePlatform {
    ANDROID,
    IOS,
    LINUX,
}

enum class DeviceState {
    OFF,
    STARTING,
    READY,
    /** The person has yet to allow it on the device. */
    UNAUTHORIZED,
    OFFLINE,
}

enum class DeviceTools {
    READY,
    /** The computer has no tools for devices. */
    MISSING,
    FAILED,
}

/** The best that the server may send. It can send less. */
enum class DeviceQuality {
    HIGH,
    LOW,
    /** Whole images, at most one a second. */
    STILL,
}

enum class DeviceEnding {
    /** The device stopped or was unplugged. */
    GONE,
    /** Its picture cannot be had. */
    FAILED,
}

/** What an agent does with a device. */
enum class DeviceAct {
    LOOK,
    TAP,
    HOLD,
    SWIPE,
    TYPE,
    KEY,
    TURN,
    INSTALL,
    OPEN,
    LOG,
    START,
    STOP,
}

/**
 * The agent of [session] acts on a device, and no other agent does so meanwhile. [act] is null
 * between two actions and for one that this version does not know.
 */
data class DeviceUse(val session: String, val act: DeviceAct?, val person: PersonOnDevice?)

/**
 * A person uses the device, so the agent waits. [goesOnIn] is the number of seconds until the agent
 * goes on, once they are few.
 */
data class PersonOnDevice(val goesOnIn: Int?)

/** How a real phone is connected. */
enum class DeviceConnection {
    CABLE,
    WIFI,
}

/**
 * [version] is that of its system, where it is known. An app that runs on the device itself finds
 * it by its [mark]. Only a real phone has a [connection], and [isAsleep] while its screen is off,
 * which the next input turns on. It [needsUsbRules] when the Linux of the computer keeps it away.
 *
 * The rest is only on emulators. One that is off can wait to start until the device [waitsFor]
 * stops, or still shut down while it [isStopping]. The server changes and deletes only one that has
 * [settings]. An emulator has another id while it runs than while it is off.
 *
 * A desktop [isEmpty] while the server knows that no program has a window open on it.
 */
data class Device(
    val id: String,
    val name: String,
    val kind: DeviceKind,
    val platform: DevicePlatform,
    val version: String?,
    val state: DeviceState,
    val use: DeviceUse?,
    val mark: String? = null,
    val connection: DeviceConnection? = null,
    val isAsleep: Boolean = false,
    val opened: OpenedBuild? = null,
    val isTablet: Boolean = false,
    val waitsFor: String? = null,
    val failure: EmulatorFailure? = null,
    val isStopping: Boolean = false,
    val settings: EmulatorSettings? = null,
    val needsUsbRules: Boolean = false,
    val offId: String? = null,
    val session: String? = null,
    val isEmpty: Boolean = false,
)

/**
 * The [devices] are in the order to show them. The [emulators] are null where the computer has no
 * program that runs them, or the server does not start them. The [setup] says what the server can
 * install or installs now.
 */
data class DeviceList(
    val tools: DeviceTools,
    val devices: List<Device>,
    val emulators: Emulators? = null,
    val setup: DeviceSetup? = null,
    val desktopSetup: DesktopSetup? = null,
    val androidOff: Boolean = false,
)

/** What an event says of the devices. */
sealed interface DeviceChange {
    data class Changed(val list: DeviceList) : DeviceChange

    /** The last of a [transfer] that this app did not detach. */
    data class Ended(val transfer: Long, val ending: DeviceEnding) : DeviceChange
}

private const val MAX_DEVICES = 64
private const val MAX_DEVICE_ID_LENGTH = 128
private const val MAX_DEVICE_NAME_LENGTH = 100
private const val MAX_DEVICE_VERSION_LENGTH = 32
private const val MAX_DEVICE_COUNTDOWN = 10

private inline fun <reified T : Enum<T>> Fields.wire(key: String): T {
    val word = string(key)
    return enumValues<T>().find { it.name.lowercase() == word } ?: invalid(at(key), "unknown value")
}

private fun readPerson(f: Fields) =
    PersonOnDevice(
        f.optional("goesOnIn") { value, path ->
            readCount(value, path).takeIf { it in 1..MAX_DEVICE_COUNTDOWN }?.toInt()
                ?: invalid(path, "expected an integer from 1 to $MAX_DEVICE_COUNTDOWN")
        }
    )

/** The text at [key], or null where there is something else. */
internal fun Fields.textOrNull(key: String) =
    (json[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun readUse(f: Fields): DeviceUse {
    val act = f.textOrNull("act")
    return DeviceUse(
        f.string("session"),
        DeviceAct.entries.find { it.name.lowercase() == act },
        f.optional("person") { value, path -> readPerson(Fields(readObject(value, path), path)) },
    )
}

private fun readDevice(f: Fields): Device {
    val connection = f.textOrNull("connection")
    return Device(
        f.text("id", MAX_DEVICE_ID_LENGTH),
        f.text("name", MAX_DEVICE_NAME_LENGTH),
        f.wire("kind"),
        f.wire("platform"),
        f.optional("version") { value, path -> readText(value, path, MAX_DEVICE_VERSION_LENGTH) },
        f.wire("state"),
        f.optional("use") { value, path -> readUse(Fields(readObject(value, path), path)) },
        f.textOrNull("mark"),
        DeviceConnection.entries.find { it.name.lowercase() == connection },
        f.isTrue("isAsleep"),
        f.optional("build") { value, path ->
            readOpenedBuild(Fields(readObject(value, path), path))
        },
        f.isTrue("isTablet"),
        f.optional("waitsFor") { value, path -> readText(value, path, MAX_DEVICE_ID_LENGTH) },
        readEmulatorFailure(f),
        f.isTrue("isStopping"),
        readEmulatorSettings(f),
        f.textOrNull("problem") == "usb-rules",
        f.textOrNull("offId"),
        f.textOrNull("session"),
        f.isTrue("isEmpty"),
    )
}

internal fun Fields.isTrue(key: String) = json[key] == JsonPrimitive(true)

private fun readDevices(f: Fields) =
    DeviceList(
        f.wire("tools"),
        f.list("devices", max = MAX_DEVICES, read = ::readDevice),
        f.optional("emulators") { value, path ->
            readEmulators(Fields(readObject(value, path), path))
        },
        f.optional("setup") { value, path ->
            readDeviceSetup(Fields(readObject(value, path), path))
        },
        f.optional("desktopSetup") { value, path ->
            val setup = Fields(readObject(value, path), path)
            DesktopSetup(
                setup.texts("missing", 12, 80),
                setup.optional("command") { text, at -> readText(text, at, 400) },
                setup.isTrue("forVideo"),
            )
        },
        f.isTrue("androidOff"),
    )

private fun readId(f: Fields) = f.text("device", MAX_DEVICE_ID_LENGTH)

object DeviceMethods {
    val conditions = SessionMethod("devices.conditions", ::readDeviceConditions)
    val setCondition = SessionMethod("devices.setCondition", ::readDeviceConditions)
    val helperStatus = SessionMethod("devices.helperStatus", ::readDeviceHelpers)
    val setHelpers = SessionMethod("devices.setHelpers", ::readDeviceHelpers)
    val list = SessionMethod("devices.list", ::readDevices)
    val unwatch = SessionMethod("devices.unwatch") { Unit }
    val attach = SessionMethod("devices.attach") { Unit }
    val control = SessionMethod("devices.control") { Unit }
    val detach = SessionMethod("devices.detach") { Unit }
    val giveBack = SessionMethod("devices.giveBack") { Unit }
    val start = SessionMethod("devices.start", ::readId)
    val stop = SessionMethod("devices.stop") { Unit }
    val create = SessionMethod("devices.create", ::readId)
    val change = SessionMethod("devices.change", ::readId)
    val delete = SessionMethod("devices.delete") { Unit }
    val setAtOnce = SessionMethod("devices.setAtOnce") { Unit }
    val pair =
        SessionMethod("devices.pair") {
            it.known<PhonePairing>("state") ?: invalid(it.at("state"), "expected how far it is")
        }
    val connect = SessionMethod("devices.connect") { Unit }
}

internal val deviceReaders =
    mapOf<String, (Fields) -> KnownEvent>(
        "devices.changed" to
            {
                KnownEvent.DevicesChanged(DeviceChange.Changed(readDevices(it)))
            },
        "devices.ended" to
            {
                KnownEvent.DevicesChanged(DeviceChange.Ended(it.transfer(), it.wire("reason")))
            },
    )

/** What [event] says of the devices, or null when it is about something else. */
fun readDeviceChange(event: Event): DeviceChange? =
    (deviceReaders[event.name]?.invoke(Fields(event.data, "data")) as? KnownEvent.DevicesChanged)
        ?.change

/** With [watch] each later list comes as an event, until [unwatchDevices]. */
fun listDevices(watch: Boolean) =
    SessionCall(DeviceMethods.list, buildJsonObject { if (watch) put("watch", true) })

fun unwatchDevices() = SessionCall(DeviceMethods.unwatch, buildJsonObject {})

/** [transfer] is a number that no other transfer of the connection has, uploads included. */
fun attachDevice(id: String, transfer: Long, quality: DeviceQuality) =
    SessionCall(
        DeviceMethods.attach,
        buildJsonObject {
            put("device", id)
            transfer(transfer)
            put("quality", quality.name.lowercase())
        },
    )

fun takeDesktop(transfer: Long) =
    SessionCall(
        DeviceMethods.control,
        buildJsonObject {
            transfer(transfer)
            put("action", "take")
        },
    )

fun pasteDesktop(transfer: Long, text: String) =
    SessionCall(
        DeviceMethods.control,
        buildJsonObject {
            transfer(transfer)
            put("action", "paste")
            put("text", text)
        },
    )

fun detachDevice(transfer: Long) =
    SessionCall(DeviceMethods.detach, buildJsonObject { transfer(transfer) })

/** What the frames of a device's transfer make together. */
sealed interface DeviceImage {
    data object Pause : DeviceImage

    /**
     * The pictures after it have this size in pixels, and the first of them is a full one. The
     * [screen] is the size of the screen itself, when its pictures are smaller.
     */
    data class Size(val width: Int, val height: Int, val screen: Size? = null) : DeviceImage

    /**
     * An access unit of H.264 in Annex B form, or with [isFile] a whole PNG or JPEG. One that
     * [isFull] can be drawn without those before it. The [time] is in milliseconds, for the
     * distance between two pictures.
     */
    class Picture(
        val isFull: Boolean,
        val isFile: Boolean,
        val time: Long,
        val bytes: ByteArray,
    ) : DeviceImage
}

private const val SIZE_FRAME = 1
private const val PICTURE_FRAME = 2
private const val MORE_FRAME = 3
const val DEVICE_PAUSE_FRAME = 4
private const val FULL_FLAG = 1
private const val FILE_FLAG = 2
private const val SIZE_LENGTH = 5
private const val WHOLE_SIZE_LENGTH = 9
private const val PICTURE_HEADER = 10
private const val MAX_PICTURE_BYTES = 16 * 1024 * 1024

/** Puts the pictures of one transfer together from its frames. */
class DeviceImages {
    private class Begun(val flags: Int, val time: Long, size: Int) {
        val bytes: ByteBuffer = ByteBuffer.allocate(size)
    }

    private var begun: Begun? = null

    /**
     * What is complete with this frame, or null. Throws an [IllegalStateException] when the frame
     * does not follow from those before it.
     */
    fun receive(frame: ByteArray): DeviceImage? {
        val data = ByteBuffer.wrap(frame)
        when (frame.firstOrNull()?.toInt()) {
            DEVICE_PAUSE_FRAME -> return DeviceImage.Pause
            SIZE_FRAME -> {
                if (frame.size < SIZE_LENGTH) return null
                val screen = if (frame.size < WHOLE_SIZE_LENGTH) null else data.size(5)
                return data.size(1)?.copy(screen = screen)
            }
            PICTURE_FRAME -> {
                if (frame.size <= PICTURE_HEADER) return null
                check(begun == null) { "A picture began inside another" }
                val size = data.getInt(6)
                check(size in 1..MAX_PICTURE_BYTES) { "A picture has a wrong size" }
                begun = Begun(frame[1].toInt(), data.getInt(2).toLong() and 0xffffffff, size)
                data.position(PICTURE_HEADER)
            }
            MORE_FRAME -> data.position(1)
            else -> return null
        }
        val picture = checkNotNull(begun) { "A part of a picture came without its picture" }
        check(data.remaining() <= picture.bytes.remaining()) { "A picture is longer than its size" }
        picture.bytes.put(data)
        if (picture.bytes.hasRemaining()) return null
        begun = null
        return DeviceImage.Picture(
            picture.flags and FULL_FLAG != 0,
            picture.flags and FILE_FLAG != 0,
            picture.time,
            picture.bytes.array(),
        )
    }

    private fun ByteBuffer.size(at: Int) =
        DeviceImage.Size(unsigned(at), unsigned(at + 2)).takeIf { it.width > 0 && it.height > 0 }

    private fun ByteBuffer.unsigned(at: Int) = getShort(at).toInt() and 0xffff
}

/** What the app sends on the transfer of a device. */
object DeviceAnswers {
    private const val CONFIRM: Byte = 1
    private const val RENEW: Byte = 2
    private const val SHOWN: Byte = 10
    private const val MOST_PIXELS = 0xffff

    /** [received] counts every byte of data that arrived on the transfer. */
    fun confirm(received: Long): ByteArray =
        ByteBuffer.allocate(5).put(CONFIRM).putInt(received.toInt()).array()

    /** Asks for a full picture, as the app lost its place. */
    fun renew() = byteArrayOf(RENEW)

    /** How large the app shows the whole screen, in pixels of the phone. */
    fun shown(width: Int, height: Int): ByteArray =
        ByteBuffer.allocate(5)
            .put(SHOWN)
            .putShort(width.coerceAtMost(MOST_PIXELS).toShort())
            .putShort(height.coerceAtMost(MOST_PIXELS).toShort())
            .array()
}

/** With [forVideo] a desktop works without them, but its picture is no video. */
data class DesktopSetup(val missing: List<String>, val command: String?, val forVideo: Boolean)

fun startDesktop(session: String) =
    SessionCall(DeviceMethods.start, buildJsonObject { put("session", session) })
