package io.github.wilsonwan.whaleshark.protocol

import java.nio.ByteBuffer
import kotlin.math.roundToInt
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers that take touches, keys and text for a device that they show. */
const val DEVICE_INPUT = "device-input"

/** The fingers of one app, numbered from 0. */
const val MAX_DEVICE_FINGERS = 10

private const val MAX_TEXT_BYTES = 16 * 1024

/** In the order of their numbers in the protocol. */
enum class DeviceKey {
    BACK,
    HOME,
    RECENTS,
    ENTER,
    BACKSPACE,
    DELETE,
    TAB,
    ESCAPE,
    UP,
    DOWN,
    LEFT,
    RIGHT,
    START,
    END,
    PAGE_UP,
    PAGE_DOWN,
}

/** In the order of their numbers in the protocol. */
enum class TouchPhase {
    DOWN,
    UP,
    MOVE,
    CANCEL,
}

/** What a person does to a device, as frames for its transfer. */
object DeviceInputs {
    private const val TOUCH: Byte = 3
    private const val SCROLL: Byte = 4
    private const val KEY: Byte = 5
    private const val TEXT: Byte = 6
    private const val ROTATE: Byte = 7
    private const val PLACES = 0xffff

    /** The place goes from 0 to 1 of the width and the height of the screen. */
    fun touch(phase: TouchPhase, finger: Int, x: Float, y: Float): ByteArray =
        ByteBuffer.allocate(7)
            .put(TOUCH)
            .put(phase.ordinal.toByte())
            .put(finger.toByte())
            .place(x)
            .place(y)
            .array()

    class Fingers {
        private val down = mutableMapOf<Byte, ByteArray>()

        fun accept(frame: ByteArray): Boolean {
            if (frame.firstOrNull() != TOUCH) return true
            val finger = frame[2]
            val phase = TouchPhase.entries[frame[1].toInt()]
            if (phase != TouchPhase.DOWN && finger !in down) return false
            if (phase == TouchPhase.UP || phase == TouchPhase.CANCEL) down.remove(finger)
            else down[finger] = frame
            return true
        }

        fun cancel(): List<ByteArray> {
            val lifted =
                down.values.map {
                    it.copyOf().apply { this[1] = TouchPhase.CANCEL.ordinal.toByte() }
                }
            down.clear()
            return lifted
        }
    }

    fun key(key: DeviceKey) = byteArrayOf(KEY, key.ordinal.toByte())

    /** One frame, or several when the [text] is long. */
    fun text(text: String): List<ByteArray> {
        val frames = mutableListOf<ByteArray>()
        var from = 0
        while (from < text.length) {
            var to = from
            var size = 0
            while (to < text.length) {
                val point = text.codePointAt(to)
                size += utf8Length(point)
                if (size > MAX_TEXT_BYTES) break
                to += Character.charCount(point)
            }
            frames += byteArrayOf(TEXT) + text.substring(from, to).encodeToByteArray()
            from = to
        }
        return frames
    }

    /** Turns the screen between upright and sideways. */
    fun rotate() = byteArrayOf(ROTATE)

    /**
     * Does nothing on the device. The server takes any scroll for the person, also one of no steps,
     * and lets the agent wait.
     */
    fun arrive(): ByteArray = ByteBuffer.allocate(9).put(SCROLL).array()

    fun pointer(buttons: Int, x: Float, y: Float): ByteArray =
        ByteBuffer.allocate(6).put(8).put(buttons.toByte()).place(x).place(y).array()

    fun keysym(symbol: Int, down: Boolean): ByteArray =
        ByteBuffer.allocate(6)
            .put(9)
            .put(if (down) 1.toByte() else 0.toByte())
            .putInt(symbol)
            .array()

    fun scroll(x: Float, y: Float, right: Float, down: Float): ByteArray =
        ByteBuffer.allocate(9).put(SCROLL).place(x).place(y).wheel(right).wheel(down).array()

    private fun ByteBuffer.wheel(steps: Float) =
        putShort((steps.coerceIn(-16f, 16f) * 256).roundToInt().toShort())

    private fun ByteBuffer.place(share: Float) =
        putShort((share.coerceIn(0f, 1f) * PLACES).roundToInt().toShort())
}

/** Lets the agent go on that waits because a person used the device. */
fun giveDeviceBack(id: String) =
    SessionCall(DeviceMethods.giveBack, buildJsonObject { put("device", id) })
