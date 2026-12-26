package io.github.wilsonwan.whaleshark.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class DeviceInputTest {
    @Test
    fun pointerWheelAndModifiersUseNetworkOrder() {
        assertArrayEquals(bytes(8, 4, 128, 0, 255, 255), DeviceInputs.pointer(4, .5f, 1f))
        assertArrayEquals(bytes(9, 1, 0, 0, 255, 227), DeviceInputs.keysym(0xffe3, true))
        assertArrayEquals(bytes(9, 0, 0, 0, 255, 233), DeviceInputs.keysym(0xffe9, false))
        assertArrayEquals(
            bytes(4, 0, 0, 64, 0, 255, 128, 16, 0),
            DeviceInputs.scroll(-1f, .25f, -.5f, 20f),
        )
    }

    private fun bytes(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }

    @Test
    fun aTouchHasItsPhaseItsFingerAndItsPlace() {
        assertArrayEquals(
            bytes(3, 0, 0, 0, 0, 255, 255),
            DeviceInputs.touch(TouchPhase.DOWN, 0, 0f, 1f),
        )
        assertArrayEquals(
            bytes(3, 2, 9, 128, 0, 64, 0),
            DeviceInputs.touch(TouchPhase.MOVE, 9, 0.5f, 0.25f),
        )
        assertArrayEquals(
            bytes(3, 3, 1, 0, 0, 255, 255),
            DeviceInputs.touch(TouchPhase.CANCEL, 1, -0.5f, 1.5f),
        )
        assertEquals(1, DeviceInputs.touch(TouchPhase.UP, 0, 0f, 0f)[1].toInt())
    }

    @Test
    fun aKeyIsItsNumber() {
        assertArrayEquals(bytes(5, 0), DeviceInputs.key(DeviceKey.BACK))
        assertArrayEquals(bytes(5, 4), DeviceInputs.key(DeviceKey.BACKSPACE))
        assertArrayEquals(bytes(5, 15), DeviceInputs.key(DeviceKey.PAGE_DOWN))
    }

    @Test
    fun longTextIsCutBetweenCharacters() {
        assertEquals(0, DeviceInputs.text("").size)
        assertArrayEquals(bytes(6, 0xc3, 0xa9), DeviceInputs.text("é").single())
        val text = "a" + "🐋".repeat(5000)
        val frames = DeviceInputs.text(text)
        assertEquals(listOf(16382, 3621), frames.map { it.size })
        assertEquals(text, frames.joinToString("") { it.decodeToString(1) })
    }

    @Test
    fun turningAndArrivingSayNoMore() {
        assertArrayEquals(bytes(7), DeviceInputs.rotate())
        assertArrayEquals(bytes(4, 0, 0, 0, 0, 0, 0, 0, 0), DeviceInputs.arrive())
    }
}
