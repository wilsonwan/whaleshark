package io.github.wilsonwan.whaleshark

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.IntSize
import org.junit.Assert.assertEquals
import org.junit.Test

class DeviceTouchTest {
    private val picture = IntSize(200, 400)

    @Test
    fun aPlaceIsAPartOfThePicture() =
        assertEquals(Offset(0.25f, 0.75f), placeOnDevice(Offset(50f, 300f), picture, false))

    @Test
    fun onATurnedPictureTheTopOfTheDeviceIsOnTheRight() {
        assertEquals(Offset(0f, 0f), placeOnDevice(Offset(200f, 0f), picture, true))
        assertEquals(Offset(1f, 0f), placeOnDevice(Offset(200f, 400f), picture, true))
        assertEquals(Offset(0.25f, 0.5f), placeOnDevice(Offset(100f, 100f), picture, true))
    }
}
